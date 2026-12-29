#!/usr/bin/with-contenv bashio
set -euo pipefail

readonly CODEX_DATA_DIR="/data/codex"
readonly TERMINAL_INDEX="/run/ha-codex/terminal.html"

# Keep the configuration mount behind a root-only parent, even when the
# package service is disabled. Never change permissions on the mount itself.
chown root:root /var/lib/local-codex
chmod 0700 /var/lib/local-codex
chown root:codex /data
chmod 0710 /data
chown root:root /data/options.json
chmod 0600 /data/options.json
install -d -m 0700 -o codex -g codex /data/home "${CODEX_DATA_DIR}" /data/workspace
install -d -m 0755 -o root -g root /run/ha-codex

# Use the terminal identity for any access to its writable configuration.
AS_CODEX=(setpriv --reuid=codex --regid=codex --clear-groups
  --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs)
export CODEX_HOME="${CODEX_DATA_DIR}"

# Read the validated file directly so Bashio never caches the MCP credential.
option() {
  jq -r --arg key "$1" '.[$key]' /data/options.json
}
FONT_SIZE="$(option 'terminal_font_size')"
SCROLLBACK="$(option 'terminal_scrollback')"
THEME="$(option 'terminal_theme')"
PERSIST="$(option 'session_persistence')"
PRESERVE_HISTORY="$(option 'preserve_terminal_history')"
PATCH_COMPATIBILITY_MODE="$(option 'patch_compatibility_mode')"
SKIP_COMMAND_APPROVALS="$(option 'skip_command_approvals')"
FILE_TRANSFER="$(option 'file_transfer')"
MEMORIES="$(option 'memories')"
MODEL="$(option 'model')"
REASONING_EFFORT="$(option 'reasoning_effort')"

# "default" passes no --model, so Codex uses the model saved with /model (the
# top-level model key in config.toml) or its own default. That saved model, when
# present, is the one the reasoning-effort check below applies to.
CODEX_CONFIG_FILE="${CODEX_DATA_DIR}/config.toml"
EFFORT_MODEL="${MODEL}"
SAVED_MODEL=""
if [ "${MODEL}" = "default" ]; then
  if [ -f "${CODEX_CONFIG_FILE}" ]; then
    SAVED_MODEL="$(env -i PATH=/usr/bin:/bin "${AS_CODEX[@]}" awk -v squote="'" '
      /^[[:space:]]*\[/ { exit }
      /^[[:space:]]*model[[:space:]]*=/ {
        sub(/^[^=]*=[[:space:]]*/, "")
        quote = substr($0, 1, 1)
        rest = substr($0, 2)
        end = index(rest, quote)
        if ((quote == "\"" || quote == squote) && end > 1) print substr(rest, 1, end - 1)
        exit
      }
    ' "${CODEX_CONFIG_FILE}")"
  fi
  EFFORT_MODEL="${SAVED_MODEL}"
fi

# Not every model offers every reasoning effort. The highest level per model
# follows Codex's model catalog: ultra on Astra, Sol, and Terra, max on the Luna
# models, and xhigh on the rest. A higher selection is lowered to the model's
# highest level so the session still starts; lower selections pass unchanged.
# With "default" and no saved model the model is unknown, so nothing is lowered.
# GPT-5.6 Sol and Terra are no longer in the selector, but stay listed here
# because a model saved with /model (the "default" choice) can still be one.
readonly REASONING_EFFORT_LEVELS="low medium high xhigh max ultra"
case "${EFFORT_MODEL}" in
  gpt-6.2-astra|gpt-6.2-sol|gpt-6-astra|gpt-6.1-sol|gpt-6-sol|gpt-6.1-terra|gpt-5.6-terra|gpt-5.6-sol) MAX_REASONING_EFFORT="ultra" ;;
  gpt-6-luna|gpt-5.6-luna) MAX_REASONING_EFFORT="max" ;;
  "") MAX_REASONING_EFFORT="ultra" ;;
  *) MAX_REASONING_EFFORT="xhigh" ;;
esac
reasoning_effort_rank() {
  local rank=0 level
  for level in ${REASONING_EFFORT_LEVELS}; do
    rank=$((rank + 1))
    if [ "${level}" = "$1" ]; then
      printf '%s' "${rank}"
      return
    fi
  done
  printf '0'
}
if [ "$(reasoning_effort_rank "${REASONING_EFFORT}")" -gt "$(reasoning_effort_rank "${MAX_REASONING_EFFORT}")" ]; then
  REQUESTED_REASONING_EFFORT="${REASONING_EFFORT}"
  REASONING_EFFORT="${MAX_REASONING_EFFORT}"
fi

export HA_CODEX_PATCH_COMPATIBILITY_MODE="${PATCH_COMPATIBILITY_MODE}"
export HA_CODEX_SKIP_COMMAND_APPROVALS="${SKIP_COMMAND_APPROVALS}"
export HA_CODEX_FILE_TRANSFER="${FILE_TRANSFER}"
export HA_CODEX_MEMORIES="${MEMORIES}"
export HA_CODEX_REASONING_EFFORT="${REASONING_EFFORT}"

TERMINAL_MODE="fullscreen"
if [ "${PRESERVE_HISTORY}" = "true" ]; then
  TERMINAL_MODE="inline"
fi

# This name must stay independent of login-menu revisions so a sign-in change
# never replaces a user's persistent terminal session.
# A dot in a tmux target separates the window from the pane.
readonly SESSION_NAME="home-assistant-codex-${MODEL//./_}-${TERMINAL_MODE}-device-code-v2"
TTYD_INDEX_ARGS=()

if [ "${PERSIST}" = "true" ]; then
  # tmux preserves the live Codex process across Home Assistant navigation.
  # Its configuration is loaded before the server starts so mouse scrolling
  # enters copy mode rather than recalling commands at the prompt.
  COMMAND="tmux -f /etc/ha-codex-tmux.conf set-option -g history-limit ${SCROLLBACK}; tmux -f /etc/ha-codex-tmux.conf new-session -A -s ${SESSION_NAME} '/usr/local/bin/ha-codex-session ${MODEL} ${TERMINAL_MODE}; exec bash -l'"
else
  COMMAND="exec /usr/local/bin/ha-codex-session ${MODEL} ${TERMINAL_MODE}"
fi

bashio::log.info "Starting HA Codex."
bashio::log.info "Using Codex model: ${MODEL}."
if [ "${MODEL}" = "default" ]; then
  if [ -n "${SAVED_MODEL}" ]; then
    bashio::log.info "Codex will start with the model saved in Codex: ${SAVED_MODEL}. Change it with /model."
  else
    bashio::log.info "No model is saved in Codex yet, so Codex will use its own default. Choose one with /model."
  fi
fi
if [ -n "${REQUESTED_REASONING_EFFORT:-}" ]; then
  bashio::log.warning "Reasoning effort ${REQUESTED_REASONING_EFFORT} is not available for ${EFFORT_MODEL}; using ${REASONING_EFFORT}, the highest level it supports."
fi
bashio::log.info "Reasoning effort: ${REASONING_EFFORT}."
bashio::log.info "Terminal history mode: ${TERMINAL_MODE}."
bashio::log.info "First-time sign-in uses the HA Codex device-code method by default."
if [ "${PATCH_COMPATIBILITY_MODE}" = "true" ]; then
  bashio::log.info "Patch compatibility mode: true (new Codex sessions start with sandbox danger-full-access)."
else
  bashio::log.info "Patch compatibility mode: false (Codex uses its Bubblewrap sandbox, which apply_patch cannot use on Home Assistant OS)."
fi
if [ "${SKIP_COMMAND_APPROVALS}" = "true" ]; then
  bashio::log.warning "Skip command approvals: true (new Codex sessions run commands without asking for approval)."
else
  bashio::log.info "Skip command approvals: false (default; Codex uses its own approval policy)."
fi
bashio::log.info "Sandbox mode applies when a Codex session starts; restart the add-on after changing it so a fresh session takes effect."
if [ "${FILE_TRANSFER}" = "true" ]; then
  bashio::log.info "Terminal file transfer: true (trz/tsz enabled; may interfere with pasting long text)."
else
  bashio::log.info "Terminal file transfer: false (default; pasting long text is unaffected)."
fi
if [ "${MEMORIES}" = "true" ]; then
  bashio::log.info "Codex memories: true (new Codex sessions start with the memories feature enabled)."
else
  bashio::log.info "Codex memories: false (default; Codex keeps any setting made with /memories)."
fi

# ttyd bundles its browser client in its executable.  Extract its matching
# page, then add one deliberately small scroll rail.  The sed replacement
# contains no ampersands: in sed replacements an ampersand expands to the
# matched HTML, which previously corrupted the injected markup and scripts.
GZIP_OFFSET="$(LC_ALL=C grep -abo $'\x1f\x8b\x08' /usr/local/bin/ttyd | head -n 1 | LC_ALL=C cut -d: -f1 || true)"
if [ -n "${GZIP_OFFSET}" ]; then
  dd if=/usr/local/bin/ttyd bs=1 skip="${GZIP_OFFSET}" 2>/dev/null | gzip -dc 2>/dev/null > "${TERMINAL_INDEX}" || true

  if [ -s "${TERMINAL_INDEX}" ] && grep -q '</html>' "${TERMINAL_INDEX}"; then
    sed -i "s/fontSize:13,/scrollback:${SCROLLBACK},fontSize:13,/" "${TERMINAL_INDEX}"
    sed -i 's@</head>@<style id="ha-codex-history-rail-style">#terminal-container{padding-right:34px!important}.ha-codex-history-rail{position:fixed;z-index:1000;top:6px;right:4px;bottom:6px;width:28px;display:flex;flex-direction:column;gap:4px;padding:2px;box-sizing:border-box;background:#20242d;border-left:1px solid #63543a}.ha-codex-history-rail button{height:25px;padding:0;border:1px solid #6b5734;border-radius:5px;background:#3a3225;color:#f6c66f;font:700 17px/1 sans-serif}.ha-codex-history-track{position:relative;flex:1;min-height:44px;border-radius:6px;background:#15191f;touch-action:none;cursor:ns-resize}.ha-codex-history-thumb{position:absolute;left:3px;right:3px;top:3px;height:48px;border-radius:5px;background:#e6a23c;box-shadow:inset 0 0 0 1px rgba(255,255,255,.4)}</style></head>@' "${TERMINAL_INDEX}"
    sed -i 's@</body>@<script id="ha-codex-history-rail-script">(()=>{let retry;const start=()=>{const term=window.term;if(!term){return}if(document.getElementById("ha-codex-history-rail")){clearInterval(retry);return}const rail=document.createElement("div");const up=document.createElement("button");const down=document.createElement("button");const track=document.createElement("div");const thumb=document.createElement("div");rail.id="ha-codex-history-rail";rail.className="ha-codex-history-rail";up.type="button";down.type="button";up.textContent="↑";down.textContent="↓";up.setAttribute("aria-label","Scroll terminal history up");down.setAttribute("aria-label","Scroll terminal history down");track.className="ha-codex-history-track";thumb.className="ha-codex-history-thumb";track.appendChild(thumb);rail.append(up,track,down);document.body.appendChild(rail);const send=delta=>{const el=term.element;if(el){el.dispatchEvent(new WheelEvent("wheel",{bubbles:true,cancelable:true,deltaY:delta}))}};const buffer=()=>term.buffer.active;const sync=()=>{const b=buffer();const range=b.baseY;const h=track.clientHeight;const th=Math.max(28,Math.min(h,h*((term.rows||1)/Math.max(b.length,1))));const space=Math.max(0,h-th);thumb.style.height=th+"px";thumb.style.transform="translateY("+(range?space*b.viewportY/range:0)+"px)"};const move=y=>{const b=buffer();const r=track.getBoundingClientRect();const f=Math.max(0,Math.min(1,(y-r.top)/r.height));if(b.baseY){term.scrollLines(Math.round(f*b.baseY)-b.viewportY)}else{send(f<.5?-360:360)}sync()};up.addEventListener("click",()=>{if(buffer().baseY){term.scrollLines(-20)}else{send(-360)}sync()});down.addEventListener("click",()=>{if(buffer().baseY){term.scrollLines(20)}else{send(360)}sync()});let drag=false;track.addEventListener("pointerdown",e=>{drag=true;track.setPointerCapture(e.pointerId);move(e.clientY);e.preventDefault()});track.addEventListener("pointermove",e=>{if(drag){move(e.clientY)}});track.addEventListener("pointerup",()=>{drag=false});track.addEventListener("pointercancel",()=>{drag=false});term.onScroll(sync);window.addEventListener("resize",sync);setInterval(sync,250);sync();clearInterval(retry)};retry=setInterval(start,100);start()})();</script></body>@' "${TERMINAL_INDEX}"
    TTYD_INDEX_ARGS=(--index "${TERMINAL_INDEX}")
    bashio::log.info "Enabled terminal history rail."
  else
    bashio::log.warning "Could not prepare the terminal history rail; using ttyd's standard page."
  fi
else
  bashio::log.warning "Could not locate ttyd's browser client; using ttyd's standard page."
fi

# enableZmodem/enableTrzsz turn on ttyd's browser-side file transfer so the
# installed trz/tsz binaries receive the client handshake. This is opt-in
# because enabling trzsz routes terminal input through its paste/drag handler,
# which interferes with pasting long text. It stays off unless the user turns on
# the "Terminal file transfer" setting, so pasting works by default.
TTYD_TRANSFER_ARGS=()
if [ "${FILE_TRANSFER}" = "true" ]; then
  TTYD_TRANSFER_ARGS=(
    --client-option "enableZmodem=true"
    --client-option "enableTrzsz=true"
    --client-option "trzszDragInitTimeout=1500"
  )
fi

# Strip Supervisor credentials from service environments and s6's saved copy.
SUPERVISOR_API_TOKEN="${SUPERVISOR_TOKEN:-${HASSIO_TOKEN:-}}"
TOKEN_ENV_ARGS=()
while IFS= read -r name; do
  if [ "${name}" = "SUPERVISOR_TOKEN" ] || [ "${name}" = "HASSIO_TOKEN" ] \
    || { [ -n "${SUPERVISOR_API_TOKEN}" ] && [ "${!name-}" = "${SUPERVISOR_API_TOKEN}" ]; }; then
    TOKEN_ENV_ARGS+=(-u "${name}")
  fi
done < <(compgen -e)
for env_file in /run/s6/container_environment/*; do
  [ -f "${env_file}" ] || continue
  case "${env_file##*/}" in
    SUPERVISOR_TOKEN|HASSIO_TOKEN) rm -f "${env_file}" ;;
    *) if [ -n "${SUPERVISOR_API_TOKEN}" ] && [ "$(cat "${env_file}")" = "${SUPERVISOR_API_TOKEN}" ]; then rm -f "${env_file}"; fi ;;
  esac
done

# Local management is a separate opt-in from Assist and package editing.
# Delete stale sockets before reading the option, including on a downgrade.
for socket_dir in yaml core; do
  if [ -S "/run/ha-codex/${socket_dir}/service.sock" ]; then
    unlink "/run/ha-codex/${socket_dir}/service.sock"
  fi
done

wait_for_service() {
  local pid="$1" socket="$2"
  shift 2
  for _ in $(seq 1 50); do
    kill -0 "${pid}" 2>/dev/null || return 1
    if [ -S "${socket}" ] &&
       env -i PATH=/usr/local/bin:/usr/bin:/bin "${AS_CODEX[@]}" "$@" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.1
  done
  kill "${pid}" 2>/dev/null || true
  return 1
}

start_core_service() (
  cd / || exit 1
  [ -n "${SUPERVISOR_API_TOKEN}" ] || exit 1
  install -d -m 0750 -o ha-core -g codex /run/ha-codex/core || exit 1
  chmod 2750 /run/ha-codex/core || exit 1
  # Only the isolated Core process receives the token, through a pipe.
  printf '%s\n' "${SUPERVISOR_API_TOKEN}" |
    env -i PATH=/usr/local/bin:/usr/bin:/bin \
      setpriv --reuid=ha-core --regid=ha-core --clear-groups \
        --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
      /usr/local/bin/ha-codex-core --serve "$@" &
  wait_for_service "$!" /run/ha-codex/core/service.sock /usr/local/bin/ha-codex-core status
)

start_yaml_service() (
  cd -P /var/lib/local-codex/ha || exit 1
  [ -f configuration.yaml ] && [ ! -L configuration.yaml ] || exit 1
  [ ! -L /data/ha-codex-yaml ] || exit 1
  install -d -m 0700 -o root -g root /data/ha-codex-yaml || exit 1
  install -d -m 0750 -o root -g codex /run/ha-codex/yaml || exit 1
  chmod 2750 /run/ha-codex/yaml || exit 1
  # The owner of the HA OS configuration is root. Drop all capabilities.
  # This service has no Core credential and only handles existing YAML files.
  env -i PATH=/usr/local/bin:/usr/bin:/bin \
    setpriv --clear-groups --inh-caps=-all --ambient-caps=-all \
      --bounding-set=-all --no-new-privs \
    /usr/local/bin/ha-codex-yaml --serve </dev/null &
  yaml_pid=$!
  cd / || exit 1
  wait_for_service "${yaml_pid}" /run/ha-codex/yaml/service.sock /usr/local/bin/ha-codex-yaml list
)

HA_ACCESS="$(option 'ha_access')"
case "${HA_ACCESS}" in
  manage|manage_and_control)
    CORE_ARGS=()
    if [ "${HA_ACCESS}" = manage_and_control ]; then
      CORE_ARGS+=(--services)
    fi
    if start_core_service "${CORE_ARGS[@]}"; then
      bashio::log.warning "Home Assistant Core access enabled for terminal and paired clients (${HA_ACCESS})."
    else
      bashio::log.warning "Core access unavailable. Check the app's Core API permission."
    fi
    if start_yaml_service; then
      bashio::log.warning "Home Assistant YAML editing enabled for terminal and paired clients."
    else
      bashio::log.warning "YAML editing unavailable. Check the Home Assistant configuration mount."
    fi
    ;;
  *) bashio::log.info "Home Assistant management disabled." ;;
esac
unset SUPERVISOR_API_TOKEN

# The package process inherits only the dedicated directory as its cwd.
# Keep the mount inaccessible to the terminal, the MCP proxy and nginx.
if [ -S /run/ha-codex/packages/service.sock ]; then
  unlink /run/ha-codex/packages/service.sock
fi
start_package_service() (
  cd -P /var/lib/local-codex/ha || exit 1
  [ -f configuration.yaml ] && [ ! -L configuration.yaml ] || exit 1
  if [ ! -e packages ]; then mkdir -m 0755 packages || exit 1; fi
  [ -d packages ] && [ ! -L packages ] || exit 1
  cd -P packages || exit 1
  if [ ! -e local_codex ]; then
    mkdir -m 0755 local_codex || exit 1
    chown -h ha-packages:ha-packages local_codex || exit 1
  fi
  [ -d local_codex ] && [ ! -L local_codex ] || exit 1
  cd -P local_codex || exit 1
  # Do not take over a pre-existing directory or relax its permissions.
  [ "$(stat -c %u .)" = 10003 ] || exit 1
  install -d -m 0750 -o ha-packages -g codex /run/ha-codex/packages || exit 1
  chmod 2750 /run/ha-codex/packages || exit 1
  env -i PATH=/usr/local/bin:/usr/bin:/bin \
    setpriv --reuid=ha-packages --regid=ha-packages --clear-groups \
      --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
    /usr/local/bin/ha-codex-package --serve </dev/null &
  package_pid=$!
  cd / || exit 1
  wait_for_service "${package_pid}" /run/ha-codex/packages/service.sock /usr/local/bin/ha-codex-package list
)
if [ "$(option 'allow_package_writes')" = "true" ]; then
  if start_package_service; then
    bashio::log.info "Package editing enabled for packages/local_codex."
  else
    bashio::log.warning "Package editing unavailable. Check the mount and packages/local_codex directory ownership."
  fi
else
  bashio::log.info "Package editing disabled."
fi

# Load the HA connection only into its dedicated proxy. The terminal's Codex
# clients share a system config containing just the loopback URL. Recreate
# it on every start so removing the options also removes the connection.
install -d -m 0755 /etc/codex
: > /etc/codex/config.toml
if jq -e '[(.ha_mcp_url // ""), (.ha_mcp_token // "")] | any(length > 0)' /data/options.json >/dev/null; then
  cd /
  env -i PATH=/usr/local/bin:/usr/bin:/bin \
    setpriv --reuid=ha-mcp --regid=ha-mcp --clear-groups \
      --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs \
    node /usr/local/bin/ha-codex-mcp-proxy.cjs < /data/options.json &
  proxy_pid=$!
  for _ in $(seq 1 50); do
    curl --noproxy '*' --silent --fail --output /dev/null --max-time 1 http://127.0.0.1:7763/health && break
    kill -0 "${proxy_pid}" 2>/dev/null || break
    sleep 0.1
  done
  if ! curl --noproxy '*' --silent --fail --output /dev/null --max-time 1 http://127.0.0.1:7763/health; then
    bashio::log.error "Could not start the Home Assistant MCP proxy. Check the app's MCP options."
    exit 1
  fi
  cat > /etc/codex/config.toml <<'TOML'
[mcp_servers.homeassistant]
url = "http://127.0.0.1:7763/mcp"
TOML
fi
chmod 0644 /etc/codex/config.toml

# nginx answers on the ingress port and admits only the Home Assistant ingress
# gateway and loopback; ttyd itself listens on loopback only.
mkdir -p /run/nginx
if ! env "${TOKEN_ENV_ARGS[@]}" nginx -c /etc/ha-codex-nginx.conf; then
  bashio::log.error "Could not start the ingress proxy."
  exit 1
fi

# tmux (and Codex) take over the mouse, so a plain drag never creates a browser
# selection. xterm.js lets Shift+drag force one everywhere, but on macOS the
# equivalent Option+drag is off unless this option is set. The README's copy and
# paste instructions rely on it.
cd /data/workspace
# The web terminal only starts a session on first visit. The phone host needs
# to start independently, using the same unprivileged account and login.
if [ "$(option 'remote_control_on_start')" = "true" ]; then
  env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 \
    HOME=/data/home USER=codex LOGNAME=codex SHELL=/bin/bash CODEX_HOME="${CODEX_DATA_DIR}" \
    "${AS_CODEX[@]}" /bin/bash /usr/local/bin/ha-codex-remote </dev/null &
fi

exec env "${TOKEN_ENV_ARGS[@]}" \
  HOME=/data/home USER=codex LOGNAME=codex SHELL=/bin/bash "${AS_CODEX[@]}" \
  /usr/local/bin/ttyd \
  --writable \
  --interface lo \
  --port 7682 \
  --terminal-type xterm-256color \
  --client-option "macOptionClickForcesSelection=true" \
  --client-option "fontSize=${FONT_SIZE}" \
  --client-option "scrollback=${SCROLLBACK}" \
  --client-option "theme=${THEME}" \
  "${TTYD_TRANSFER_ARGS[@]}" \
  "${TTYD_INDEX_ARGS[@]}" \
  bash -lc "${COMMAND}"
