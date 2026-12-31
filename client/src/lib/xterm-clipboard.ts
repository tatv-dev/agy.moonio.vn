import type { Terminal as XTerm } from '@xterm/xterm';

function fallbackCopyText(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export async function copyTerminalText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand copy (e.g. non-HTTPS contexts)
  }
  return fallbackCopyText(text);
}

/**
 * Enables VS Code / Windows Terminal style clipboard shortcuts on xterm.js:
 * - Ctrl+C (when text is selected), Ctrl+Shift+C, Cmd+C -> copy selection
 * - Ctrl+C (when nothing is selected) -> pass through as SIGINT (\x03)
 * - Ctrl+V, Ctrl+Shift+V, Cmd+V -> block xterm's \x16 and let native paste fire
 */
export function attachTerminalClipboardShortcuts(term: XTerm): void {
  term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
    if (event.type !== 'keydown') return true;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || event.altKey) return true;

    const key = event.key.toLowerCase();

    if (key === 'c') {
      if (event.shiftKey || event.metaKey || term.hasSelection()) {
        const selection = term.getSelection();
        if (selection) {
          event.preventDefault();
          void copyTerminalText(selection);
        }
        return false;
      }
      // No selection on Ctrl+C -> keep normal SIGINT (^C) behavior.
      return true;
    }

    if (key === 'v') {
      // Do not call preventDefault() so the browser triggers the native paste
      // event on xterm's textarea (which handles bracketed paste and non-HTTPS).
      return false;
    }

    return true;
  });
}
