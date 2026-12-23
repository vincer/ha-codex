#!/bin/bash
# Called once per app start as the terminal user, with a clean environment.
set -eu
umask 077
cd /data/workspace
if [ "$(id -un)" != codex ] || [ "${CODEX_HOME:-}" != /data/codex ]; then
  echo "Local Codex remote control skipped. Unexpected account or workspace." >&2
  exit 1
fi

# Never initiate sign-in or pairing automatically. Keep CLI output out of
# the Supervisor logs, including any account details or terminal prompts.
if ! login_status="$(codex login status 2>&1)" || [[ "${login_status,,}" != *chatgpt* ]]; then
  echo "Local Codex remote control skipped. Sign in with ChatGPT and restart the app." >&2
  exit 0
fi
unset login_status
echo "Starting Local Codex remote control for existing connections."
if ! codex app-server --listen unix:// --remote-control >/dev/null 2>&1; then
  echo "Local Codex remote control stopped unexpectedly. Check sign-in and restart the app." >&2
  exit 1
fi
