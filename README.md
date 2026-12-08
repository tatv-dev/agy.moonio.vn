# AGY Control

Lightweight, flat dev-lite web console for browsing VPS projects, managing Git, editing files with Monaco Editor (VS Code core), and controlling Google Antigravity (`agy`) remotely from desktop and mobile.

## Security Architecture

- **Encrypted SQLite (SQLCipher)**: Full-database encryption via `better-sqlite3-multiple-ciphers` (`PRAGMA cipher = 'sqlcipher'`).
- **Password Hashing**: Node.js `crypto.scrypt` (`N=16384, r=8, p=1`) with per-user 16-byte random salt and `crypto.timingSafeEqual`.
- **Session Storage**: `HttpOnly`, `SameSite=Lax`, `Secure` cookies; only SHA-256 hashes are persisted in SQLite.
- **Account Lockout & Rate Limiting**: Progressive lockout after 5 failed login attempts (15 minutes) plus per-IP rate limiting.
- **Project allowlist**: File and Git endpoints validate project paths against `ALLOWED_ROOTS`, including resolved symlink targets. AGY and PTY sessions check their project directory before launching. This is not OS-level isolation for commands they run, or per-user access control.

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
npm ci --include=dev --include=optional
npm run build
# Alternative: npm run build:swc
```

`npm run build:swc` uses the same type-checked Vite build for the client and type-checks the server before emitting ES modules with SWC. Both commands produce `client/dist/index.html` and `server/dist/index.js`; `npm start` and the systemd service are unchanged. Keep dev dependencies installed until the build completes; both builds also require the normal runtime dependencies (including native SQLite and PTY modules).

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

Copy the unit file and create a drop-in for each project directory that `agyweb` should be able to write to:
```bash
sudo cp /opt/agy-control/deploy/agy-web.service /etc/systemd/system/agy-web.service
sudo systemctl edit agy-web
```

For the example above, add:
```ini
[Service]
ReadWritePaths=/srv/projects
```

Then start the service:
```bash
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

> The unit uses `ProtectSystem=strict`. `ALLOWED_ROOTS` controls the app, not OS permissions. Create the folders first, give `agyweb` the necessary filesystem permissions, and set `ReadWritePaths=` for any folders it should be able to modify.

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

## Configure project folders

Set `ALLOWED_ROOTS` in the server `.env` to a comma-separated list of absolute, dedicated directories. Unset or empty means no project access. Use real paths, not symlink aliases, and avoid broad locations such as `/home`.

```dotenv
ALLOWED_ROOTS=/home/projects,/srv/projects
```

**Upgrading:** Before restarting, copy the roots you want to keep from **Security → Allowed Partitions** into `.env`. Legacy SQLite entries no longer grant access. Removing a root from `.env` hides its projects and prevents opening them; it does not delete their records or files.

For a new writable folder on Rocky Linux:

```bash
sudo install -d -m 0750 -o agyweb -g agyweb /home/projects
sudo systemctl edit agy-web
```

Include the writable project directories in the drop-in:

```ini
[Service]
ReadWritePaths=/home/projects /srv/projects
```

Restart after editing `.env` (also reload systemd if you changed its unit or drop-in):

```bash
sudo systemctl daemon-reload
sudo systemctl restart agy-web
```

**Security → Allowed Partitions** displays the configured folders read-only. **Projects → Add Project Folder** starts at the list of available roots; choose **Open existing** to register a folder or **Clone from GitHub** to create a new folder without overwriting an existing one. The allowlist is shared by all users of an instance; it does not isolate different users' projects.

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

## Optional ChatGPT / Codex (single trusted admin)

Install a current [Codex CLI](https://developers.openai.com/codex/cli) with App Server device-code support on the VPS. Confirm `agyweb` can execute the binary. Set the following in the server `.env`, then restart `agy-web`:

```dotenv
CODEX_BIN=/absolute/path/to/codex
CODEX_OWNER=admin
```

`CODEX_OWNER` is the **AGY Control username**, not the ChatGPT email. This opt-in mode deliberately restricts **all** web and WebSocket sessions to that admin so other web users cannot launch shells under the same service identity. Do not enable it on a shared instance, or authorize untrusted projects/OS users. Keep the DB directory and `codex-profile/` private and outside `ALLOWED_ROOTS`; the profile is stored beside the DB and must be writable by `agyweb` (the default systemd unit already permits `/opt/agy-control/data`). Use a separate OS identity or instance before sharing this feature. To return to multi-user mode, disconnect ChatGPT, stop the service, securely remove the dedicated `codex-profile/` directory, then unset both values and start again.

In **Settings → Accounts**, choose **Connect ChatGPT** and complete the device code on OpenAI’s verification page. If prompted, enable device-code authentication in your ChatGPT account/workspace settings. Start a **new** conversation, choose **ChatGPT · Codex**, select **Choose model**, and choose any model returned by Codex for the account. Change models when no turn is running; the same conversation continues with the chosen model on the next turn. Provider switches use a new conversation. After a disconnect and new sign-in, start a new Codex conversation; the previous chats remain readable locally.

Codex in this integration is **read-only**, with shell network access disabled and interactive tool approvals rejected. It does not auto-edit, commit, or push. This application setting does not replace OS isolation. Antigravity remains available separately. The Codex account is separate from GitHub and Google.

## Development

Copy `.env.example` to `.env` and set `ALLOWED_ROOTS` to your absolute development project directory before starting the app.

```bash
npm install
npm run create-user -- --username admin --password "devpassword123" --role admin
npm run dev
```
