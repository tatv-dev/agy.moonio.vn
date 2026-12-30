import fs from 'node:fs';
import path from 'node:path';
import { assertPathInAllowedRoots } from '../projects/fs-safe.js';
import { isRestScriptsWorkspace } from '../rest-client/ai-policy.js';
import { redactToolOutput } from '../security/toolcall-redaction.js';

export const ALLOWED_INIT_TARGETS = ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md'] as const;
export type InitTargetFile = (typeof ALLOWED_INIT_TARGETS)[number];

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'target',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
]);

export interface ProjectInitScan {
  projectName: string;
  existingGuides: InitTargetFile[];
  detectedStack: string[];
  topEntries: string[];
  scripts: Record<string, string>;
  suggestedTarget: InitTargetFile;
  draftContent: string;
}

function safeReadJson(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function scanProjectForInit(projectRoot: string, targetFile: InitTargetFile = 'AGENTS.md'): ProjectInitScan {
  const safeRoot = assertPathInAllowedRoots(projectRoot);
  if (isRestScriptsWorkspace(safeRoot)) {
    throw new Error('/init is disabled for REST Scripts internal workspace.');
  }

  const projectName = path.basename(safeRoot);
  const existingGuides = ALLOWED_INIT_TARGETS.filter((f) => fs.existsSync(path.join(safeRoot, f)));

  const topEntries: string[] = [];
  try {
    const entries = fs.readdirSync(safeRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      topEntries.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
      if (topEntries.length >= 40) break;
    }
  } catch {
    // ignore
  }

  const detectedStack: string[] = [];
  const scripts: Record<string, string> = {};

  const rootPkg = safeReadJson(path.join(safeRoot, 'package.json'));
  if (rootPkg) {
    detectedStack.push('Node.js / npm');
    if (rootPkg.scripts && typeof rootPkg.scripts === 'object') {
      for (const [k, v] of Object.entries(rootPkg.scripts as Record<string, unknown>)) {
        if (typeof v === 'string') scripts[k] = redactToolOutput(v, { filePath: 'package.json' });
      }
    }
  }

  for (const sub of ['client', 'server', 'web', 'api', 'backend', 'frontend']) {
    const subPkg = safeReadJson(path.join(safeRoot, sub, 'package.json'));
    if (subPkg) {
      detectedStack.push(`${sub}/ (Node.js)`);
      if (subPkg.scripts && typeof subPkg.scripts === 'object') {
        for (const [k, v] of Object.entries(subPkg.scripts as Record<string, unknown>)) {
          if (typeof v === 'string') scripts[`${sub}:${k}`] = redactToolOutput(v, { filePath: `${sub}/package.json` });
        }
      }
    }
  }

  if (fs.existsSync(path.join(safeRoot, 'tsconfig.json'))) detectedStack.push('TypeScript');
  if (fs.existsSync(path.join(safeRoot, 'Cargo.toml'))) detectedStack.push('Rust (Cargo)');
  if (fs.existsSync(path.join(safeRoot, 'pyproject.toml')) || fs.existsSync(path.join(safeRoot, 'requirements.txt'))) {
    detectedStack.push('Python');
  }
  if (fs.existsSync(path.join(safeRoot, 'go.mod'))) detectedStack.push('Go');
  if (fs.existsSync(path.join(safeRoot, 'docker-compose.yml')) || fs.existsSync(path.join(safeRoot, 'Dockerfile'))) {
    detectedStack.push('Docker');
  }

  const lines: string[] = [
    `# ${projectName} — Agent Guide`,
    '',
    '## Overview',
    `Repository: \`${projectName}\``,
    detectedStack.length ? `Stack: ${detectedStack.join(', ')}` : 'Stack: General workspace',
    '',
    '## Repository Structure',
    ...(topEntries.length ? topEntries.map((e) => `- \`${e}\``) : ['- (empty workspace)']),
  ];

  const scriptEntries = Object.entries(scripts);
  if (scriptEntries.length > 0) {
    lines.push('', '## Common Commands');
    for (const [name, cmd] of scriptEntries.slice(0, 16)) {
      lines.push(`- \`${name}\`: \`${cmd}\``);
    }
  }

  lines.push(
    '',
    '## Working Conventions',
    '- Read relevant files before editing; preserve existing comments and public contracts.',
    '- Run project tests and typecheck/build after making changes.',
    '- Never expose secrets, `.env` values, or git credentials in outputs or commits.',
  );

  const suggestedTarget: InitTargetFile = existingGuides.includes(targetFile)
    ? targetFile
    : existingGuides[0] ?? targetFile;

  return {
    projectName,
    existingGuides,
    detectedStack,
    topEntries,
    scripts,
    suggestedTarget,
    draftContent: lines.join('\n') + '\n',
  };
}

export function writeInitGuide(
  projectRoot: string,
  targetFile: InitTargetFile,
  content: string,
): { path: string; targetFile: InitTargetFile; bytes: number } {
  if (!ALLOWED_INIT_TARGETS.includes(targetFile)) {
    throw new Error(`Invalid target file. Allowed: ${ALLOWED_INIT_TARGETS.join(', ')}`);
  }
  const safeRoot = assertPathInAllowedRoots(projectRoot);
  if (isRestScriptsWorkspace(safeRoot)) {
    throw new Error('/init is disabled for REST Scripts internal workspace.');
  }
  const targetPath = path.join(safeRoot, targetFile);
  const normalized = content.endsWith('\n') ? content : `${content}\n`;
  fs.writeFileSync(targetPath, normalized, 'utf8');
  return {
    path: targetPath,
    targetFile,
    bytes: Buffer.byteLength(normalized, 'utf8'),
  };
}
