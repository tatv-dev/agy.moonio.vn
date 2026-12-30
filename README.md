# AGY Control

Lightweight, flat dev-lite web console for browsing VPS projects, managing multi-repo Git, editing files with Monaco Editor (VS Code core), and orchestrating AI coding agents (**Google Antigravity**, **OpenAI Codex**, **External APIs**, and **Local Models**) remotely from desktop and mobile.

See [CHANGELOG.md](CHANGELOG.md) for recent changes.

## Table of Contents

- [Feature Overview](#feature-overview)
- [Slash Commands, Modes & Queue](#slash-commands-modes--queue)
- [AI Providers & CLI Installation](#ai-providers--cli-installation)
- [AGY Orchestrator](#agy-orchestrator)
- [Toolcall Redaction Rules](#toolcall-redaction-rules)
- [Explorer, Search, Multi-Git & Editor](#explorer-search-multi-git--editor)
- [Environment Variables](#environment-variables)
- [Security Architecture](#security-architecture)
- [Development & npm Scripts](#development--npm-scripts)
- [Rocky Linux 9 Deployment](#rocky-linux-9-deployment)

---

## Feature Overview

| Area | Features | Details |
| --- | --- | --- |
| **AI Agent Chat** | Multi-provider sessions, streaming Markdown + KaTeX + Mermaid | Switch seamlessly between **Antigravity (`acp`)**, **Codex (`codex`)**, **External API (`external`)**, and **Local (`local`)** with automatic context handoff. |
| **Slash Commands & Context** | `/compact`, `/init`, `/plan`, `/btw`, `/rewind`, `/clear`, Context Meter (`%`) | Unified `/` command + skill palette, live context window usage meter, turn checkpoints, and read-only planning. |
| **Message Queue** | Queue while working, **Send now (`↑`)**, Edit, Delete | Queue follow-up prompts; click **Send now (`↑`)** to interrupt the active turn and execute a queued prompt immediately. |
| **AGY Orchestrator** | `Auto` & `Pipeline` multi-agent delegation | Assign specialty roles and reasoning effort per model; main model stays in control and synthesizes worker outputs. |
| **Explorer & Search** | Tree browser, file-name & content search | Dimmed hidden files/folders, case-insensitive literal matching, line/column jump to Monaco Editor. |
| **Source Control (Multi-Git)** | Multi-repo detection, stage/unstage, commit, push, commit diffs | Automatically detects nested Git repos in a project, shows per-repo status, and renders read-only commit diffs. |
| **Code Editor** | Monaco Editor (VS Code core) | Multi-tab editing, find/replace, word wrap, undo/redo, inline & side-by-side diffs. |
| **Toolcall Redaction** | Built-in Git/ENV masking + Custom regex rules | Automatically masks tokens/secrets before External API calls, attachments, subagents, and persisted/displayed tool outputs. |
| **Built-in Dev Tools** | PTY Terminal, REST Client, DB Client, SSH | Interactive web terminal, API collection runner, MySQL / PostgreSQL / MongoDB explorer, and SSH manager (role-gated). |
| **Workspace & Security** | Encrypted SQLite (SQLCipher), RBAC, Multi-profile CLI accounts | Scoped user folder access, per-user tool permissions, CLI `setpriv` user/group isolation, and audit logs. |

---

## Slash Commands, Modes & Queue

### Built-in Slash Commands

Type `/` at the start of the chat composer to open the unified command & workspace skill palette:

| Command | Arguments | Behavior |
| --- | --- | --- |
| `/compact` | `[focus]` | Summarizes older turns into `compacted_summary` + `compacted_at` (resets Codex thread if applicable) and frees context window `%`. |
| `/init` | — | Scans project files, stack, and scripts to draft `AGENTS.md`, `GEMINI.md`, or `CLAUDE.md` with an editable preview modal. |
| `/plan` | `[task]` | Switches to read-only **Plan** mode (disables mutating tools/sandbox) and optionally runs `[task]` immediately. |
| `/btw` | `<question>` | Asks an ephemeral side question using recent context without saving anything to chat history. |
| `/rewind` | — | Opens turn checkpoints to roll back chat history and optionally restore Git tracked + untracked files (preserves `.env` and gitignored files). |
| `/clear` | — | Starts a fresh conversation draft. |
| `/skill` or `@skill` | — | Inserts a workspace skill from `.agents/skills`, `.claude/skills`, or global skill directories. |

### Execution Modes

| Mode | Antigravity (`acp`) | OpenAI Codex (`codex`) | External API (`external`) |
| --- | --- | --- | --- |
| **Plan** | Sends `session/set_mode` (`plan`) + read-only prompt instruction; no auto-approval. | `read-only` sandbox + read-only planning prompt. | Only exposes `list_dir`, `read_file`, `search_files`; blocks mutating tool calls. |
| **Review** *(default)* | Prompts for permission on edits/commands. | `read-only` sandbox (`approvalPolicy: 'never'`). | Prompts for permission before `write_file`, `edit_file`, or `run_command`. |
| **Turbo** | Auto-approves tool permission requests in the session. | `workspace-write` sandbox (network disabled). | Auto-approves tool calls in the session. |

### Message Queue Controls

When a turn is running, submitting a new message adds it to the **Queue** panel above the composer:
- **Send now (`↑`)**: Moves the item to the front, cancels/interrupts the currently running turn, and executes it immediately.
- **Edit (`✎`)** / **Delete (`🗑`)**: Update or remove queued items before they run.

---

## AI Providers & CLI Installation

| Provider | CLI / Backend | Configuration | Notes |
| --- | --- | --- | --- |
| **Google Antigravity** | `agy` CLI (ACP) | `AGY_BIN=agy`, multi-profile sandbox in **Settings → Accounts → Google · Antigravity** | Requires `agy >= 1.2.1` for isolated AGY Orchestrator workers. |
| **OpenAI Codex** | `codex` CLI (App Server) | `CODEX_BIN=/abs/path/to/codex`, `CODEX_OWNER=<admin>` | Supports multiple ChatGPT profiles via device-code auth and trusted user grants. |
| **External APIs** | HTTP (`openai-compatible` / `anthropic-messages`) | **Settings → External Providers** | API keys encrypted at rest in SQLite; supports tool calling and streaming. |
| **Local Models** | Local inference socket | `LOCAL_INFERENCE_SOCKET` | See [docs/local-inference.md](docs/local-inference.md). |

### Installing Antigravity CLI (`agy`)

1. Install the Antigravity CLI on the host/VPS and ensure it is in `PATH` (or set `AGY_BIN=/absolute/path/to/agy` in `.env`).
2. Verify installation and version:
   ```bash
   agy --version
   ```
3. In AGY Control, open **Settings → Accounts → Google · Antigravity** to create sandbox profiles, sign in via Google OAuth, check quota, and assign default profiles per project.

### Installing OpenAI Codex CLI (`codex`)

1. Install a current [Codex CLI](https://developers.openai.com/codex/cli) with App Server device-code support:
   ```bash
   npm install -g @openai/codex
   which codex
   codex --version
   ```
2. Set both variables in `.env` and restart the service:
   ```dotenv
   CODEX_BIN=/usr/local/bin/codex
   CODEX_OWNER=admin
   ```
   - `CODEX_OWNER` is the **AGY Control admin username** (not the ChatGPT email). Only this owner can manage sign-ins and profile access.
3. Open **Settings → Accounts → ChatGPT · Codex** to add profiles, click **Connect ChatGPT** (enable device-code auth if prompted), set the default star, and configure **Manage trusted users**.
   - Original profile keeps its existing directory; additional profiles use sibling `codex-profile-<UUID>/` directories outside `ALLOWED_ROOTS`.
   - Quota is cached per profile for 5 minutes.
   - To disable Codex: disconnect all profiles, stop the service, remove profile directories, and unset `CODEX_BIN` / `CODEX_OWNER`.

### CLI User & Group Isolation (`AGY_RUN_AS` / `CODEX_RUN_AS`)

On Linux deployments where the web service runs as `root`, set default OS identities in `.env` (`AGY_RUN_AS=agyweb:agyweb`, `CODEX_RUN_AS=agyweb:agyweb`) or configure them dynamically in **Settings → Server → CLI user & group**. AGY Control launches CLIs via `/usr/bin/setpriv` (`--reuid`, `--regid`, `--init-groups`, `--no-new-privs`) and provides a **Directory access check** tool in **Settings → Server** to verify Read/Write/Execute permissions.

> Before switching Codex to another user/group, stop the service, ensure the profile directory (`0700`) and `.agy-owner` (`0600`, containing `CODEX_OWNER` without a trailing newline) are owned by that `<user>:<group>`. Prefer running the entire service unprivileged where possible.

---

## AGY Orchestrator

Open the model menu in a project chat (ACP, Codex, or External), choose **AGY Orchestrator**, then **Enable**. Workers return proposals/analyses; the main chat model keeps its permissions and writes the final response.

| Mode | How It Works | Best For |
| --- | --- | --- |
| **Auto** | Select a worker pool and assign specialty roles per model (`System / Exec`, `UI / Frontend`, `Complex Logic`, `Docs / Research`, `Code Review`, `Testing / QA`). An ACP main model delegates via session-scoped HTTP MCP tools, or via an optional Planner. | Dynamic routing across specialized models. |
| **Pipeline** | Choose an **Executor** and optional **Planner** and **Reviewer**. Each stage sees the request and earlier outputs. | Structured plan → execute → review workflows. |

- **Reasoning effort:** Configure reasoning effort per planner/worker model when supported by the provider.
- **Limits & cancellation:** Up to **3 concurrent workers** per user, **6 worker calls per turn**, **90s timeout per call**. Cancel individual workers from their progress card or stop the turn to cancel all.
- **Availability:** Disabled for Local-only, Headless, and REST Scripts chats. External API workers require explicit opt-in.

---

## Toolcall Redaction Rules

Configure rules in **Settings → Toolcall Rules** to mask secrets before External API models, attachments, or subagents receive them, and in displayed/stored tool outputs for ACP and Codex CLIs.

| Rule Type | Default Path Pattern | Masking Behavior (Before → After) |
| --- | --- | --- |
| **Git config** *(Built-in)* | `**/.git/config, **/.gitconfig, **/.git-credentials` | `https://user:token@github.com/...` → `https://user:***@github.com/...`<br>`extraheader = ...` / `token = ...` → `= ***` |
| **.env file** *(Built-in)* | `**/.env, **/.env.*` | `DB_PASSWORD=secret` → `DB_PASSWORD=***`<br>`export API_KEY="abc"` → `export API_KEY=***` |
| **Custom regex** | Optional comma-separated globs (or all files) | Replaces JS `RegExp` (`gm`) matches with custom replacement (default `***`). |

The Add/Edit modal includes **Quick presets** (`API Key`, `Bearer / JWT`, `GitHub / GitLab Token`, `YAML / JSON Secret`, `Secrets .env file`), real-time regex validation, and an interactive **Live redaction tester**.

---

## Explorer, Search, Multi-Git & Editor

- **Explorer & Unified Search:** Click the search icon beside **Files** and switch between **Names / paths** (relative paths/folders) and **File contents** (UTF-8 text up to 2 MB). Hidden files/folders are visible and dimmed by default. Skips symlinks, `.git`, `node_modules`, and `dist`.
- **Multi-Git Source Control:** Automatically discovers all Git repositories inside a project folder, displays per-repo branch/ahead/behind/changed files, and supports staging, committing, pushing, and read-only commit diffs (merge commits compare against first parent).
- **Monaco Editor:** Supports file tabs, save, find/replace, undo/redo, word wrap, and inline or side-by-side diff previews.
- **Layout:** Drag the horizontal split between Explorer and Source Control or the sidebar's right edge (keyboard arrow keys supported).

---

## Environment Variables

Copy `.env.example` to `.env` and configure:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes (prod) | `development` | Set to `production` on VPS deployments. |
| `HOST` | No | `127.0.0.1` | Bind address (`127.0.0.1` behind reverse proxy, `0.0.0.0` for direct access). |
| `PORT` | No | `3847` | HTTP/WebSocket server listen port. |
| `TRUST_PROXY` | No | `true` | Trust `X-Forwarded-*` headers behind Nginx/Caddy. |
| `COOKIE_SECURE` | Yes (HTTPS) | `false` | Set `true` when served over HTTPS. |
| `DB_PATH` | Yes | `./data/agy-control.db` | SQLCipher database file path (keep outside `ALLOWED_ROOTS`). |
| `DB_ENCRYPTION_KEY` | Yes (prod) | — | 64-char hex key (`openssl rand -hex 32`) for SQLCipher DB encryption. |
| `APP_MASTER_KEY` | Yes (prod) | — | 64-char hex key (`openssl rand -hex 32`) for encrypting stored secrets/keys. |
| `ALLOWED_ROOTS` | Yes | *(empty)* | Comma-separated absolute project directories (empty = no project access). |
| `AGY_BIN` | No | `agy` | Antigravity CLI binary name or absolute path. |
| `AGY_RUN_AS` | No | *(inherit)* | Default Linux `user:group` for Antigravity CLI (e.g. `agyweb:agyweb`). |
| `CODEX_BIN` | No | *(empty)* | Absolute path to `codex` executable to enable ChatGPT · Codex. |
| `CODEX_OWNER` | If Codex enabled | *(empty)* | AGY Control **admin username** allowed to manage Codex profiles. |
| `CODEX_RUN_AS` | No | *(inherit)* | Default Linux `user:group` for Codex CLI. |
| `SESSION_TTL_HOURS` | No | `24` | Session cookie lifetime in hours. |
| `LOCAL_INFERENCE_SOCKET` | No | *(empty)* | Unix socket path for optional local inference service. |

---

## Security Architecture

| Layer | Implementation |
| --- | --- |
| **Database Encryption** | Full SQLite encryption via `better-sqlite3-multiple-ciphers` (`PRAGMA cipher = 'sqlcipher'`). |
| **Password Hashing** | Node.js `crypto.scrypt` (`N=16384, r=8, p=1`) + per-user 16-byte random salt + `crypto.timingSafeEqual`. |
| **Session Cookies** | `HttpOnly`, `SameSite=Lax`, `Secure` (when enabled); only SHA-256 hashes are persisted in SQLite. |
| **Brute-force Protection** | Progressive account lockout after 5 failed login attempts (15 minutes) + per-IP rate limiting. |
| **Path & Process Guardrails** | File/Git endpoints validate resolved paths (including symlinks) against `ALLOWED_ROOTS`; optional `setpriv` OS user/group isolation for CLIs. |
| **Toolcall Redaction** | Automatic secret masking across External APIs, attachments, subagents, and ACP/Codex tool outputs. |

---

## Development & npm Scripts

Copy `.env.example` to `.env`, set `ALLOWED_ROOTS` to your workspace directory, then run:

```bash
npm install
npm run create-user -- --username admin --password "devpassword123" --role admin
npm run dev
```

| Script | Command | Purpose |
| --- | --- | --- |
| `npm run dev` | `node scripts/dev.mjs` | Start client (Vite) and server in development mode. |
| `npm run build` | `npm --workspace client run build && npm --workspace server run build` | Full TypeScript check + production build for client and server. |
| `npm run build:swc` | `node scripts/build.mjs swc` | Parallel Vite + server SWC + incremental TypeScript checks. |
| `npm run build:fast` | `node scripts/build.mjs fast` | Fast local build skipping typechecks. |
| `npm run build:client` | `node scripts/build.mjs client` | Build and typecheck client workspace only. |
| `npm run build:server` | `node scripts/build.mjs server` | Build and typecheck server workspace only. |
| `npm run typecheck` | `node scripts/build.mjs typecheck` | Run TypeScript checks only. |
| `npm start` | `node server/dist/index.js` | Start production server from compiled `dist/`. |
| `npm run create-user` | `npm --workspace server run create-user --` | Create an admin or scoped user account from CLI. |

---

## Rocky Linux 9 Deployment

### 1. System Prerequisites
```bash
sudo dnf install -y nodejs git gcc-c++ make python3 sqlite
# Verify Node.js 20+ and CLI tools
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

Both `npm run build` and `npm run build:swc` produce `client/dist/index.html` and `server/dist/index.js`. Keep dev dependencies installed until the build completes; runtime also requires native SQLite and PTY modules.

### 3. Configure `.env`
```bash
cp .env.example .env
# Generate two 64-char hex keys:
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

Add writable project paths:
```ini
[Service]
ReadWritePaths=/srv/projects
```

Start and enable the service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now agy-web
sudo systemctl status agy-web
sudo journalctl -u agy-web -f
```

> The unit uses `ProtectSystem=strict`. `ALLOWED_ROOTS` controls the app, not OS permissions. Create project directories first, grant `agyweb` filesystem permissions, and add them to `ReadWritePaths=`.

### 6. Reverse Proxy & Firewall (`firewalld`)

**Option A — Behind Nginx / Caddy (Recommended, HTTPS):**
```bash
sudo setsebool -P httpd_can_network_connect 1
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

### 7. Configure Project Folders

Set `ALLOWED_ROOTS` in `.env` to comma-separated real paths (avoid symlinks or broad paths like `/home`). For new writable folders on Rocky Linux, add them to `ReadWritePaths=` in `sudo systemctl edit agy-web`, run `sudo systemctl daemon-reload && sudo systemctl restart agy-web`, then register or create projects from **Explorer** or **Settings → Folders**.
