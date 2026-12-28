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

## Optional package editing

Version 1.2.56 adds a permission and requires a manual update. Back up Home Assistant and Local Codex before installing. Supervisor mounts the full Home Assistant configuration read/write inside the app, even with the option off. The parent directory is root-only. The terminal and phone client have no direct file access through this mount.

To allow editing, enable **allow_package_writes** in Local Codex configuration, save and restart the app. Let the service create the `packages/local_codex` directory. The log should say **Package editing enabled for packages/local_codex**. A separate unprivileged service reads and writes individual package files in that directory through a local Unix socket. There is no new network listener. Leave the option off unless you trust everyone with terminal or paired-device access. Packages can perform powerful actions under Home Assistant's authority. Review changes before loading them.

1. If the Home Assistant configuration already has `packages: !include_dir_named packages`, it includes this subdirectory automatically. Otherwise, for a configuration with no existing packages, add the following to `configuration.yaml`. Merge into any existing `homeassistant:` section.

   ```yaml
   homeassistant:
     packages: !include_dir_named packages/local_codex
   ```

   For an existing mapping or a merge-named include, preserve that layout and follow the [package documentation](https://www.home-assistant.io/docs/configuration/packages/). Merge-named includes require the package name as an outer key. Keep basenames unique.
2. Ask Codex to use `ha-codex-package` to review and install a YAML package. Commands accept a lowercase identifier without an extension, starting with a letter and containing up to 63 letters, digits or underscores. Files are UTF-8, up to 512 KiB. A put replaces the named file atomically. Read and back up any previous version before changing it.

   ```bash
   ha-codex-package list
   ha-codex-package put example < example.yaml
   ha-codex-package get example
   ```

3. Check the configuration in the Home Assistant YAML tools and restart Core only after a successful check. The package command itself never reloads or restarts Core. To remove a file, use `ha-codex-package remove example` and repeat the check.

Turning off the option and restarting the app stops the service. Installed packages remain in place. If the folder already exists under a different owner or is a symlink, the service refuses to take it over. The terminal still starts. Review the directory with a Home Assistant file editor before retrying.

## Access and storage

- The terminal runs as an unprivileged Linux user in the app container. It cannot traverse the private configuration mount. The app requests no Docker socket, Home Assistant Core or Supervisor management API grant.
- A separate process accepts local MCP requests and forwards them only to the configured HTTPS Assist endpoint. It holds the Home Assistant token. The shell sees a loopback URL.
- Codex sign-in and preferences persist in `/data/codex`. App backups can contain credentials. Protect those backups and rotate the dedicated token before it expires.
- Patch compatibility uses the container as the execution boundary. Shell commands can reach network services accessible from the app. Device-control permissions govern calls through Home Assistant.
- The web terminal uses Home Assistant’s authenticated ingress. The terminal shares the availability of that route.

## Optional remote control

For an existing Codex phone pairing, enable `remote_control_on_start` and restart the app. Leave **Start on boot** enabled. Once the app starts, the experimental CLI phone service runs independently of the web terminal. It uses the existing ChatGPT sign-in and a local Unix socket. It opens no new listening network port and creates no pairing codes. If you sign in after startup, restart the app to try again.

This option defaults to off. Paired clients can use the Codex workspace, its network access and available tools, including any configured Home Assistant connection. To stop automatic startup, disable the option and restart the app. To revoke a pairing, remove it separately.

The [upstream project](https://github.com/ambient-home-systems/ha-codex) maintains the original app. Updates to this fork are reviewed and published independently.
