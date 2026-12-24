import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

const execFileAsync = promisify(execFile);

export type CliProvider = 'agy' | 'codex';

export type SystemUser = {
  name: string;
  uid: number;
  gid: number;
  primaryGroup: string;
  home: string;
  shell: string;
  system: boolean;
};

export type SystemGroup = {
  name: string;
  gid: number;
  members: string[];
};

export type ServiceIdentity = {
  user: string;
  group: string;
  uid: number | null;
  gid: number | null;
  label: string;
};

export type DirectoryAccessEntry = {
  path: string;
  label: string;
  kind: 'project' | 'allowed_root' | 'codex_profile';
  exists: boolean;
  owner: string | null;
  mode: string | null;
  read: boolean;
  write: boolean;
  execute: boolean;
};

export type SandboxCheckResult = {
  status: 'ok' | 'failed' | 'skipped';
  detail: string;
};

const ACCOUNT_SEGMENT_RE = /^[a-z_][a-z0-9._-]{0,31}$/i;

export function parseRunAs(raw: string): { user: string; group: string; normalized: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length !== 2) throw new Error('Invalid user:group format. Use "user:group" or leave empty.');
  const [user, group] = parts;
  if (!ACCOUNT_SEGMENT_RE.test(user) || !ACCOUNT_SEGMENT_RE.test(group)) {
    throw new Error('Invalid user or group name.');
  }
  return { user, group, normalized: `${user}:${group}` };
}

function readEtcGroups(): SystemGroup[] {
  if (process.platform !== 'linux') return [];
  try {
    const content = fs.readFileSync('/etc/group', 'utf8');
    const groups: SystemGroup[] = [];
    for (const line of content.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(':');
      if (parts.length < 4) continue;
      const name = parts[0].trim();
      const gid = Number.parseInt(parts[2], 10);
      if (!name || !Number.isFinite(gid)) continue;
      const members = parts[3] ? parts[3].split(',').map((m) => m.trim()).filter(Boolean) : [];
      groups.push({ name, gid, members });
    }
    return groups.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function readEtcPasswd(groupsByGid: Map<number, string>): SystemUser[] {
  if (process.platform !== 'linux') return [];
  try {
    const content = fs.readFileSync('/etc/passwd', 'utf8');
    const users: SystemUser[] = [];
    for (const line of content.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(':');
      if (parts.length < 7) continue;
      const name = parts[0].trim();
      const uid = Number.parseInt(parts[2], 10);
      const gid = Number.parseInt(parts[3], 10);
      const home = parts[5] ?? '';
      const shell = parts[6] ?? '';
      if (!name || !Number.isFinite(uid) || !Number.isFinite(gid)) continue;
      const primaryGroup = groupsByGid.get(gid) ?? String(gid);
      const isNoLogin = /(?:nologin|false)$/i.test(shell);
      const system = uid !== 0 && uid < 1000 && isNoLogin;
      users.push({ name, uid, gid, primaryGroup, home, shell, system });
    }
    return users.sort((a, b) => {
      if (a.system !== b.system) return a.system ? 1 : -1;
      if (a.uid === 0) return -1;
      if (b.uid === 0) return 1;
      return a.name.localeCompare(b.name);
    });
  } catch {
    return [];
  }
}

export function listSystemUsersAndGroups(): {
  platform: NodeJS.Platform;
  canSwitchUser: boolean;
  users: SystemUser[];
  groups: SystemGroup[];
} {
  if (process.platform !== 'linux') {
    let username = 'service';
    try { username = os.userInfo().username; } catch { /* ignore */ }
    return {
      platform: process.platform,
      canSwitchUser: false,
      users: [{ name: username, uid: 0, gid: 0, primaryGroup: username, home: os.homedir(), shell: '', system: false }],
      groups: [{ name: username, gid: 0, members: [username] }],
    };
  }
  const groups = readEtcGroups();
  const groupsByGid = new Map(groups.map((g) => [g.gid, g.name]));
  const users = readEtcPasswd(groupsByGid);
  const canSwitchUser = typeof process.geteuid === 'function' && process.geteuid() === 0;
  return { platform: process.platform, canSwitchUser, users, groups };
}

export function getServiceIdentity(): ServiceIdentity {
  if (process.platform === 'linux' && typeof process.geteuid === 'function' && typeof process.getegid === 'function') {
    const uid = process.geteuid();
    const gid = process.getegid();
    const groups = readEtcGroups();
    const groupsByGid = new Map(groups.map((g) => [g.gid, g.name]));
    const users = readEtcPasswd(groupsByGid);
    const user = users.find((u) => u.uid === uid)?.name ?? String(uid);
    const group = groupsByGid.get(gid) ?? String(gid);
    return { user, group, uid, gid, label: `${user}:${group}` };
  }
  let user = 'service';
  try { user = os.userInfo().username; } catch { /* ignore */ }
  return { user, group: user, uid: null, gid: null, label: user };
}

export function getProcessIdentity(pid: number): string | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const uidMatch = status.match(/^Uid:\s+\d+\s+(\d+)/m);
    const gidMatch = status.match(/^Gid:\s+\d+\s+(\d+)/m);
    if (!uidMatch || !gidMatch) return null;
    const uid = Number.parseInt(uidMatch[1], 10);
    const gid = Number.parseInt(gidMatch[1], 10);
    if (!Number.isFinite(uid) || !Number.isFinite(gid)) return null;
    const groups = readEtcGroups();
    const groupsByGid = new Map(groups.map((g) => [g.gid, g.name]));
    const users = readEtcPasswd(groupsByGid);
    const user = users.find((u) => u.uid === uid)?.name ?? String(uid);
    const group = groupsByGid.get(gid) ?? String(gid);
    return `${user}:${group}`;
  } catch {
    return null;
  }
}

export function getEnvDefaultRunAs(provider: CliProvider): string {
  return provider === 'codex' ? config.codex.runAs : config.agyRunAs;
}

export function getCliRunAs(provider: CliProvider): string {
  try {
    const row = getDb()
      .prepare('SELECT run_as FROM cli_runtime_identities WHERE provider = ?')
      .get(provider) as { run_as: string } | undefined;
    if (row) return row.run_as;
  } catch {
    // DB may not be initialized in isolated unit tests; fall back to env default.
  }
  return getEnvDefaultRunAs(provider);
}

export function setCliRunAs(provider: CliProvider, rawRunAs: string): string {
  const parsed = parseRunAs(rawRunAs);
  const normalized = parsed ? parsed.normalized : '';
  if (parsed && process.platform === 'linux') {
    const { users, groups } = listSystemUsersAndGroups();
    if (!users.some((u) => u.name === parsed.user)) {
      throw new Error(`System user "${parsed.user}" was not found in /etc/passwd.`);
    }
    if (!groups.some((g) => g.name === parsed.group)) {
      throw new Error(`System group "${parsed.group}" was not found in /etc/group.`);
    }
  }
  getDb()
    .prepare(
      `INSERT INTO cli_runtime_identities (provider, run_as, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET run_as = excluded.run_as, updated_at = excluded.updated_at`,
    )
    .run(provider, normalized, Date.now());
  return normalized;
}

export function isDifferentFromServiceIdentity(runAs: string, platform = process.platform): boolean {
  const parsed = parseRunAs(runAs);
  if (!parsed) return false;
  if (platform !== 'linux') return true;
  const service = getServiceIdentity();
  return parsed.user !== service.user || parsed.group !== service.group;
}

export function wrapCliCommand(
  provider: CliProvider,
  bin: string,
  args: string[],
  opts?: { runAs?: string; platform?: NodeJS.Platform },
): { bin: string; args: string[]; runAs: string } {
  const platform = opts?.platform ?? process.platform;
  const effectiveRunAs = opts?.runAs !== undefined ? opts.runAs : getCliRunAs(provider);
  const parsed = parseRunAs(effectiveRunAs);
  if (!parsed) return { bin, args, runAs: '' };
  if (platform !== 'linux') {
    throw new Error('Switching CLI user/group is only supported on Linux.');
  }
  // If running under the same user:group as the service, no setpriv wrapper is required.
  if (opts?.runAs === undefined && !isDifferentFromServiceIdentity(parsed.normalized, platform)) {
    return { bin, args, runAs: parsed.normalized };
  }
  return {
    bin: '/usr/bin/setpriv',
    args: [
      `--reuid=${parsed.user}`,
      `--regid=${parsed.group}`,
      '--init-groups',
      '--no-new-privs',
      '--',
      bin,
      ...args,
    ],
    runAs: parsed.normalized,
  };
}

export function applyRunAsEnv(
  env: NodeJS.ProcessEnv,
  provider: CliProvider,
  runAsOverride?: string,
): NodeJS.ProcessEnv {
  const effective = runAsOverride !== undefined ? runAsOverride : getCliRunAs(provider);
  const parsed = parseRunAs(effective);
  if (!parsed) return env;
  return { ...env, USER: parsed.user, LOGNAME: parsed.user };
}

function collectInspectablePaths(): Array<{ path: string; label: string; kind: DirectoryAccessEntry['kind'] }> {
  const items: Array<{ path: string; label: string; kind: DirectoryAccessEntry['kind'] }> = [];
  const seen = new Set<string>();
  const add = (p: string, label: string, kind: DirectoryAccessEntry['kind']) => {
    const resolved = path.resolve(p);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ path: resolved, label, kind });
  };

  try {
    const projects = getDb()
      .prepare('SELECT name, root_path FROM projects ORDER BY name ASC')
      .all() as Array<{ name: string; root_path: string }>;
    for (const proj of projects) {
      add(proj.root_path, proj.name, 'project');
    }
  } catch { /* ignore */ }

  for (const root of config.allowedRoots) {
    add(root, 'Allowed root', 'allowed_root');
  }

  if (config.codex.bin) {
    add(config.codex.home, 'Codex profile', 'codex_profile');
  }

  return items;
}

async function checkCodexSandboxLaunch(
  parsed: { user: string; group: string; normalized: string } | null,
): Promise<SandboxCheckResult> {
  if (process.platform !== 'linux' || !config.codex.bin) {
    return { status: 'skipped', detail: 'Codex Linux sandbox check is only available on Linux when Codex is configured.' };
  }
  if (!fs.existsSync(config.codex.home)) {
    return { status: 'skipped', detail: 'Codex profile directory does not exist yet.' };
  }
  const delegated = Boolean(parsed && isDifferentFromServiceIdentity(parsed.normalized));
  const bin = delegated ? '/usr/bin/setpriv' : config.codex.bin;
  const args = delegated
    ? [
        `--reuid=${parsed!.user}`,
        `--regid=${parsed!.group}`,
        '--init-groups',
        '--no-new-privs',
        '--',
        config.codex.bin,
        'sandbox',
        '--',
        '/bin/echo',
        'agy-sandbox-ok',
      ]
    : ['sandbox', '--', '/bin/echo', 'agy-sandbox-ok'];
  const baseEnv: NodeJS.ProcessEnv = {
    CODEX_HOME: config.codex.home,
    HOME: config.codex.home,
  };
  for (const key of ['PATH', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    if (process.env[key]) baseEnv[key] = process.env[key];
  }
  const env = applyRunAsEnv(baseEnv, 'codex', parsed ? parsed.normalized : '');
  try {
    const { stdout } = await execFileAsync(bin, args, {
      cwd: config.codex.home,
      env,
      timeout: 8000,
      maxBuffer: 32 * 1024,
      windowsHide: true,
    });
    if (stdout.includes('agy-sandbox-ok')) {
      return { status: 'ok', detail: 'Codex sandbox launched successfully (bwrap user namespace OK).' };
    }
    return { status: 'failed', detail: 'Codex sandbox exited without expected output.' };
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
    const raw = `${typeof e.stderr === 'string' ? e.stderr : ''}\n${typeof e.stdout === 'string' ? e.stdout : ''}\n${typeof e.message === 'string' ? e.message : ''}`;
    const lines = stripVTControlCharacters(raw)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const match = lines.find((l) => /bwrap:|permission denied|error|failed|denied/i.test(l)) ?? lines[0];
    return {
      status: 'failed',
      detail: (match || 'Codex sandbox failed to launch.').slice(0, 240),
    };
  }
}

export async function checkDirectoryAccess(rawRunAs: string): Promise<{
  runAs: string;
  resolvedAs: string;
  paths: DirectoryAccessEntry[];
  sandbox: SandboxCheckResult;
}> {
  const parsed = parseRunAs(rawRunAs);
  const service = getServiceIdentity();
  const resolvedAs = parsed ? parsed.normalized : service.label;
  const targets = collectInspectablePaths();

  const { users, groups } = listSystemUsersAndGroups();
  const usersByUid = new Map(users.map((u) => [u.uid, u.name]));
  const groupsByGid = new Map(groups.map((g) => [g.gid, g.name]));

  if (parsed && process.platform === 'linux') {
    if (!users.some((u) => u.name === parsed.user)) {
      throw new Error(`System user "${parsed.user}" was not found in /etc/passwd.`);
    }
    if (!groups.some((g) => g.name === parsed.group)) {
      throw new Error(`System group "${parsed.group}" was not found in /etc/group.`);
    }
  }

  const meta = targets.map((t) => {
    try {
      const st = fs.statSync(t.path);
      const ownerUser = usersByUid.get(st.uid) ?? String(st.uid);
      const ownerGroup = groupsByGid.get(st.gid) ?? String(st.gid);
      const mode = '0' + (st.mode & 0o777).toString(8).padStart(3, '0');
      return { ...t, exists: true, owner: `${ownerUser}:${ownerGroup}`, mode };
    } catch {
      return { ...t, exists: false, owner: null, mode: null };
    }
  });

  let flagsList: Array<{ read: boolean; write: boolean; execute: boolean }> | null = null;
  if (process.platform === 'linux' && parsed && targets.length > 0 && isDifferentFromServiceIdentity(parsed.normalized)) {
    const script = 'for p in "$@"; do r=0; w=0; x=0; [ -r "$p" ] && r=1; [ -w "$p" ] && w=1; [ -x "$p" ] && x=1; printf "%s%s%s\\n" "$r" "$w" "$x"; done';
    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/setpriv',
        [
          `--reuid=${parsed.user}`,
          `--regid=${parsed.group}`,
          '--init-groups',
          '--no-new-privs',
          '--',
          '/bin/sh',
          '-c',
          script,
          '--',
          ...targets.map((t) => t.path),
        ],
        { timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true },
      );
      const lines = stdout.trim().split(/\r?\n/);
      if (lines.length === targets.length) {
        flagsList = lines.map((line) => ({
          read: line[0] === '1',
          write: line[1] === '1',
          execute: line[2] === '1',
        }));
      }
    } catch (err) {
      throw new Error(
        `Could not check access as ${parsed.normalized}: ${err instanceof Error ? err.message : 'setpriv failed'}`,
      );
    }
  }

  const paths: DirectoryAccessEntry[] = meta.map((m, idx) => {
    if (!m.exists) {
      return { ...m, read: false, write: false, execute: false };
    }
    if (flagsList) {
      return { ...m, ...flagsList[idx] };
    }
    const can = (bit: number) => {
      try { fs.accessSync(m.path, bit); return true; } catch { return false; }
    };
    return {
      ...m,
      read: can(fs.constants.R_OK),
      write: can(fs.constants.W_OK),
      execute: can(fs.constants.X_OK),
    };
  });

  const sandbox = await checkCodexSandboxLaunch(parsed);

  return {
    runAs: parsed ? parsed.normalized : '',
    resolvedAs,
    paths,
    sandbox,
  };
}
