import fs from 'node:fs';
import path from 'node:path';

// Tokenize only enough of nginx's syntax to locate static root/alias directives.
const tokens = /#[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{};]|(?:\\[\s\S]|[^\s{};#"'\\])+/g;

function isInside(folder: string, candidate: string): boolean {
  const paths = folder.startsWith('/') && candidate.startsWith('/') ? path.posix : path;
  if (!paths.isAbsolute(folder) || !paths.isAbsolute(candidate)) return false;
  const relative = paths.relative(folder, candidate);
  return !paths.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${paths.sep}`);
}

export function inspectNginxPaths(content: string, projectPaths: string[]) {
  const roots = new Set<string>();
  const matchedLines: Array<{ line: number; text: string }> = [];
  const lines = content.split('\n');
  let lineIndex = 0;
  let nextLineOffset = (lines[0]?.length ?? 0) + 1;
  let directive: { token: string; index: number }[] = [];

  for (const { 0: token, index } of content.matchAll(tokens)) {
    if (token.startsWith('#')) continue;
    if (token === '{' || token === '}' || token === ';') {
      const name = directive[0]?.token;
      if (token === ';' && directive.length === 2 && (name === 'root' || name === 'alias')) {
        const arg = directive[1].token;
        const folder = (/^["']/.test(arg) ? arg.slice(1, -1) : arg).replace(/\\([\s"'#;{}\\])/g, '$1');
        roots.add(folder);
        if (matchedLines.length < 8 && !folder.includes('$') && !folder.includes('\0') && (folder.startsWith('/') || path.isAbsolute(folder))) {
          let matches = projectPaths.some(project => isInside(project, folder));
          if (!matches) {
            try {
              const resolved = fs.realpathSync(folder);
              matches = projectPaths.some(project => isInside(project, resolved));
            } catch { /* The build output may not exist yet. */ }
          }
          if (matches) {
            while (directive[0].index >= nextLineOffset && lineIndex + 1 < lines.length) {
              nextLineOffset += lines[++lineIndex].length + 1;
            }
            if (matchedLines.at(-1)?.line !== lineIndex + 1) {
              matchedLines.push({ line: lineIndex + 1, text: lines[lineIndex].trim().slice(0, 240) });
            }
          }
        }
      }
      directive = [];
    } else {
      directive.push({ token, index });
    }
  }

  return { roots: [...roots], matchedLines };
}
