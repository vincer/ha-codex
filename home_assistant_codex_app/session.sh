#!/usr/bin/env bash
set -u

readonly MODEL="$1"
readonly TERMINAL_MODE="$2"
# Keep this text free of single and double quotes: it is a bash single-quoted
# string inside a TOML basic string.
readonly HA_CODEX_INSTRUCTIONS='Work in /data/workspace. Use the configured Home Assistant MCP tools to read state or operate requested devices. Describe changes to Home Assistant before applying them.'
readonly HA_CODEX_CONFIG_OVERRIDE="developer_instructions=\"${HA_CODEX_INSTRUCTIONS}\""

cd /data/workspace || exit 1
umask 077

CODEX_CONFIG_FILE="${CODEX_HOME}/config.toml"
# Codex renamed the memories feature flag from [features].memory_tool to
# [features].memories and warns on every start while the old key remains.
# A config.toml saved in the persistent Codex home may still hold the old key,
# so rename it once here. Only that key is touched, in a
# [features] table or as a top-level features.memory_tool dotted key. If the new
# key is already present the old line is dropped instead, because a duplicate
# key would make config.toml invalid.
if [ -f "${CODEX_CONFIG_FILE}" ] && grep -Eq '^[[:space:]]*(features\.)?memory_tool[[:space:]]*=' "${CODEX_CONFIG_FILE}"; then
  CODEX_CONFIG_MIGRATED="$(mktemp "${CODEX_HOME}/config.toml.XXXXXX")"
  awk '
    FNR == 1 { section = "" }
    /^[[:space:]]*\[/ {
      section = ($0 ~ /^[[:space:]]*\[[[:space:]]*features[[:space:]]*\][[:space:]]*(#.*)?$/) ? "features" : "other"
    }
    {
      key = ""
      if (section == "features" && $0 ~ /^[[:space:]]*memor(y_tool|ies)[[:space:]]*=/) key = $0
      if (section == "" && $0 ~ /^[[:space:]]*features\.memor(y_tool|ies)[[:space:]]*=/) key = $0
    }
    NR == FNR {
      if (key ~ /memories[[:space:]]*=/) has_memories = 1
      next
    }
    key ~ /memory_tool[[:space:]]*=/ {
      if (has_memories) next
      sub(/memory_tool/, "memories")
    }
    { print }
  ' "${CODEX_CONFIG_FILE}" "${CODEX_CONFIG_FILE}" > "${CODEX_CONFIG_MIGRATED}"
  if ! cmp -s "${CODEX_CONFIG_MIGRATED}" "${CODEX_CONFIG_FILE}"; then
    chmod 0600 "${CODEX_CONFIG_MIGRATED}"
    mv -f "${CODEX_CONFIG_MIGRATED}" "${CODEX_CONFIG_FILE}"
    echo "Migrated the deprecated Codex [features].memory_tool setting to [features].memories."
  fi
  rm -f "${CODEX_CONFIG_MIGRATED}"
fi

if ! codex login status >/dev/null 2>&1; then
  clear
  printf '%s\n' \
    'HA Codex sign in' \
    '' \
    '1. Sign in with Device Code (Preferred Method)' \
    '   Sign in from another device with a secure, one-time code.' \
    '' \
    '2. Provide your own API key' \
    '   Pay for usage through an OpenAI Platform account.' \
    ''

  while true; do
    printf 'Select 1 or 2: '
    IFS= read -r choice || exit 1

    case "${choice}" in
      1)
        if codex login --device-auth; then
          break
        fi
        printf '\nDevice-code sign-in did not complete. Please try again.\n\n'
        ;;
      2)
        printf 'Paste your OpenAI API key (input is hidden): '
        IFS= read -r -s api_key || exit 1
        printf '\n'

        if [ -z "${api_key}" ]; then
          printf 'An API key is required. Please try again.\n\n'
        elif printf '%s' "${api_key}" | codex login --with-api-key; then
          unset api_key
          break
        else
          unset api_key
          printf '\nAPI-key sign-in did not complete. Please try again.\n\n'
        fi
        ;;
      *)
        printf 'Please enter 1 or 2.\n\n'
        ;;
    esac
  done
fi

# When terminal file transfer is enabled, remind users how to move files in and
# out. Printed once before Codex starts; in inline mode it stays visible in the
# scrollback above Codex. Skipped when the feature is off so it is not misleading.
if [ "${HA_CODEX_FILE_TRANSFER:-false}" = "true" ]; then
  if [ -n "${TMUX:-}" ]; then
    printf '%s\n\n' 'Attach a file: press Ctrl-b then u for an upload picker (or run "trz" in a shell). Download: "tsz <file>". You can also drag a file onto a shell prompt.'
  else
    printf '%s\n\n' 'Attach a file: run "trz" in the shell to upload; "tsz <file>" to download. You can also drag a file onto the shell prompt.'
  fi
fi

CODEX_ARGS=(--config "${HA_CODEX_CONFIG_OVERRIDE}")

# Home Assistant OS does not allow the nested unprivileged user namespace that
# Codex's Bubblewrap sandbox needs. Without it, apply_patch fails while reading
# the target file ("bwrap: Failed to make / slave: Permission denied") because
# its filesystem-verification helper runs under Bubblewrap. The add-on is
# already the security boundary: it has no host, Docker, or Supervisor-management
# access. Start Codex in full-access so patches use that container boundary
# instead of Bubblewrap, while leaving Codex's command approval policy untouched.
#
# This applies only to a newly started session. Codex keeps the sandbox mode it
# launched with, so a session that started before this mode was enabled, or one
# switched with /approvals, stays in workspace-write until Codex restarts. When
# that happens, restart the add-on or choose Full Access in /approvals.
# The setting remains available for troubleshooting.
if [ "${HA_CODEX_PATCH_COMPATIBILITY_MODE:-true}" = "true" ]; then
  CODEX_ARGS+=(--sandbox danger-full-access)
fi

# "YOLO mode": a mode chosen with /approvals lasts only for the running session,
# so the add-on option is how a no-prompt policy survives restarts. When it is
# off, nothing is passed, so approval_policy from config.toml still applies.
if [ "${HA_CODEX_SKIP_COMMAND_APPROVALS:-false}" = "true" ]; then
  CODEX_ARGS+=(--ask-for-approval never)
fi

# Enable Codex memories when the add-on option is on. When it is off, nothing is
# passed, so a setting the user made with /memories still applies.
if [ "${HA_CODEX_MEMORIES:-false}" = "true" ]; then
  CODEX_ARGS+=(--enable memories)
fi

# "default" passes nothing, so the model saved with /model in config.toml, or
# Codex's own default, applies. Any other value overrides it for new sessions.
if [ "${MODEL}" != "default" ]; then
  CODEX_ARGS+=(--model "${MODEL}")
fi

# "default" passes nothing, so the model's own default or a model_reasoning_effort
# saved in config.toml applies. Any other value overrides it for new sessions.
if [ -n "${HA_CODEX_REASONING_EFFORT:-}" ] && [ "${HA_CODEX_REASONING_EFFORT}" != "default" ]; then
  CODEX_ARGS+=(--config "model_reasoning_effort=\"${HA_CODEX_REASONING_EFFORT}\"")
fi

if [ "${TERMINAL_MODE}" = "inline" ]; then
  exec codex --no-alt-screen "${CODEX_ARGS[@]}"
fi

exec codex "${CODEX_ARGS[@]}"
