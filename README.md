# AGY Control

Lightweight, flat dev-lite web console for browsing VPS projects, managing Git, editing files with Monaco Editor (VS Code core), and controlling Google Antigravity (`agy`) remotely from desktop and mobile.

## Project Search

In Explorer, click the magnifying glass beside **Files**. Choose **Names / paths** to search files and folders by project-relative path or **File contents** to search saved UTF-8 text. Searches use case-insensitive literal matching; press Enter to run the search. Explorer filters the tree, expands branches with results, and highlights matches. Click a text result to open the matching line in the editor.

The hidden-files toggle also applies to search. Search skips symlinks and common dependency/build directories (such as `.git`, `node_modules`, and `dist`). Content search skips binary files and files over 2 MB. Large searches can return partial results and show a limit warning.

## AGY Orchestrator

Open the model menu in a project chat (ACP, Codex or External), choose **AGY Orchestrator**, then **Enable**. This is separate from the native Antigravity Orchestrator. The main chat model keeps its existing permissions and writes the final answer. Workers return suggestions, not applied edits.

- **Auto:** select a worker pool and optionally assign multiple specialty roles (System / Exec, UI / Frontend, Complex Logic, Docs / Research, Code Review, Testing / QA) per model. With no explicit planner, an ACP main model can discover approved workers and delegate through session-scoped HTTP MCP tools if supported. Otherwise a single worker receives the task directly, or the first worker routes it among the pool. Select a planner to run a separate routing step instead.
- **Pipeline:** choose an executor and optionally a planner and reviewer. Each role sees the request and earlier proposals. Codex workers use a read-only project session; AGY, local and external workers receive text only. AGY workers require a compatible CLI (1.2.1 or newer), a profile without global hooks and a separate temporary workspace.
- **Sharing and limits:** selected models, including the main model, can receive task text, code and worker results. External API workers require explicit opt-in; ACP and Codex may also use cloud accounts. Calls may consume quota. Up to three workers can run concurrently per user, with six calls per turn and 90 seconds per call. Cancel a worker on its progress card or stop the main turn to cancel all workers.

Switching chats or reloading clears the selection for new messages. Already submitted messages keep their settings; editing a queued message removes delegation. Local-only, headless and REST scripts chats do not offer orchestration.

## Security Architecture

- **Encrypted SQLite (SQLCipher)**: Full-database encryption via `better-sqlite3-multiple-ciphers` (`PRAGMA cipher = 'sqlcipher'`).
- **Password Hashing**: Node.js `crypto.scrypt` (`N=16384, r=8, p=1`) with per-user 16-byte random salt and `crypto.timingSafeEqual`.
- **Session Storage**: `HttpOnly`, `SameSite=Lax`, `Secure` cookies; only SHA-256 hashes are persisted in SQLite.
- **Account Lockout & Rate Limiting**: Progressive lockout after 5 failed login attempts (15 minutes) plus per-IP rate limiting.
- **Project allowlist**: File and Git endpoints validate project paths against `ALLOWED_ROOTS`, including resolved symlink targets. AGY and PTY sessions check their project directory before launching. This is not OS-level isolation for commands they run, or per-user access control.

## Local models

See [Local inference on Rocky Linux 9](docs/local-inference.md) for the optional local model picker, chat, and Commit & Push skill.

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

`npm run build:swc` runs Vite, server SWC and both incremental TypeScript checks in parallel. Outputs are staged until all jobs succeed. Keep each workspace's `.cache` between builds for faster checks. Use `npm run build:client` or `npm run build:server` for one checked workspace, `npm run typecheck` for checks alone, or `npm run build:fast` to skip checks in local development only. The React SWC plugin uses SWC in development; Vite retains its default production bundler. Both commands produce `client/dist/index.html` and `server/dist/index.js`; `npm start` and the systemd service are unchanged. Keep dev dependencies installed until the build completes; both builds also require the normal runtime dependencies (including native SQLite and PTY modules).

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

**Settings → Folders** shows the configured roots. In **Explorer**, choose the project selector to switch projects or **Open a folder** to register an existing server folder. **New project** creates an empty directory under a selected allowed parent where the service can write, then opens it. Existing directories are never overwritten. The allowlist is shared by all users of an instance; it does not isolate different users' projects.

### Explorer, Source Control, and Editor

- On desktop, Explorer and Source Control stack in the left sidebar. Drag the horizontal divider to change the split, or the right edge to resize the sidebar. The separators also support arrow keys. The Git button in Explorer hides or restores Source Control. On mobile, use the **Files** and **Git** views.
- Source Control operates on the active local project. Select a commit and then a changed file to open a read-only, per-file comparison in the editor. Merge commits compare against their first parent. Binary and oversized files are listed but do not have a text preview.
- The editor supports file tabs, save, find/replace, undo/redo, word wrap, and inline or side-by-side diff. The diff does not change the working copy.
- Opening folders and using local Git does not require a GitHub connection. Pull/push, when used, rely on the Git remote and credentials configured for the server service account. Explorer no longer offers GitHub Connect or Clone, and the GitHub clone API has been removed.

### Model and reasoning controls

In the chat composer, choose **Choose model** to load the provider's options. When the current session reports a separate **Reasoning** selector, use it between turns. Only levels reported by the CLI for that model are shown. If the provider lists effort variants as separate models, choose the variant from the model list.

## Optional ChatGPT / Codex (multiple profiles)

Install a current [Codex CLI](https://developers.openai.com/codex/cli) with App Server device-code support on the VPS. Confirm `agyweb` can execute the binary. Set the following in the server `.env`, then restart `agy-web`:

```dotenv
CODEX_BIN=/absolute/path/to/codex
CODEX_OWNER=admin
```

`CODEX_OWNER` is the **AGY Control admin username**, not the ChatGPT email. Only this owner can manage sign-ins and access. The original profile keeps its existing directory and session bindings. Additional profiles use private sibling directories named `codex-profile-<UUID>/`. Keep all of them and the database outside `ALLOWED_ROOTS`. Back up the DB and profile directories together before upgrading.

In **Settings → Accounts → ChatGPT · Codex**, add a named profile, then use **Connect ChatGPT** and complete device verification on OpenAI’s site. Enable device-code authentication if prompted. The star selects the default for new conversations. Choose the profile in the chat model menu. Existing chats remain bound to their original profile and account; after disconnecting and signing in again, start a new chat. Different profiles can run turns concurrently. Quota is cached per profile for five minutes.

Use **Manage trusted users** to grant chat and quota access per connected profile. Disconnecting clears that profile’s grants. Grant access only to trusted operators: profiles separate CLI state, not OS permissions. They run under the same configured Codex OS identity. Do not grant access to untrusted tenants; use separate isolated instances for those. To disable Codex, disconnect all profiles, stop the service, securely remove their private directories and unset both variables.

Codex supports Read-only and Turbo (workspace-write). Shell network access stays disabled and interactive approvals are rejected. OS permissions still apply.

For an existing Linux deployment running the web service as root, you can set `AGY_RUN_AS=<user>:<group>` and `CODEX_RUN_AS=<user>:<group>` (for example `agyweb:agyweb`) in `.env` as defaults, and manage or override them dynamically from **Settings → Server** (**CLI user & group**). When configured to a different account from the service identity, AGY Control launches that CLI via `/usr/bin/setpriv` (`--reuid`, `--regid`, `--init-groups`, `--no-new-privs`). **Settings → Server** also includes a **Directory access check** tool to verify effective Read / Write / Execute permissions on projects, `ALLOWED_ROOTS`, and the Codex profile for any user/group. Prefer running the entire service unprivileged where possible. Code, binaries and configuration executed as root must not be writable by the CLI account.

Before switching Codex to another user/group, stop the service, back up the dedicated profile privately and ensure the existing profile and its contents belong to that `<user>:<group>`, with mode 0700 on the profile directory. Preserve `.agy-owner` (the AGY Control username, not the OS user). For a new split installation, pre-create the private profile and a 0600 `.agy-owner` containing exactly `CODEX_OWNER` without a trailing newline. Grant only required project access to the account, restart and verify `id` in Codex. No automatic recursive ownership changes or retry as root are performed.

## Development

Copy `.env.example` to `.env` and set `ALLOWED_ROOTS` to your absolute development project directory before starting the app.

```bash
npm install
npm run create-user -- --username admin --password "devpassword123" --role admin
npm run dev
```
