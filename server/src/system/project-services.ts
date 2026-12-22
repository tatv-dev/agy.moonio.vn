import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectNginxPaths } from './nginx-paths.js';

const execFileAsync = promisify(execFile);

export interface MatchedLine {
  line: number;
  text: string;
}

export interface NginxProjectConfig {
  file: string;
  enabled: boolean;
  matchReason: string;
  serverNames: string[];
  listens: string[];
  roots: string[];
  proxyPasses: string[];
  matchedLines: MatchedLine[];
  content: string;
}

export interface SystemdProjectUnit {
  unit: string;
  file: string;
  activeState: string;
  subState: string;
  enabledState: string;
  description: string;
  workingDirectory: string;
  execStart: string;
  user: string;
  readWritePaths: string;
  matchedLines: MatchedLine[];
  content: string;
}

export interface SupervisorProgramInfo {
  name: string;
  directory: string;
  command: string;
  user: string;
  status: string;
}

export interface SupervisorProjectConfig {
  file: string;
  programs: SupervisorProgramInfo[];
  matchedLines: MatchedLine[];
  content: string;
}

export interface ProjectServicesReport {
  projectPath: string;
  platform: string;
  checkedAt: number;
  nginx: {
    serviceStatus: string;
    items: NginxProjectConfig[];
  };
  systemd: {
    items: SystemdProjectUnit[];
  };
  supervisor: {
    items: SupervisorProjectConfig[];
  };
}

function normalizeTargetPaths(projectRoot: string): string[] {
  const candidates = new Set<string>();
  const add = (p: string) => {
    const cleaned = p.replace(/[/\\]+$/, '');
    if (cleaned) candidates.add(cleaned);
  };
  add(projectRoot);
  try {
    add(fs.realpathSync(projectRoot));
  } catch {
    // Ignore realpath errors
  }
  return [...candidates];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesProjectPath(content: string, targets: string[]): MatchedLine[] {
  if (!targets.length) return [];
  const patterns = targets.map(
    (target) => new RegExp(`(^|[\\s="'(:;,])${escapeRegExp(target)}($|[\\s"'/);:,])`),
  );
  const matches: MatchedLine[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (patterns.some((re) => re.test(raw))) {
      matches.push({ line: i + 1, text: raw.trim().slice(0, 240) });
      if (matches.length >= 8) break;
    }
  }
  return matches;
}

function readTextSafe(filePath: string, maxBytes = 65536): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function clipContent(content: string, maxChars = 16384): string {
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars)}\n... (truncated)`;
}

async function runCommand(bin: string, args: string[], timeoutMs = 2500): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: String(stdout ?? '').trim() };
  } catch (err) {
    const stdout = err && typeof err === 'object' && 'stdout' in err ? String((err as { stdout?: unknown }).stdout ?? '').trim() : '';
    return { ok: false, stdout };
  }
}

function listDirFiles(dirPath: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true }).filter((d) => !d.name.startsWith('.'));
  } catch {
    return [];
  }
}

function parseNginxConfig(
  file: string,
  enabled: boolean,
  matchReason: string,
  content: string,
  { roots, matchedLines }: ReturnType<typeof inspectNginxPaths>,
): NginxProjectConfig {
  const serverNames = new Set<string>();
  const listens = new Set<string>();
  const proxyPasses = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const serverNameMatch = line.match(/^server_name\s+([^;]+);/);
    if (serverNameMatch) {
      for (const name of serverNameMatch[1].trim().split(/\s+/)) {
        if (name) serverNames.add(name);
      }
    }
    const listenMatch = line.match(/^listen\s+([^;]+);/);
    if (listenMatch) listens.add(listenMatch[1].trim());
    const proxyMatch = line.match(/^proxy_pass\s+([^;]+);/);
    if (proxyMatch) proxyPasses.add(proxyMatch[1].trim());
  }

  return {
    file,
    enabled,
    matchReason,
    serverNames: [...serverNames].slice(0, 12),
    listens: [...listens].slice(0, 6),
    roots: roots.slice(0, 6),
    proxyPasses: [...proxyPasses].slice(0, 6),
    matchedLines,
    content: clipContent(content),
  };
}

function extractProjectPorts(
  projectRoot: string,
  systemdUnits: SystemdProjectUnit[],
  supervisorConfigs: SupervisorProjectConfig[],
): Set<string> {
  const ports = new Set<string>();
  const addPort = (raw: string | undefined) => {
    if (!raw) return;
    const num = Number(raw);
    if (Number.isInteger(num) && num >= 1024 && num <= 65535) {
      ports.add(String(num));
    }
  };

  for (const envName of ['.env', '.env.production', '.env.local']) {
    const envContent = readTextSafe(path.join(projectRoot, envName), 32768);
    if (!envContent) continue;
    for (const m of envContent.matchAll(/^(?:PORT|APP_PORT|NEXT_PORT)\s*=\s*["']?(\d{4,5})["']?/gm)) {
      addPort(m[1]);
    }
  }

  const commandTexts = [
    ...systemdUnits.flatMap((u) => [u.execStart, u.content]),
    ...supervisorConfigs.flatMap((s) => [...s.programs.map((p) => p.command), s.content]),
  ];
  for (const text of commandTexts) {
    if (!text) continue;
    for (const m of text.matchAll(/(?:--port(?:\s+|=)|-p\s+|PORT=|(?:127\.0\.0\.1|localhost|0\.0\.0\.0):)(\d{4,5})\b/gi)) {
      addPort(m[1]);
    }
  }
  return ports;
}

function matchNginxProxyPort(proxyPasses: string[], projectPorts: Set<string>): string | null {
  if (!projectPorts.size) return null;
  for (const proxy of proxyPasses) {
    const m = proxy.match(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):(\d{4,5})\b/i);
    if (m && projectPorts.has(m[1])) return m[1];
  }
  return null;
}

function matchNginxServerOrFilename(file: string, serverNames: string[], folderName: string): boolean {
  if (!folderName) return false;
  const stem = path.basename(file).replace(/\.conf$/i, '').toLowerCase();
  if (stem === folderName) return true;
  for (const name of serverNames) {
    const normalized = name.toLowerCase().replace(/^www\./, '');
    if (normalized === folderName || name.toLowerCase() === folderName) return true;
  }
  return false;
}

async function scanNginx(
  targets: string[],
  projectPorts: Set<string>,
): Promise<{ serviceStatus: string; items: NginxProjectConfig[] }> {
  const seenRealPaths = new Set<string>();
  const enabledRealPaths = new Set<string>();
  const folderName = path.basename(targets[0] ?? '').toLowerCase();

  for (const dir of ['/etc/nginx/sites-enabled', '/etc/nginx/conf.d', '/etc/nginx/default.d', '/usr/local/etc/nginx/servers']) {
    for (const d of listDirFiles(dir)) {
      const full = path.join(dir, d.name);
      try {
        enabledRealPaths.add(fs.realpathSync(full));
      } catch {
        enabledRealPaths.add(full);
      }
    }
  }

  const candidateDirs: Array<{ dir: string; defaultEnabled: boolean; mainConfigOnly?: boolean }> = [
    { dir: '/etc/nginx/sites-enabled', defaultEnabled: true },
    { dir: '/etc/nginx/conf.d', defaultEnabled: true },
    { dir: '/etc/nginx/default.d', defaultEnabled: true },
    { dir: '/usr/local/etc/nginx/servers', defaultEnabled: true },
    { dir: '/etc/nginx', defaultEnabled: true, mainConfigOnly: true },
    { dir: '/usr/local/etc/nginx', defaultEnabled: true, mainConfigOnly: true },
    { dir: '/etc/nginx/sites-available', defaultEnabled: false },
  ];

  const items: NginxProjectConfig[] = [];
  for (const { dir, defaultEnabled, mainConfigOnly } of candidateDirs) {
    const names = mainConfigOnly ? ['nginx.conf'] : listDirFiles(dir).map(entry => entry.name);
    for (const name of names) {
      const full = path.join(dir, name);
      let real = full;
      try {
        real = fs.realpathSync(full);
      } catch {
        // Keep original path
      }
      if (seenRealPaths.has(real)) continue;
      seenRealPaths.add(real);

      const content = readTextSafe(real);
      if (!content) continue;

      const enabled = defaultEnabled || enabledRealPaths.has(real);
      const paths = inspectNginxPaths(content, targets);
      const parsed = parseNginxConfig(full, enabled, '', content, paths);

      let matchReason = '';
      if (paths.matchedLines.length > 0) {
        matchReason = 'root / alias path';
      } else {
        const matchedPort = matchNginxProxyPort(parsed.proxyPasses, projectPorts);
        if (matchedPort) {
          matchReason = `proxy_pass :${matchedPort}`;
        } else if (matchNginxServerOrFilename(full, parsed.serverNames, folderName)) {
          matchReason = 'server_name / filename';
        }
      }

      if (!matchReason) continue;
      parsed.matchReason = matchReason;
      items.push(parsed);
      if (items.length >= 20) break;
    }
    if (items.length >= 20) break;
  }

  const activeCheck = await runCommand('systemctl', ['is-active', 'nginx']);
  const serviceStatus = activeCheck.stdout || 'unknown';
  return { serviceStatus, items };
}

function extractIniValue(content: string, key: string): string {
  const re = new RegExp(`^${escapeRegExp(key)}\\s*=\\s*(.+)$`, 'im');
  const match = content.match(re);
  return match ? match[1].trim() : '';
}

async function scanSystemd(targets: string[]): Promise<SystemdProjectUnit[]> {
  const dirs = ['/etc/systemd/system', '/lib/systemd/system', '/usr/lib/systemd/system'];
  const seenUnits = new Set<string>();
  const matched: Array<{ unit: string; file: string; content: string; matchedLines: MatchedLine[] }> = [];

  for (const dir of dirs) {
    for (const d of listDirFiles(dir)) {
      const full = path.join(dir, d.name);
      if (d.isDirectory() && d.name.endsWith('.service.d')) {
        const unit = d.name.slice(0, -2);
        for (const dropIn of listDirFiles(full)) {
          if (!dropIn.name.endsWith('.conf')) continue;
          const dropInPath = path.join(full, dropIn.name);
          const content = readTextSafe(dropInPath);
          if (!content) continue;
          const matchedLines = matchesProjectPath(content, targets);
          if (!matchedLines.length) continue;
          matched.push({ unit, file: dropInPath, content, matchedLines });
        }
        continue;
      }

      if (!/\.(service|timer|socket)$/.test(d.name)) continue;
      if (seenUnits.has(d.name)) continue;
      seenUnits.add(d.name);

      const content = readTextSafe(full);
      if (!content) continue;
      const matchedLines = matchesProjectPath(content, targets);
      if (!matchedLines.length) continue;
      matched.push({ unit: d.name, file: full, content, matchedLines });
      if (matched.length >= 15) break;
    }
    if (matched.length >= 15) break;
  }

  const units: SystemdProjectUnit[] = [];
  for (const item of matched) {
    const show = await runCommand('systemctl', [
      'show',
      item.unit,
      '--no-pager',
      '-p', 'ActiveState',
      '-p', 'SubState',
      '-p', 'UnitFileState',
    ]);
    const props = new Map<string, string>();
    for (const line of show.stdout.split(/\r?\n/)) {
      const eq = line.indexOf('=');
      if (eq > 0) props.set(line.slice(0, eq), line.slice(eq + 1).trim());
    }
    units.push({
      unit: item.unit,
      file: item.file,
      activeState: props.get('ActiveState') || 'unknown',
      subState: props.get('SubState') || '',
      enabledState: props.get('UnitFileState') || '',
      description: extractIniValue(item.content, 'Description'),
      workingDirectory: extractIniValue(item.content, 'WorkingDirectory'),
      execStart: extractIniValue(item.content, 'ExecStart'),
      user: extractIniValue(item.content, 'User'),
      readWritePaths: extractIniValue(item.content, 'ReadWritePaths'),
      matchedLines: item.matchedLines,
      content: clipContent(item.content),
    });
  }

  return units;
}

function parseSupervisorPrograms(content: string): SupervisorProgramInfo[] {
  const programs: SupervisorProgramInfo[] = [];
  let current: SupervisorProgramInfo | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/[;#].*$/, '').trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[program:([^\]]+)\]$/i);
    if (sectionMatch) {
      if (current) programs.push(current);
      current = {
        name: sectionMatch[1].trim(),
        directory: '',
        command: '',
        user: '',
        status: '',
      };
      continue;
    }
    if (line.startsWith('[')) {
      if (current) {
        programs.push(current);
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key === 'directory') current.directory = value;
    else if (key === 'command') current.command = value;
    else if (key === 'user') current.user = value;
  }
  if (current) programs.push(current);
  return programs;
}

async function scanSupervisor(targets: string[]): Promise<SupervisorProjectConfig[]> {
  const candidateFiles: string[] = [];
  for (const dir of ['/etc/supervisor/conf.d', '/etc/supervisord.d']) {
    for (const d of listDirFiles(dir)) {
      if (/\.(conf|ini)$/i.test(d.name)) {
        candidateFiles.push(path.join(dir, d.name));
      }
    }
  }
  candidateFiles.push('/etc/supervisor/supervisord.conf', '/etc/supervisord.conf');

  const seen = new Set<string>();
  const matched: SupervisorProjectConfig[] = [];
  for (const file of candidateFiles) {
    if (seen.has(file)) continue;
    seen.add(file);
    const content = readTextSafe(file);
    if (!content) continue;
    const matchedLines = matchesProjectPath(content, targets);
    if (!matchedLines.length) continue;

    matched.push({
      file,
      programs: parseSupervisorPrograms(content),
      matchedLines,
      content: clipContent(content),
    });
    if (matched.length >= 15) break;
  }

  const programNames = [...new Set(matched.flatMap((m) => m.programs.map((p) => p.name)))];
  if (programNames.length > 0) {
    const statusRes = await runCommand('supervisorctl', ['status', ...programNames]);
    if (statusRes.stdout) {
      const statusMap = new Map<string, string>();
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2) {
          statusMap.set(parts[0], parts[1]);
        }
      }
      for (const item of matched) {
        for (const prog of item.programs) {
          prog.status = statusMap.get(prog.name) ?? '';
        }
      }
    }
  }

  return matched;
}

export async function inspectProjectServices(projectRoot: string): Promise<ProjectServicesReport> {
  const targets = normalizeTargetPaths(projectRoot);
  const [systemdItems, supervisorItems] = await Promise.all([
    scanSystemd(targets),
    scanSupervisor(targets),
  ]);
  const projectPorts = extractProjectPorts(targets[0] ?? projectRoot, systemdItems, supervisorItems);
  const nginx = await scanNginx(targets, projectPorts);

  return {
    projectPath: targets[0] ?? projectRoot,
    platform: process.platform,
    checkedAt: Date.now(),
    nginx,
    systemd: { items: systemdItems },
    supervisor: { items: supervisorItems },
  };
}
