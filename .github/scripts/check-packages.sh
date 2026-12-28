#!/usr/bin/env bash
# Run in GitHub Actions with a throwaway HA configuration. No host mounts.
set -euo pipefail
image="$1"
options="$2"
app=ha-codex-package-smoke
volume=ha-codex-package-config
mount=/var/lib/local-codex/ha
enabled="$RUNNER_TEMP/ha-codex-package-options.json"

cleanup() {
  docker rm --force "$app" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker volume create "$volume" >/dev/null
docker run --rm --volume "$volume:/fixture" --entrypoint /bin/sh "$image" -ec '
  echo "default_config:" > /fixture/configuration.yaml
  echo "example" > /fixture/secrets.yaml
  chmod 0644 /fixture/secrets.yaml
'
docker create --name "$app" --network ha-codex-smoke --volume "$volume:$mount" "$image"
start_with() {
  docker cp "$1" "$app:/data/options.json"
  docker start "$app"
  for attempt in $(seq 1 60); do
    if docker exec "$app" curl -fsS --max-time 2 -o /dev/null http://127.0.0.1:7681/ 2>/dev/null; then
      docker exec --user codex "$app" sh -ec '
        test ! -r /var/lib/local-codex/ha/secrets.yaml
        test ! -w /var/lib/local-codex/ha/configuration.yaml
        test ! -x /var/lib/local-codex
        test ! -r /data/options.json
      '
      return
    fi
    sleep 1
  done
  docker logs "$app"
  exit 1
}
package() { docker exec --user codex -i "$app" ha-codex-package "$@"; }

start_with "$options"
if package list; then exit 1; fi
docker exec "$app" test ! -e "$mount/packages"
docker stop "$app"

jq '.allow_package_writes = true' "$options" > "$enabled"
start_with "$enabled"
body='input_boolean: {sample: {name: Sample}}'
echo "$body" | package put sample
test "$(package get sample)" = "$body"
test "$(docker exec "$app" cat "$mount/packages/local_codex/sample.yaml")" = "$body"
docker exec --user codex "$app" test ! -w "$mount/packages/local_codex"
docker exec --user ha-mcp "$app" test ! -w /run/ha-codex/packages/service.sock
test "$(docker exec "$app" cat "$mount/secrets.yaml")" = example
docker stop "$app"

start_with "$options"
if package list; then exit 1; fi
test "$(docker exec "$app" cat "$mount/packages/local_codex/sample.yaml")" = "$body"
docker stop "$app"
start_with "$enabled"
test "$(package get sample)" = "$body"
package remove sample
docker exec "$app" test ! -e "$mount/packages/local_codex/sample.yaml"
