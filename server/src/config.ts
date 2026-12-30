import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, '../..');

dotenv.config({ path: path.resolve(WORKSPACE_ROOT, '.env') });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3847),
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  DB_PATH: z.string().default('./data/agy-control.db'),
  DB_ENCRYPTION_KEY: z.string().optional().default(''),
  APP_MASTER_KEY: z.string().optional().default(''),
  ALLOWED_ROOTS: z.string().optional().default(''),
  AGY_BIN: z.string().default('agy'),
  AGY_RUN_AS: z.string().trim().regex(/^(?:[a-z_][a-z0-9._-]{0,31}:[a-z_][a-z0-9._-]{0,31})?$/i, 'Use user:group or leave empty').default(''),
  CLOUDFLARED_BIN: z.string().trim().default('cloudflared'),
  CODEX_BIN: z.string().trim().default(''),
  CODEX_RUN_AS: z.string().trim().regex(/^(?:[a-z_][a-z0-9._-]{0,31}:[a-z_][a-z0-9._-]{0,31})?$/i, 'Use user:group or leave empty').default(''),
  CODEX_OWNER: z.string().trim().default(''),
  OPENCODE_BIN: z.string().trim().default('opencode'),
  GITHUB_APP_CLIENT_ID: z.string().trim().default(''),
  GITHUB_APP_CLIENT_SECRET: z.string().trim().default(''),
  GITHUB_APP_CALLBACK_URL: z.string().trim().default(''),
  GITHUB_APP_SLUG: z.string().trim().default(''),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const raw = parsed.data;
const isProd = raw.NODE_ENV === 'production';

function resolveHexKey(value: string, name: string): string {
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (isProd) {
    console.error(`FATAL: ${name} must be a 64-character hex string in production.`);
    process.exit(1);
  }
  // Ephemeral deterministic-per-run or random key in development if unset
  const fallback = crypto
    .createHash('sha256')
    .update(`dev-fallback-${name}-${process.cwd()}`)
    .digest('hex');
  if (!trimmed) {
    console.warn(`[WARN] ${name} is not set in .env; using development fallback key. Do NOT use in production.`);
  } else {
    console.warn(`[WARN] ${name} is not a 64-char hex string; using development fallback key.`);
  }
  return fallback;
}

const allowedRoots = new Map<string, string>();
for (const entry of raw.ALLOWED_ROOTS.split(',').map((value) => value.trim()).filter(Boolean)) {
  if (!path.isAbsolute(entry) || entry.includes('\0') || (process.platform === 'win32' && path.parse(entry).root.length === 1)) {
    console.error('FATAL: ALLOWED_ROOTS must contain fully qualified absolute directory paths.');
    process.exit(1);
  }
  const resolved = path.resolve(entry);
  if (resolved === path.parse(resolved).root) {
    console.error('FATAL: ALLOWED_ROOTS must list dedicated directories, not a filesystem root.');
    process.exit(1);
  }
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  if (!allowedRoots.has(key)) allowedRoots.set(key, resolved);
}

const dbPath = path.isAbsolute(raw.DB_PATH) ? raw.DB_PATH : path.resolve(WORKSPACE_ROOT, raw.DB_PATH);
const restScriptsDir = path.join(path.dirname(dbPath), 'rest-scripts');
const codexHome = path.join(path.dirname(dbPath), 'codex-profile');
const codexProfileOwner = path.join(codexHome, '.agy-owner');
if ((raw.CODEX_BIN && (!path.isAbsolute(raw.CODEX_BIN) || !raw.CODEX_OWNER)) || (!raw.CODEX_OWNER && fs.existsSync(codexHome))) {
  console.error('FATAL: Codex requires an absolute CODEX_BIN and a trusted CODEX_OWNER. Remove the old profile securely before opening the instance to other users.');
  process.exit(1);
}

const profileDirs = fs.existsSync(path.dirname(dbPath))
  ? fs.readdirSync(path.dirname(dbPath)).filter(name => /^codex-profile(?:-[a-f0-9-]{36})?$/.test(name)) : [];
for (const name of profileDirs) {
  const home = path.join(path.dirname(dbPath), name);
  const marker = path.join(home, '.agy-owner');
  try {
    if (!raw.CODEX_OWNER || !fs.lstatSync(home).isDirectory() || !fs.lstatSync(marker).isFile() || fs.readFileSync(marker, 'utf8') !== raw.CODEX_OWNER) throw new Error('Profile owner mismatch');
  } catch {
    console.error('FATAL: Codex profile owner does not match CODEX_OWNER. Disconnect and remove the old profile before changing the owner.');
    process.exit(1);
  }
}

export const config = {
  nodeEnv: raw.NODE_ENV,
  isProd,
  host: raw.HOST,
  port: raw.PORT,
  trustProxy: raw.TRUST_PROXY,
  cookieSecure: raw.COOKIE_SECURE,
  dbPath,
  workspaceRoot: WORKSPACE_ROOT,
  restScriptsDir,
  dbEncryptionKey: resolveHexKey(raw.DB_ENCRYPTION_KEY, 'DB_ENCRYPTION_KEY'),
  appMasterKey: resolveHexKey(raw.APP_MASTER_KEY, 'APP_MASTER_KEY'),
  allowedRoots: [...allowedRoots.values()],
  agyBin: raw.AGY_BIN,
  agyRunAs: raw.AGY_RUN_AS,
  cloudflaredBin: raw.CLOUDFLARED_BIN,
  codex: { runAs: raw.CODEX_RUN_AS, bin: raw.CODEX_BIN, owner: raw.CODEX_OWNER, home: codexHome, ownerFile: codexProfileOwner },
  opencodeBin: raw.OPENCODE_BIN,
  github: {
    clientId: raw.GITHUB_APP_CLIENT_ID,
    clientSecret: raw.GITHUB_APP_CLIENT_SECRET,
    callbackUrl: raw.GITHUB_APP_CALLBACK_URL,
    slug: raw.GITHUB_APP_SLUG,
  },
  sessionTtlMs: raw.SESSION_TTL_HOURS * 60 * 60 * 1000,
};
