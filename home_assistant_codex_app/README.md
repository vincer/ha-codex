# Local Codex

Open **Open Web UI** on the app page to use Codex. Scripts and results persist in `/data/workspace`. Use device sign-in to connect the CLI to your ChatGPT account. Codex sign-in persists across restarts.

**Home Assistant access** is disabled by default. Version 1.2.57 grants the app Core API administrator permission. Back up before updating. In **Configuration**, choose `manage` for YAML editing, entity readings, configuration checks and Core restarts. Choose `manage_and_control` to also allow direct service calls, including locks and alarms. Save and restart Local Codex. The setting applies to the terminal and all paired clients. Loaded YAML can operate devices in either mode. Return to `disabled` and restart Local Codex to revoke management access.

For an independent Assist connection, set `ha_mcp_url` to the HTTPS Device control endpoint ending in `/api/mcp/assist` and `ha_mcp_token` to a dedicated non-admin user’s token, then restart the app. In Codex, open `/mcp` or ask it for the current value of a sensor exposed to Assist.

If you already paired a phone through the experimental Codex CLI, set `remote_control_on_start` to true and restart the app to reconnect automatically. The setting defaults to false. It lets paired devices use the app’s Codex workspace and connected tools even when the web terminal is closed. Set it to false and restart the app to stop automatic startup. This preserves existing pairings.

**Optional package editing** is disabled by default. Version 1.2.56 mounts the Home Assistant configuration inside a root-only directory. Enable `allow_package_writes`, save and restart Local Codex to allow the terminal and paired clients to use `ha-codex-package` in `packages/local_codex`. Review package contents before loading them. Turning off editing and restarting the app leaves installed packages in place.

With management and package editing enabled, Codex can handle the one-time package include and configuration check. See the [management instructions](https://github.com/vincer/ha-codex#optional-home-assistant-management) for permissions, backup and rollback details.
