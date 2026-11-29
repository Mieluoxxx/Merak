# Deploying Merak on Mac Mini (Public Internet Guide)

Merak builds into a single Node.js HTTP + WebSocket + MCP server (`@merak/server`) that also serves the compiled React frontend (`apps/web/dist`).

## 1. Build

```bash
pnpm install --frozen-lockfile
pnpm build
```

## 2. Configure Production Environment

Create `.env` (or inject into `launchd`) using [`.env.example`](../.env.example):

```bash
openssl rand -base64 32
```

Set `BETTER_AUTH_SECRET` to the generated value (the server refuses to boot in `NODE_ENV=production` with the development default).
Set `PUBLIC_BASE_URL`, `BETTER_AUTH_URL`, and `WEB_ORIGIN` to your HTTPS domain (e.g. `https://merak.example.com`), and keep `HOST=127.0.0.1` when fronting with a reverse proxy or tunnel on the same Mac Mini.

## 3. Run Behind HTTPS Reverse Proxy

### Option A: Cloudflare Tunnel (no router port forwarding required)

Point your Cloudflare Tunnel ingress hostname to `http://127.0.0.1:3000`.
WebSockets (`/ws`), Streamable HTTP MCP (`/mcp`), and media upload tickets (`/api/upload-tickets/*`) work over the single origin.

### Option B: Caddy (automatic Let's Encrypt TLS)

```caddyfile
merak.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## 4. Keep Alive on macOS (`launchd`)

Example `~/Library/LaunchAgents/com.merak.server.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.merak.server</string>
  <key>WorkingDirectory</key>
  <string>/Users/yourname/merak</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>apps/server/dist/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key><string>production</string>
    <key>HOST</key><string>127.0.0.1</string>
    <key>PORT</key><string>3000</string>
    <key>TRUST_PROXY</key><string>true</string>
    <key>PUBLIC_BASE_URL</key><string>https://merak.example.com</string>
    <key>BETTER_AUTH_URL</key><string>https://merak.example.com</string>
    <key>WEB_ORIGIN</key><string>https://merak.example.com</string>
    <key>BETTER_AUTH_SECRET</key><string>REPLACE_WITH_STRONG_SECRET</string>
    <key>DATA_DIR</key><string>/Users/yourname/merak-data</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/yourname/merak-data/server.out.log</string>
  <key>StandardErrorPath</key><string>/Users/yourname/merak-data/server.err.log</string>
</dict>
</plist>
```

Note: Node's built-in `--env-file=.env` flag (Node 22+) can also be used if you prefer loading `.env` directly.

## 5. First-Time Registration & Invite Policy

1. Open `https://merak.example.com` and register the first account — the first user automatically becomes the instance administrator (`isAdmin = true`), even if `DEFAULT_REGISTRATION_MODE` is `invite_only` or `closed`.
2. In the sidebar under **Workspace → Admin & Backups**, switch registration mode between:
   - **Open**: anyone can sign up.
   - **Invite Only**: new sign-ups require a valid invite code (`MRK-XXXX-XXXX`) or `?invite=...` link.
   - **Closed**: all public sign-ups are blocked.

## 6. Automated Backups & One-Command Recovery

Merak includes a built-in backup engine (no external cron or manual `sqlite3` scripts required):

- **Online SQLite snapshots**: uses SQLite's online backup API (`sqlite.backup()`) safe under active WAL writes, immediately verifies every snapshot with `PRAGMA integrity_check`, computes `SHA-256`, and writes `manifest.json`.
- **Incremental media archive**: mirrors `MEDIA_DIR` into `<BACKUP_DIR>/media` copying only new content-addressed files, preserving historical attachments even if deleted later.
- **Retention & UI**: defaults to running every `6` hours and keeping the latest `30` snapshots (`BACKUP_INTERVAL_HOURS`, `BACKUP_RETENTION_COUNT`). Admins can also trigger **Backup Now**, inspect verification status, and download `.db` snapshots from **Workspace → Admin & Backups**.
- **Off-host / external drive tip**: set `BACKUP_DIR` to an external SSD (e.g. `/Volumes/BackupSSD/merak-backups`) or sync `<BACKUP_DIR>` to cloud/NAS.

CLI commands (pass `--env-file=.env` on Node 22+ if loading production env vars from `.env`):

```bash
# Trigger an online hot backup right now
pnpm backup

# List available snapshots
pnpm backup:list

# Restore a snapshot safely (stop the Merak launchd service first!)
launchctl unload ~/Library/LaunchAgents/com.merak.server.plist
pnpm backup:restore -- <snapshot-id>
launchctl load ~/Library/LaunchAgents/com.merak.server.plist
```

`backup:restore` automatically takes a `pre-restore` safety snapshot of the current database before replacing it and runs `PRAGMA integrity_check` afterwards.
