import crypto from 'node:crypto';
import readline from 'node:readline';
import { getDb, closeDb } from './index.js';
import { hashPassword } from '../auth/crypto.js';

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

async function main() {
  let username = getArg('username');
  let password = getArg('password');
  let role = (getArg('role') ?? 'admin') as 'admin' | 'viewer';

  if (!username) {
    username = await ask('Username: ');
  }
  if (!password) {
    password = await ask('Password (min 8 chars): ');
  }

  if (!username || username.length < 2) {
    console.error('Error: Username must be at least 2 characters.');
    process.exit(1);
  }
  if (!password || password.length < 8) {
    console.error('Error: Password must be at least 8 characters.');
    process.exit(1);
  }
  if (role !== 'admin' && role !== 'viewer') {
    console.error('Error: Role must be "admin" or "viewer".');
    process.exit(1);
  }

  const db = getDb();
  const now = Date.now();
  const passwordHash = hashPassword(password);

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as
    | { id: string }
    | undefined;

  if (existing) {
    db.prepare(
      'UPDATE users SET password_hash = ?, role = ?, is_active = 1, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?',
    ).run(passwordHash, role, now, existing.id);
    console.log(`Updated existing user "${username}" (role=${role}) in encrypted SQLite DB.`);
  } else {
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO users (id, username, password_hash, role, is_active, failed_attempts, locked_until, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, NULL, ?, ?)',
    ).run(id, username, passwordHash, role, now, now);
    console.log(`Created user "${username}" (role=${role}) in encrypted SQLite DB.`);
  }

  closeDb();
}

main().catch((err) => {
  console.error('Failed to create user:', err);
  process.exit(1);
});
