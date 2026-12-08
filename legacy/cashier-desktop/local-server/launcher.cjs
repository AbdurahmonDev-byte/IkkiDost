/**
 * Offline till server: starts an embedded PostgreSQL and the Ikki Do‘st API on
 * this computer, so the desktop cashier works without internet or a VPS.
 *
 * Started by the desktop app (Rust) with:
 *   node launcher.cjs
 * Environment:
 *   IKKI_DATA_DIR  where the database, uploads and secrets live (required)
 *   IKKI_API_PORT  API port on 127.0.0.1 (default 37123)
 *   IKKI_PG_PORT   PostgreSQL port on 127.0.0.1 (default 37124)
 *
 * Lifecycle: when the parent app exits, our stdin closes; we then stop the API
 * and PostgreSQL cleanly. If a previous PostgreSQL is still running on the port
 * (e.g. after a crash) it is reused.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

const HERE = __dirname;
const DATA = process.env.IKKI_DATA_DIR;
if (!DATA) {
  console.error('[local] IKKI_DATA_DIR is required');
  process.exit(2);
}
const API_PORT = Number(process.env.IKKI_API_PORT || 37123);
const PG_PORT = Number(process.env.IKKI_PG_PORT || 37124);
const PG_DIR = path.join(DATA, 'pgdata');
const DB = 'ikki_dost';
const PG_USER = 'postgres';

fs.mkdirSync(DATA, { recursive: true });
const log = (...a) => console.log('[local]', ...a);

/** Secrets are created once per computer and kept next to the data. */
function secrets() {
  const file = path.join(DATA, 'secrets.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    const s = {
      pgPassword: crypto.randomBytes(18).toString('hex'),
      jwtAccess: crypto.randomBytes(32).toString('hex'),
      jwtRefresh: crypto.randomBytes(32).toString('hex'),
    };
    fs.writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
    return s;
  }
}

function portOpen(port) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => resolve(false));
  });
}

async function startPostgres(sec) {
  if (await portOpen(PG_PORT)) {
    log('PostgreSQL is already running — reusing it');
    return null;
  }
  const EmbeddedPostgres = require('embedded-postgres').default;
  const pg = new EmbeddedPostgres({
    databaseDir: PG_DIR,
    user: PG_USER,
    password: sec.pgPassword,
    port: PG_PORT,
    persistent: true,
    onLog: () => {},
    onError: (m) => console.error('[pg]', String(m).trim()),
  });
  if (!fs.existsSync(path.join(PG_DIR, 'PG_VERSION'))) {
    log('First run: creating the database…');
    process.env.LC_ALL = 'C.UTF-8';
    process.env.LANG = 'C.UTF-8';
    await pg.initialise();
  }
  // A stale lock file from a crash would block the start.
  const pid = path.join(PG_DIR, 'postmaster.pid');
  if (fs.existsSync(pid)) {
    try {
      fs.unlinkSync(pid);
    } catch {
      /* in use by a live server — start will report it */
    }
  }
  await pg.start();
  log(`PostgreSQL on 127.0.0.1:${PG_PORT}`);
  return pg;
}

async function pgClient(sec, database) {
  const { Client } = require('pg');
  const c = new Client({ host: '127.0.0.1', port: PG_PORT, user: PG_USER, password: sec.pgPassword, database });
  await c.connect();
  return c;
}

async function ensureDatabase(sec) {
  const c = await pgClient(sec, 'postgres');
  try {
    const r = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB]);
    if (r.rowCount === 0) {
      await c.query(`CREATE DATABASE "${DB}"`);
      log('Database created');
    }
  } finally {
    await c.end();
  }
}

/** Applies prisma/migrations/*\/migration.sql once each, in order. */
async function migrate(sec) {
  const dir = path.join(HERE, 'prisma', 'migrations');
  const names = fs
    .readdirSync(dir)
    .filter((n) => fs.existsSync(path.join(dir, n, 'migration.sql')))
    .sort();
  const c = await pgClient(sec, DB);
  try {
    await c.query('CREATE TABLE IF NOT EXISTS "_local_migrations" (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM "_local_migrations"')).rows.map((r) => r.name));
    for (const name of names) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(path.join(dir, name, 'migration.sql'), 'utf8');
      await c.query('BEGIN');
      try {
        await c.query(sql);
        await c.query('INSERT INTO "_local_migrations"(name) VALUES ($1)', [name]);
        await c.query('COMMIT');
        log('migration applied:', name);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Migration ${name} failed: ${e.message}`);
      }
    }
    // Seed once, on an empty database.
    const users = await c.query('SELECT count(*)::int AS n FROM "User"');
    return users.rows[0].n === 0;
  } finally {
    await c.end();
  }
}

async function main() {
  const sec = secrets();
  const pg = await startPostgres(sec);
  await ensureDatabase(sec);
  const needsSeed = await migrate(sec);

  Object.assign(process.env, {
    NODE_ENV: 'production',
    DATABASE_URL: `postgresql://${PG_USER}:${sec.pgPassword}@127.0.0.1:${PG_PORT}/${DB}?schema=public`,
    JWT_ACCESS_SECRET: sec.jwtAccess,
    JWT_REFRESH_SECRET: sec.jwtRefresh,
    JWT_ACCESS_TTL: '12h',
    JWT_REFRESH_TTL: '365d',
    PORT: String(API_PORT),
    HOST: '127.0.0.1',
    API_PREFIX: 'api',
    CASHIER_KIOSK: 'on',
    CORS_ORIGINS: 'http://tauri.localhost,https://tauri.localhost,tauri://localhost,http://localhost:5173',
    UPLOAD_DIR: path.join(DATA, 'uploads'),
    MINI_APP_DIR: path.join(HERE, 'no-mini-app'),
  });
  fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });

  if (needsSeed) {
    log('Seeding the first menu, rooms and payment methods…');
    process.env.SEED_OWNER_PASSWORD = crypto.randomBytes(9).toString('base64url');
    process.env.SEED_PASSWORD = crypto.randomBytes(9).toString('base64url');
    await require(path.join(HERE, 'seed.cjs')).done;
  }

  // The API reads files relative to its own folder.
  process.chdir(HERE);
  require(path.join(HERE, 'dist', 'main.js'));
  log(`API on http://127.0.0.1:${API_PORT}/api`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log('Stopping…');
    try {
      if (pg) await pg.stop();
    } catch (e) {
      console.error('[local] stop failed:', e.message);
    }
    process.exit(0);
  };
  // Parent app gone → stdin closes.
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  process.stdin.resume();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error('[local] FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
