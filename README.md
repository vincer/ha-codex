# Local Codex for Home Assistant OS

Local Codex runs the Codex CLI on a Home Assistant OS machine. Its terminal can run local network diagnostics, keep scripts and results, and use the devices exposed to Home Assistant Assist. Open the terminal from the app page with **Open Web UI**. The sidebar shortcut is optional.

This fork of [HA Codex v1.2.53](https://github.com/ambient-home-systems/ha-codex/tree/v1.2.53) retains the upstream terminal, model selection and persistent sessions. It uses a private workspace and a separate process for Home Assistant authentication.

## Installation

1. Add `https://github.com/vincer/ha-codex` to the repositories under **Settings → Apps → Install app**.
2. Install **Local Codex**, configure the optional Home Assistant connection, and start the app.
3. Open **Open Web UI** and follow the Codex device sign-in prompt. OpenAI handles model requests over the internet. Commands execute on the Home Assistant machine inside the app.
4. Keep **Start on boot** enabled. A persistent terminal session survives disconnecting the browser. Files persist across app restarts in `/data/workspace`. Save scripts and results there.

## Home Assistant connection

Enable the [Home Assistant MCP server](https://www.home-assistant.io/integrations/mcp_server/) and select the entities to expose to Assist. Create a dedicated regular Home Assistant user and obtain a bearer token for that account. In the app configuration, set `ha_mcp_url` to your certificate-valid HTTPS URL ending in `/api/mcp/assist`, and set `ha_mcp_token` to that account’s token. Save and restart the app. You can start the terminal without configuring this connection.

Inside Codex, use `/mcp` to inspect the `homeassistant` server. As a first check, ask Codex to read a named exposed sensor and report its current value and unit. The available tools and entities come from Home Assistant. The Assist endpoint can also operate exposed devices.

## Access and storage

- The terminal runs as an unprivileged Linux user in the app container. Home Assistant’s live configuration and the Docker socket are outside its filesystem. The app requests no Home Assistant Core or Supervisor management API grant.
- A separate process accepts local MCP requests and forwards them only to the configured HTTPS Assist endpoint. It holds the Home Assistant token. The shell sees a loopback URL.
- Codex sign-in and preferences persist in `/data/codex`. App backups can contain credentials. Protect those backups and rotate the dedicated token before it expires.
- Patch compatibility uses the container as the execution boundary. Shell commands can reach network services accessible from the app. Device-control permissions govern calls through Home Assistant.
- The web terminal uses Home Assistant’s authenticated ingress. The terminal shares the availability of that route.

## Optional remote control

For an existing Codex phone pairing, enable `remote_control_on_start` and restart the app. Leave **Start on boot** enabled. Once the app starts, the experimental CLI phone service runs independently of the web terminal. It uses the existing ChatGPT sign-in and a local Unix socket. It opens no new listening network port and creates no pairing codes. If you sign in after startup, restart the app to try again.

This option defaults to off. Paired clients can use the Codex workspace, its network access and available tools, including any configured Home Assistant connection. To stop automatic startup, disable the option and restart the app. To revoke a pairing, remove it separately.

The [upstream project](https://github.com/ambient-home-systems/ha-codex) maintains the original app. Updates to this fork are reviewed and published independently.
