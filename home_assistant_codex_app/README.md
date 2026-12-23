# Local Codex

Open **Open Web UI** on the app page to use Codex. Scripts and results persist in `/data/workspace`. Use device sign-in to connect the CLI to your ChatGPT account. Codex sign-in persists across restarts.

To connect Home Assistant, set `ha_mcp_url` to the HTTPS Device control endpoint ending in `/api/mcp/assist` and `ha_mcp_token` to a dedicated non-admin user’s token, then restart the app. In Codex, open `/mcp` or ask it for the current value of a sensor exposed to Assist.

If you already paired a phone through the experimental Codex CLI, set `remote_control_on_start` to true and restart the app to reconnect automatically. The setting defaults to false. It lets paired devices use the app’s Codex workspace and connected tools even when the web terminal is closed. Set it to false and restart the app to stop automatic startup. This preserves existing pairings.

See the [fork documentation](https://github.com/vincer/ha-codex#readme) for setup, permissions and backup details.
