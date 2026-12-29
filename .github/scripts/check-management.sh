#!/usr/bin/env bash
# Exercise the installed helpers without a real Home Assistant or any host mounts.
set -euo pipefail
image="$1"
options="$2"
app=ha-codex-management-smoke
mount=/var/lib/local-codex/ha
config_volume=ha-codex-management-config
data_volume=ha-codex-management-data
settings="$RUNNER_TEMP/ha-codex-management-options.json"

cleanup() {
  docker rm --force "$app" >/dev/null 2>&1 || true
  docker volume rm "$config_volume" "$data_volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker volume create "$config_volume" >/dev/null
docker volume create "$data_volume" >/dev/null
docker run --rm --network none --volume "$config_volume:/fixture" --entrypoint /bin/sh "$image" -ec '
  echo "default_config:" > /fixture/configuration.yaml
  echo "fixture: private" > /fixture/secrets.yaml
  chmod 0644 /fixture/*.yaml
'
docker create --name "$app" --network ha-codex-smoke \
  --env SUPERVISOR_TOKEN=ci-management-token --env HASSIO_TOKEN=ci-management-token \
  --volume "$config_volume:$mount" --volume "$data_volume:/data" "$image"

start_with() {
  jq --arg mode "$1" '.ha_access = $mode' "$options" > "$settings"
  docker cp "$settings" "$app:/data/options.json"
  docker start "$app"
  for attempt in $(seq 1 60); do
    if docker exec "$app" curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:7681/ 2>/dev/null; then
      return
    fi
    sleep 1
  done
  docker logs "$app"
  exit 1
}
yaml_cli() { docker exec -i --user codex "$app" ha-codex-yaml "$@"; }
core_status() { docker exec --user codex "$app" ha-codex-core status; }
check_disabled() {
  if yaml_cli list || core_status; then exit 1; fi
  docker exec "$app" test ! -S /run/ha-codex/core/service.sock
  docker exec "$app" test ! -S /run/ha-codex/yaml/service.sock
}

start_with disabled
check_disabled
docker stop "$app"

start_with manage
core_status | jq -e '.ready == true and .services == false'
for account in ha-mcp ha-packages ha-core; do
  docker exec --user "$account" "$app" sh -ec '
    test ! -x /var/lib/local-codex
    test ! -r /data/options.json
    test ! -w /run/ha-codex/yaml/service.sock
    if [ "$(id -un)" != ha-core ]; then test ! -w /run/ha-codex/core/service.sock; fi
  '
done
yaml_cli list | grep -F configuration.yaml
test "$(yaml_cli get configuration.yaml)" = 'default_config:'
if yaml_cli get secrets.yaml; then exit 1; fi
secret_hash="$(echo 'fixture: private' | sha256sum | cut -d' ' -f1)"
if echo 'fixture: changed' | yaml_cli put secrets.yaml "$secret_hash"; then exit 1; fi
original="$(yaml_cli hash configuration.yaml)"
test "$original" = "$(echo 'default_config:' | sha256sum | cut -d' ' -f1)"
echo 'default_config: {}' | yaml_cli put configuration.yaml "$original"
test "$(docker exec "$app" cat "$mount/configuration.yaml")" = 'default_config: {}'
if echo 'stale:' | yaml_cli put configuration.yaml "$original"; then exit 1; fi
edited="$(yaml_cli hash configuration.yaml)"
docker stop "$app"

start_with manage_and_control
core_status | jq -e '.ready == true and .services == true'
# docker exec would inherit the Docker environment. Inspect the real session.
probe=$(cat <<'PROBE'
set -eu
test "$(id -un)" = codex
test -z "${SUPERVISOR_TOKEN:-}${HASSIO_TOKEN:-}"
test ! -r /run/s6/container_environment/SUPERVISOR_TOKEN
test ! -r /run/s6/container_environment/HASSIO_TOKEN
test ! -r /data/options.json
test ! -x /var/lib/local-codex
test ! -x /data/ha-codex-yaml
ha-codex-core status | jq -e '.services == true'
ha-codex-yaml list | grep -F configuration.yaml
printf 'PROBE%s\n' _FINISHED > /dev/tty
PROBE
)
docker exec ha-codex-supervisor-fixture node /scripts/terminal-probe.cjs \
  "ws://$app:7681/ws" "$(printf '%s\n' "$probe" | base64 -w0)"
yaml_cli rollback configuration.yaml "$edited"
test "$(yaml_cli get configuration.yaml)" = 'default_config:'
docker stop "$app"

start_with disabled
check_disabled
test "$(docker exec "$app" cat "$mount/configuration.yaml")" = 'default_config:'
test "$(docker exec "$app" cat "$mount/secrets.yaml")" = 'fixture: private'
if docker logs "$app" 2>&1 | grep -F ci-management-token; then exit 1; fi
