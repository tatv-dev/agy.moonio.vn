# Changelog

All notable changes to this project are documented here in reverse chronological order (newest-first by date).

## 2026-12-30

- **Feat**: Add Auto-compact with on/off toggle, configurable % threshold, and automatic post-turn compaction (`ChatSlashFeatures.tsx`, `AgyChatPanel.tsx`, `session-compaction.ts`).
- **Docs**: Expand `README.md` with feature tables, slash commands, CLI installation guide, toolcall redaction reference, env vars, and npm scripts (`README.md`).
- **Docs**: Add `CHANGELOG.md` and `update-changelog-on-commit` workspace skill (`CHANGELOG.md`, `.agents/skills/update-changelog-on-commit/SKILL.md`).
- **UI** (`e57a7e4`): Compact workspace account action buttons (`26px × 26px`) and borderless height-matched Active switch (`UsersSettings.tsx`, `index.css`).
- **UI** (`e53bd00`): Redesign Toolcall Redaction Rules add/edit modal with quick presets, real-time regex validation, and interactive live redaction tester (`ToolcallRulesSettings.tsx`, `ToolcallRulesSettings.css`).
- **Feat** (`c3bb639`): Add Send-now (`↑`) action for queued chat messages across ACP, Codex, External, and Local runtimes (`AgyChatPanel.tsx`, `ws-handler.ts`, runtimes).
- **Feat** (`3b9dc7f`): Add `/compact`, `/init`, `/plan`, `/btw`, `/rewind` turn checkpoints, live Context Window Meter (`%`), and unified `/` slash command palette (`ChatSlashFeatures.tsx`, `session-compaction.ts`, `init-guide.ts`, `session-checkpoints.ts`, `session-btw.ts`).

## 2026-12-29

- **UI** (`7754a39`): Show clear before-after masking examples in Toolcall Rules UI (`ToolcallRulesSettings.tsx`).
- **Security** (`ec27dd3`): Add configurable toolcall redaction rules for git config tokens, `.env` RHS values, and custom regex patterns (`toolcall-redaction.ts`, `ToolcallRulesSettings.tsx`, DB & API).
- **Feat** (`6a621bc`): Add reasoning effort selection for AGY Orchestrator planner and worker pool models (`ChatOrchestration.tsx`, orchestration backend & tests).
