import { execFile } from 'node:child_process';
import { constants, promises as fs, type Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { promisify } from 'node:util';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { profileHome } from '../codex/profiles.js';
import { getCliRunAs, getServiceIdentity, isDifferentFromServiceIdentity, listSystemUsersAndGroups, parseRunAs } from './cli-identity.js';

const execFileAsync = promisify(execFile);

function savedOwner() {
  const runAs = parseRunAs(getCliRunAs('codex'));
  const service = getServiceIdentity();
  const { users, groups } = listSystemUsersAndGroups();
  const uid = runAs ? users.find(u => u.name === runAs.user)?.uid : service.uid;
  const gid = runAs ? groups.find(g => g.name === runAs.group)?.gid : service.gid;
  if (uid == null || gid == null) throw new Error('Cannot resolve the saved Codex user/group.');
  return { uid, gid, owner: runAs?.normalized ?? service.label };
}

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const fdPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;

// Pin directories during traversal. Never dereference CLI aliases or chown shared inodes.
async function inspect(home: string, target: ReturnType<typeof savedOwner>, repair: boolean) {
  const root = await fs.open(home, flags | constants.O_DIRECTORY);
  let mismatches = 0;
  let changed = 0;
  const differs = (s: Stats) => s.uid !== target.uid || s.gid !== target.gid;
  async function visit(handle: FileHandle, stat: Stats, depth: number): Promise<void> {
    if (depth > 96) throw new Error('Profile directory too deep.');
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(fdPath(handle))) {
        const path = `${fdPath(handle)}/${name}`;
        const item = await fs.lstat(path).catch(err => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (!item || item.dev !== stat.dev || (!item.isDirectory() && !item.isFile())) continue;
        if (item.isFile() && !differs(item)) continue;
        if (item.isFile() && (!repair || item.nlink !== 1)) { mismatches++; continue; }
        const child = await fs.open(path, flags | (item.isDirectory() ? constants.O_DIRECTORY : 0));
        try {
          const current = await child.stat();
          if (current.dev !== item.dev || current.ino !== item.ino) throw new Error('Profile changed during sync.');
          await visit(child, current, depth + 1);
        } finally { await child.close(); }
      }
    }
    if (differs(stat)) {
      mismatches++;
      if (repair && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1))) {
        await handle.chown(target.uid, target.gid);
        changed++;
      }
    }
  }
  try {
    const marker = await fs.open(`${fdPath(root)}/.agy-owner`, flags);
    try {
      const stat = await marker.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== Buffer.byteLength(config.codex.owner) || await marker.readFile('utf8') !== config.codex.owner) throw new Error('Invalid profile marker.');
    } finally { await marker.close(); }
    await visit(root, await root.stat(), 0);
    if (repair) await root.chmod(0o700);
    return { mismatches, changed };
  } finally { await root.close(); }
}

async function checkProfileAccess(
  home: string,
  target: ReturnType<typeof savedOwner>,
): Promise<{ accessOk: boolean; accessError?: string }> {
  const dirs = [
    { rel: '.', abs: home },
    { rel: 'tmp', abs: `${home}/tmp` },
    { rel: 'tmp/arg0-linux', abs: `${home}/tmp/arg0-linux` },
  ];
  const files = [
    { rel: 'config.toml', abs: `${home}/config.toml` },
    { rel: 'auth.json', abs: `${home}/auth.json` },
  ];

  if (isDifferentFromServiceIdentity(target.owner)) {
    const [user, group] = target.owner.split(':');
    const checks: Array<{ rel: string; abs: string; mode: 'dir' | 'file' }> = [];
    for (const d of dirs) {
      if (d.rel === '.' || await fs.lstat(d.abs).then(() => true, () => false)) {
        checks.push({ ...d, mode: 'dir' });
      }
    }
    for (const f of files) {
      if (await fs.lstat(f.abs).then(() => true, () => false)) {
        checks.push({ ...f, mode: 'file' });
      }
    }
    const script = 'for item in "$@"; do kind=${item%%:*}; p=${item#*:}; if [ "$kind" = "dir" ]; then ([ -r "$p" ] && [ -w "$p" ] && [ -x "$p" ]) && echo 1 || echo 0; else [ -r "$p" ] && echo 1 || echo 0; fi; done';
    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/setpriv',
        [
          `--reuid=${user}`,
          `--regid=${group}`,
          '--init-groups',
          '--no-new-privs',
          '--',
          '/bin/sh',
          '-c',
          script,
          '--',
          ...checks.map(c => `${c.mode}:${c.abs}`),
        ],
        { timeout: 5000, maxBuffer: 16 * 1024, windowsHide: true },
      );
      const lines = stdout.trim().split(/\r?\n/);
      const failedIdx = lines.findIndex(l => l !== '1');
      if (failedIdx >= 0 && checks[failedIdx]) {
        return { accessOk: false, accessError: `${checks[failedIdx].rel} is not accessible by ${target.owner}` };
      }
      if (lines.length !== checks.length) {
        return { accessOk: false, accessError: `Could not verify access as ${target.owner}` };
      }
    } catch {
      return { accessOk: false, accessError: `Could not verify access as ${target.owner}` };
    }
    return { accessOk: true };
  }

  if (target.uid === 0) {
    for (const d of dirs) {
      const st = await fs.lstat(d.abs).catch(() => null);
      if (!st || st.uid === 0) continue;
      if ((st.mode & 0o005) === 0o005) continue;
      try {
        const { stdout } = await execFileAsync('getfacl', ['--omit-header', '--', d.abs], {
          timeout: 3000,
          maxBuffer: 16 * 1024,
          windowsHide: true,
        });
        if (/^user:root:r.x(?:\s+#effective:r.x)?$/m.test(stdout)) continue;
      } catch { /* fall through */ }
      return {
        accessOk: false,
        accessError: `${d.rel} is not traversable by root inside bwrap sandbox (no active ACL)`,
      };
    }
  }

  return { accessOk: true };
}

export async function profileOwnership(repair = false, expectedOwner?: string) {
  if (process.platform !== 'linux' || !config.codex.bin || !config.codex.owner) return null;
  if (repair && process.geteuid?.() !== 0) throw new Error('Sync requires the Linux root service account.');
  const target = savedOwner();
  if (repair && expectedOwner !== target.owner) throw new Error('Saved CLI account changed. Refresh settings and confirm again.');
  const profiles: { id: string; name: string; before?: number; changed?: number; mismatches?: number; accessOk?: boolean; accessError?: string; error?: string }[] = [];
  const rows = getDb().prepare('SELECT id, name FROM codex_profiles ORDER BY is_default DESC, rowid').all() as { id: string; name: string }[];
  for (const { id, name } of rows) {
    const home = profileHome(id);
    try {
      const before = await inspect(home, target, false);
      const result = repair ? await inspect(home, target, true) : before;
      const after = repair ? await inspect(home, target, false) : before;
      const access = await checkProfileAccess(home, target);
      profiles.push({
        id,
        name,
        before: before.mismatches,
        changed: result.changed,
        mismatches: after.mismatches,
        accessOk: access.accessOk,
        ...(access.accessError ? { accessError: access.accessError } : {}),
      });
    } catch {
      profiles.push({ id, name, error: 'Check the profile directory, owner marker and permissions.' });
    }
  }
  return { owner: target.owner, profiles };
}
