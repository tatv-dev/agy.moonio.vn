import type { Terminal as XTerm } from '@xterm/xterm';

export interface TerminalShortcutOptions {
  onFind?: () => void;
}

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
 * Enables VS Code / Windows Terminal style clipboard & search shortcuts on xterm.js:
 * - Ctrl+C (when text is selected), Ctrl+Shift+C, Cmd+C -> copy selection
 * - Ctrl+C (when nothing is selected) -> pass through as SIGINT (\x03)
 * - Ctrl+V, Ctrl+Shift+V, Cmd+V -> block xterm's \x16 and let native paste fire
 * - Ctrl+F, Ctrl+Shift+F, Cmd+F -> open terminal search bar
 */
export function attachTerminalClipboardShortcuts(
  term: XTerm,
  options?: TerminalShortcutOptions,
): void {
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

    if (key === 'f' && options?.onFind) {
      event.preventDefault();
      options.onFind();
      return false;
    }

    return true;
  });
}

/**
 * Terminal-style right-click:
 * - If text is selected -> copy selection and clear highlight
 * - Otherwise -> paste from clipboard into terminal
 */
export function attachTerminalContextMenu(
  element: HTMLElement,
  term: XTerm,
  onPasteText: (text: string) => void,
): () => void {
  const handleContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    if (term.hasSelection()) {
      const sel = term.getSelection();
      if (sel) {
        void copyTerminalText(sel);
        term.clearSelection();
      }
      term.focus();
      return;
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (text) {
            onPasteText(text.replace(/\r\n/g, '\r').replace(/\n/g, '\r'));
            term.focus();
          }
        })
        .catch(() => {
          term.focus();
        });
    } else {
      term.focus();
    }
  };

  element.addEventListener('contextmenu', handleContextMenu);
  return () => element.removeEventListener('contextmenu', handleContextMenu);
}

/**
 * Tracks single-line commands typed into a terminal session before Enter.
 * Skips ANSI escape sequences, empty lines, leading-space commands, and multi-line pastes.
 */
export function createCommandLineTracker(onCommand: (command: string) => void) {
  let buffer = '';
  let ignoreUntilEnter = false;

  return {
    feed(data: string) {
      // Ignore escape sequences (arrows, Home/End, F-keys, etc.)
      if (data.startsWith('\x1b')) return;

      // Multi-line pasted payload: do not pollute command history
      if (data.length > 1 && (/[\r\n]/.test(data.slice(0, -1)) || data.includes('\n'))) {
        if (data.endsWith('\r') || data.endsWith('\n')) {
          buffer = '';
          ignoreUntilEnter = false;
        }
        return;
      }

      for (const ch of data) {
        if (ch === '\r' || ch === '\n') {
          if (!ignoreUntilEnter) {
            const raw = buffer;
            // Respect shell convention: commands starting with space are not stored
            if (raw.length >= 2 && !raw.startsWith(' ')) {
              const trimmed = raw.trim();
              if (trimmed.length >= 2 && trimmed.length <= 1024) {
                onCommand(trimmed);
              }
            }
          }
          buffer = '';
          ignoreUntilEnter = false;
        } else if (ch === '\x03' || ch === '\x04' || ch === '\x15') {
          // Ctrl+C / Ctrl+D / Ctrl+U resets current line
          buffer = '';
          ignoreUntilEnter = false;
        } else if (ch === '\x7f' || ch === '\b') {
          buffer = buffer.slice(0, -1);
        } else if (ch.charCodeAt(0) >= 0x20) {
          if (buffer.length < 1024) {
            buffer += ch;
          } else {
            ignoreUntilEnter = true;
          }
        }
      }
    },
    reset() {
      buffer = '';
      ignoreUntilEnter = false;
    },
  };
}
