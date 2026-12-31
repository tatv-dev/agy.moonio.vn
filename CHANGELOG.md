# Changelog

All notable changes to this project are documented here in reverse chronological order (newest-first by date).

## 2026-12-31

- **Feat**: Add workspace keyboard shortcuts: `Ctrl+F` (in-chat search bar using CSS Highlights without mutating React DOM), `Ctrl+Shift+F` (open project Search & Replace sidebar), `Ctrl+S` (global prevent browser Save Page dialog while keeping EditorPanel save active), and `Alt+N` (start new chat) (`ChatSearchBar.tsx`, `ChatSearchBar.css`, `AgyChatPanel.tsx`, `WorkspacePage.tsx`, `ProjectSidebar.tsx`, `EditorPanel.tsx`).
- **Feat**: Add `Ctrl+F` / `Cmd+F` / `Ctrl+Shift+F` terminal search (`@xterm/addon-search`), terminal-style right-click copy/paste, and server-synced recent command history (last 30 commands per project/SSH server) to both Workspace Terminal and SSH Terminal (`terminal_command_history`, `agent-routes.ts`, `xterm-clipboard.ts`, `TerminalSearchBar.tsx`, `TerminalHistoryPopover.tsx`, `TerminalWidgets.css`, `TerminalDrawer.tsx`, `SshTerminalView.tsx`).
- **Fix**: Enable `Ctrl+C` (copy when selected, `SIGINT` when empty), `Ctrl+Shift+C`/`Cmd+C`, and `Ctrl+V`/`Ctrl+Shift+V`/`Cmd+V` (native paste without sending `\x16`) in both Workspace Terminal and SSH Terminal (`xterm-clipboard.ts`, `TerminalDrawer.tsx`, `SshTerminalView.tsx`).
- **Feat**: Add Search & Replace (`POST /api/projects/:id/replace`) with single-file and Replace All controls (literal, case-sensitive, whole-word, regex, and include filter), and automatically refresh active project search results whenever files change (`project-search.ts`, `routes.ts`, `ProjectSidebar.tsx`, `ProjectSearch.tsx`, `ProjectSearch.css`).
- **UI**: Restore the rewound user prompt directly into the main chat composer (focused at end) after confirming **Undo to this point** or `/rewind` (`AgyChatPanel.tsx`, `ChatSlashFeatures.tsx`).
- **UI**: Clicking Edit on a queued message now loads its text directly into the main chat composer and focuses the cursor at the end for comfortable editing, saving back to the same queue slot on Send/Enter (`AgyChatPanel.tsx`).

## 2026-12-30

- **UI**: Improve vertical spacing in chat messages between `.chat-markdown`, `.chat-detail` (Agent activity), headers, and consecutive blocks on `.chat-canvas` (`index.css`).
- **Security**: Expand built-in `env_file` redaction rule to also mask `*.env` and `*.env.*` files (e.g., `deploy/env/orchestrator.env`) and auto-upgrade existing DB rule rows (`toolcall-redaction.ts`).
- **Feat**: Sync **AGY Orchestrator** toggle/config and **OpenCode CLI** models inside **Settings → Default model** with live two-way sync to the chat composer (`WorkspaceSettings.tsx`, `AgyChatPanel.tsx`).
- **Feat**: Add **OpenCode CLI** as a first-class chat provider (`mode: 'opencode'`) directly in the main chat model dropdown with native session mapping, live tool progress, and token/cache tracking (`opencode-runtime.ts`, `agent-routes.ts`, `ws-handler.ts`, `external/routes.ts`, `UnifiedModelMenu.tsx`, `AgyChatPanel.tsx`).
- **Feat**: Persist native OpenCode `sessionID` mapping (`opencode_sessions` table) and token/cache metrics across follow-ups via `--session`, avoiding redundant context re-sending (`db/index.ts`, `opencode-worker.ts`, `registry.ts`, `turn.ts`).
- **Fix**: Treat **OpenCode CLI** as ready automatically when `opencode models` returns available free/local models without requiring `auth login` (`runtime-status.ts`).
- **Fix**: Remove `localStorage` persistence for AGY Orchestrator and Auto-compact preferences so server `/api/auth/preferences` is the single source of truth (`AgyChatPanel.tsx`).
- **Feat**: Sync AGY Orchestrator enabled state and config with server user preferences (`/api/auth/preferences`) and auto-restore across new chats, project switches, and reloads (`db/index.ts`, `auth/routes.ts`, `AgyChatPanel.tsx`, `types.ts`).
- **Feat**: Integrate **OpenCode CLI** into AGY Orchestrator with automatic `opencode models` scanning (free models prioritized), `opencode run --standalone --format json` worker execution, live tool progress streaming, and stripped secret env vars (`opencode-worker.ts`, `registry.ts`, `turn.ts`, `ChatOrchestration.tsx`).
- **Feat**: Add **OpenCode CLI** status check, version check, npm update check & 1-click update to **Settings → Server** alongside AGY and Codex (`config.ts`, `runtime-status.ts`, `system/routes.ts`, `ServerSettings.tsx`).
- **Feat**: Add **OpenCode Zen** preset (`https://opencode.ai/zen/v1`), update DeepSeek default model to `deepseek-flash`, and recognize `1M` context window for DeepSeek models (`external/store.ts`, `session-compaction.ts`).
- **UI**: Add compact cached **Usage** pill on the left above the chat composer, balanced with Context Meter / Compact on the right (`AgyQuota.tsx`, `AgyChatPanel.tsx`, `ChatSlashFeatures.css`).
- **Refactor**: Introduce shared UI primitive components (`UiButton`, `UiSwitch`, `UiSelect`, `UiBadge`, `UiTooltipHeading`) in `client/src/components/ui` and standardize `ToolcallRulesSettings`, `UsersSettings`, and `ChatSlashFeatures` for consistent desktop & mobile UI/UX.
- **Feat**: Move Toolcall Redaction Rules description into a heading hover tooltip and track per-provider violation counts for redaction and blocked path rules (`toolcall-redaction.ts`, `provider-path-policy.ts`, `system/routes.ts`, `ToolcallRulesSettings.tsx`).
- **Security**: Add per-Custom-Provider blocked path rules in Toolcall Rules to restrict directory/file access across workspace tools and shell commands (`provider-path-policy.ts`, `external/runtime.ts`, `api-workers.ts`, `system/routes.ts`, `ToolcallRulesSettings.tsx`).
- **UI**: Match Toolcall Redaction Rules toggle switch to the icon-only borderless Active switch in Workspace accounts (`ToolcallRulesSettings.tsx`, `ToolcallRulesSettings.css`).
- **Feat**: Add `/learn` session conventions memory (`AGENTS.md`/`GEMINI.md`/`CLAUDE.md`), live external worker toolcall progress streaming on SubagentCards, per-project `/verify` verification hook with auto-verify retries, server-synced Auto-compact preferences, and inline **Undo to this point** checkpoint button on user chat messages (`session-learn.ts`, `verify-hook.ts`, `api-workers.ts`, `auth/routes.ts`, `AgyChatPanel.tsx`, `ChatSlashFeatures.tsx`, `ChatOrchestration.tsx`).
- **UI**: Simplify Toolcall Redaction Rules to toggle-only (Enabled/Disabled) and close redaction gaps on headless attachments and persisted file diffs (`ToolcallRulesSettings.tsx`, `acp-bridge.ts`, `external/runtime.ts`).
- **Feat**: Persist last AGY Orchestrator configuration in localStorage and add 1-click Turn on/Turn off toggle in model menu (`AgyChatPanel.tsx`, `UnifiedModelMenu.tsx`).
- **Security**: Add built-in Toolcall Redaction Rules for Private/SSH keys and Database/Cache connection strings (MariaDB, MySQL, PostgreSQL, SQL/MSSQL, MongoDB, Redis, JDBC/ADO.NET) (`toolcall-redaction.ts`, `db/index.ts`, `ToolcallRulesSettings.tsx`).
- **Feat**: Enable write and execute workspace tools by default for External API orchestrator workers (with Toolcall Redaction enforcement), add HTTP 400 / `reasoning_content` compatibility, and surface safe HTTP error codes (`api-workers.ts`, `external/runtime.ts`, `orchestration/turn.ts`).
- **Fix**: Track per-request context window tokens (`last_context_tokens`) for accurate Context Meter & Auto-compact triggering, and raise External API tool-call step limit from 20 to 80 with a clear continuation notice (`db/index.ts`, `session-compaction.ts`, `external/runtime.ts`).
- **UI**: Keep History and New chat header buttons always visible on mobile alongside Rewind and Fork (`index.css`).
- **Feat**: Open another project in a new browser tab when a project is already active (`WorkspacePage.tsx`).
- **UI**: Position Context Meter & Compact bar directly above the chat composer and improve mobile responsiveness across dialogs, queue, and settings (`AgyChatPanel.tsx`, `ChatSlashFeatures.css`, `ToolcallRulesSettings.css`, `index.css`).
- **UI**: Move Context Meter, Compact, and Auto-compact settings to the top-right chat header (`AgyChatPanel.tsx`, `ChatSlashFeatures.css`).
- **UI**: Refine Workspace accounts switch size & sidebar responsiveness, remove path from Allowed project folders placeholder, and standardize all Settings Add buttons to compact gray `Add` (`UsersSettings.tsx`, `ToolcallRulesSettings.tsx`, `SkillsSettings.tsx`, `WorkspaceSettings.tsx`, `CodexAccount.tsx`, `index.css`).
- **Feat**: Add Auto-compact with on/off toggle, configurable % threshold, and automatic post-turn compaction (`ChatSlashFeatures.tsx`, `AgyChatPanel.tsx`, `session-compaction.ts`).
- **UI** (`e57a7e4`): Compact workspace account action buttons (`26px × 26px`) and borderless height-matched Active switch (`UsersSettings.tsx`, `index.css`).
- **UI** (`e53bd00`): Redesign Toolcall Redaction Rules add/edit modal with quick presets, real-time regex validation, and interactive live redaction tester (`ToolcallRulesSettings.tsx`, `ToolcallRulesSettings.css`).
- **Feat** (`c3bb639`): Add Send-now (`↑`) action for queued chat messages across ACP, Codex, External, and Local runtimes (`AgyChatPanel.tsx`, `ws-handler.ts`, runtimes).
- **Feat** (`3b9dc7f`): Add `/compact`, `/init`, `/plan`, `/btw`, `/rewind` turn checkpoints, live Context Window Meter (`%`), and unified `/` slash command palette (`ChatSlashFeatures.tsx`, `session-compaction.ts`, `init-guide.ts`, `session-checkpoints.ts`, `session-btw.ts`).

## 2026-12-29

- **UI** (`7754a39`): Show clear before-after masking examples in Toolcall Rules UI (`ToolcallRulesSettings.tsx`).
- **Security** (`ec27dd3`): Add configurable toolcall redaction rules for git config tokens, `.env` RHS values, and custom regex patterns (`toolcall-redaction.ts`, `ToolcallRulesSettings.tsx`, DB & API).
- **Feat** (`6a621bc`): Add reasoning effort selection for AGY Orchestrator planner and worker pool models (`ChatOrchestration.tsx`, orchestration backend & tests).
