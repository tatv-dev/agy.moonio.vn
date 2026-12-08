# AGY Control

Lightweight, flat dev-lite web console for browsing VPS projects, managing Git, editing files with Monaco Editor (VS Code core), and controlling Google Antigravity (`agy`) remotely from desktop and mobile.

## Security Architecture

- **Encrypted SQLite (SQLCipher)**: Full-database encryption via `better-sqlite3-multiple-ciphers` (`PRAGMA cipher = 'sqlcipher'`).
- **Password Hashing**: Node.js `crypto.scrypt` (`N=16384, r=8, p=1`) with per-user 16-byte random salt and `crypto.timingSafeEqual`.
- **Session Storage**: `HttpOnly`, `SameSite=Lax`, `Secure` cookies; only SHA-256 hashes are persisted in SQLite.
- **Account Lockout & Rate Limiting**: Progressive lockout after 5 failed login attempts (15 minutes) plus per-IP rate limiting.
- **Directory Partitioning (Workspace Jail)**: All file, Git, ACP, and PTY operations are strictly confined to `ALLOWED_ROOTS` using `fs.realpathSync` checks.

## Rocky Linux 9 Deployment

### 1. System Prerequisites
```bash
sudo dnf install -y nodejs git gcc-c++ make python3 sqlite
# Verify Node.js 20+ and agy CLI
node -v
agy --version
```

### 2. Install & Build
```bash
sudo mkdir -p /opt/agy-control /srv/projects
sudo useradd -r -m -d /opt/agy-control -s /bin/bash agyweb
sudo chown -R agyweb:agyweb /opt/agy-control /srv/projects

cd /opt/agy-control
# Copy repository files here, then:
npm install
npm run build
```

### 3. Configure `.env`
```bash
cp .env.example .env
# Generate 64-char hex keys:
openssl rand -hex 32
openssl rand -hex 32
```

Set in `/opt/agy-control/.env`:
```env
NODE_ENV=production
HOST=127.0.0.1
PORT=3847
TRUST_PROXY=true
COOKIE_SECURE=true
DB_PATH=/opt/agy-control/data/agy-control.db
DB_ENCRYPTION_KEY=<64-char-hex-1>
APP_MASTER_KEY=<64-char-hex-2>
ALLOWED_ROOTS=/srv/projects
AGY_BIN=agy
SESSION_TTL_HOURS=24
```
```bash
chmod 600 /opt/agy-control/.env
```

### 4. Create Admin User
```bash
npm run create-user -- --username admin --password "YourStrongPassword123" --role admin
```

### 5. Systemd Service (`systemctl`)

Copy the unit file and start the service:
```bash
sudo cp /opt/agy-control/deploy/agy-web.service /etc/systemd/system/agy-web.service
sudo systemctl daemon-reload
sudo systemctl enable --now agy-web
```

Verify status and logs:
```bash
sudo systemctl status agy-web
sudo journalctl -u agy-web -f
```

Useful service management commands:
```bash
sudo systemctl restart agy-web
sudo systemctl stop agy-web
```

> Note: `deploy/agy-web.service` uses `ProtectSystem=strict`. If you add new project directories outside `/srv/projects` to `ALLOWED_ROOTS`, add those paths to `ReadWritePaths=` in `/etc/systemd/system/agy-web.service`, then run `sudo systemctl daemon-reload && sudo systemctl restart agy-web`.

### 6. Reverse Proxy & Firewall (`firewalld`)

**Option A — Behind Nginx / Caddy (Recommended, HTTPS):**
```bash
# Allow Nginx outbound proxy under Rocky Linux SELinux
sudo setsebool -P httpd_can_network_connect 1

# Open HTTP (80) and HTTPS (443)
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```
See `deploy/Caddyfile.example` or `deploy/nginx-rocky.conf.example` for reverse proxy config.

**Option B — Direct Port Access (Internal/VPN only, without reverse proxy):**
Set `HOST=0.0.0.0` and `COOKIE_SECURE=false` in `/opt/agy-control/.env`, restart `agy-web`, then open port `3847/tcp`:
```bash
sudo firewall-cmd --permanent --add-port=3847/tcp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

## Projects under `/home` and GitHub

In **Projects → Add Project Folder**, choose **Open existing** to register a folder without copying files, or **Clone from GitHub** to create a new folder named after the selected repository. The browser starts at `/home` but only shows paths leading to allowed partitions. `/home` itself is not selectable, and an existing clone destination is never overwritten.

On Rocky Linux, create or choose a dedicated directory below `/home`. For example, to create a new partition:

```bash
sudo install -d -m 0750 -o agyweb -g agyweb /home/projects
sudo systemctl edit agy-web
```

Add this drop-in so `ProtectSystem=strict` does not prevent writes to the new partition:

```ini
[Service]
ReadWritePaths=/home/projects
```

Then add `/home/projects` under **Security → Allowed Partitions**. `ALLOWED_ROOTS` can seed the database on first setup, but if the database already has partitions, add the new path in the web UI. Do not add `/home` as a partition. Existing folders need appropriate permissions for `agyweb` on the folder and its ancestors. Restart the service after editing the unit or environment:

```bash
sudo systemctl daemon-reload
sudo systemctl restart agy-web
```

### Enable GitHub repository listing and cloning

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with `https://agy.moonio.vn/api/github/callback` as its **Callback URL**. Disable webhooks if not used. Set repository **Contents: Read-only** (Metadata is automatically read-only), then install the app on the repositories you want AGY Control to access.
2. Set these values in the server `.env` file and restart `agy-web`. The **Client ID** is not the numeric App ID. Keep the Client Secret on the server only. Configure the reverse proxy not to log the OAuth callback query string (it contains a one-time authorization code).

   ```dotenv
   GITHUB_APP_CLIENT_ID=
   GITHUB_APP_CLIENT_SECRET=
   GITHUB_APP_CALLBACK_URL=https://agy.moonio.vn/api/github/callback
   GITHUB_APP_SLUG=
   ```

3. Sign in to AGY Control as admin and choose **Projects → Add Project Folder → Clone from GitHub → Connect GitHub**. Authorize the app, select a repository and a parent folder, then choose **Clone repository**.

GitHub authorization is kept in server memory for the current web session; reconnect after expiration, logout or a server restart. The clone stores a clean HTTPS remote without a token. For subsequent private-repo pull/push in the Git tab, configure separate Git credentials (for example a repo-specific SSH deploy key, then switch the remote to SSH) for `agyweb`. Push requires write permission. Local Git actions continue to work without GitHub sign-in.

## Development

```bash
npm install
npm run create-user -- --username admin --password "devpassword123" --role admin
npm run dev
```
