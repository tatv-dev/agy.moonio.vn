---
name: agy-control-web-ui
description: >-
  Use when building, modifying, or reviewing any AGY Control web UI in client/.
  Use lucide-react as the only UI icon library, avoid emoji and decorative
  gradients, and prefer compact icon actions when their meaning is clear.
---

# AGY Control web UI

Apply this skill to new and changed React components and styles in `client/`. Match nearby screens before introducing a new pattern; do not redesign unrelated UI.

## Icons and labels

- Use named imports from `lucide-react` for all authored UI icons. Do not use emoji, Unicode pictograms, another icon library, or hand-drawn SVG as substitutes. Do not strip emoji from user-entered content, filenames, logs, or chat messages.
- Prefer icon-only buttons for familiar, repeated actions in toolbars and rows: `Pencil` for edit, `Trash2` for delete, `FolderPlus` for a new folder, and `X` for close. Do not repeat a visible label beside a familiar icon just to fill space.
- Give each icon-only control an accessible name and a tooltip or `title`. Include the target where useful, such as ``aria-label={`Delete ${name}`}``. Hide decorative icons from assistive technology with `aria-hidden="true"`. Reuse the app's button classes, focus indicators, and disabled states; an icon is not a replacement for existing confirmations or permissions.
- Keep concise visible text for form labels, errors, primary or unfamiliar actions, and destructive confirmations. Do not rely on color or an icon alone to communicate important state.

## Visual style

- Use the current theme tokens and shared styles (for example `--surface`, `--border`, `--text`, `--muted`, and `--accent`). Prefer solid surfaces, subtle borders, and consistent spacing. Do not introduce decorative gradients; keep a gradient only when it conveys information or is explicitly required.
- Keep controls aligned and easy to scan. Reuse existing icon sizes and button hit areas. For selects and comboboxes, follow the [dropdown chevron spacing skill](../dropdown-chevron-spacing/SKILL.md).

## Before finishing

- Review changed controls at narrow widths and with long labels; verify focus, keyboard behavior, disabled states, and accessible names.
- Check that no authored emoji, alternate icon libraries, or decorative gradients were added. Run `npm --workspace client run typecheck` for client code changes.
