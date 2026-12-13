/**
 * Local SQLite access. In the desktop app the database is a file in the app
 * data folder, reached through Rust commands. In a plain browser (development
 * and automated checks) an in-memory sql.js database is used instead.
 *
 * Every API operation runs through `run()`, which serializes operations so a
 * transaction is never interleaved with another one.
 */
export type Row = Record<string, unknown>;
export type Param = string | number | boolean | null;

interface Driver {
  select(sql: string, params: Param[]): Promise<Row[]>;
  execute(sql: string, params: Param[]): Promise<number>;
  batch(sql: string): Promise<void>;
}

type TauriInternals = { invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
const tauri = (): TauriInternals | null =>
  (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__ ?? null;

function tauriDriver(t: TauriInternals): Driver {
  return {
    select: (sql, params) => t.invoke<Row[]>('db_select', { sql, params }),
    execute: (sql, params) => t.invoke<number>('db_execute', { sql, params }),
    batch: (sql) => t.invoke<void>('db_batch', { sql }),
  };
}

async function browserDriver(): Promise<Driver> {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import('sql.js'),
    import('sql.js/dist/sql-wasm.wasm?url'),
  ]);
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new SQL.Database();
  const norm = (params: Param[]) => params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
  return {
    async select(sql, params) {
      const stmt = db.prepare(sql);
      stmt.bind(norm(params));
      const rows: Row[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as Row);
      stmt.free();
      return rows;
    },
    async execute(sql, params) {
      db.run(sql, norm(params));
      return db.getRowsModified();
    },
    async batch(sql) {
      db.exec(sql);
    },
  };
}

let driverPromise: Promise<Driver> | null = null;
const driver = () => (driverPromise ??= (async () => { const t = tauri(); return t ? tauriDriver(t) : browserDriver(); })());

/** Thin query helpers bound to the current operation. */
export interface Tx {
  all<T = Row>(sql: string, ...params: Param[]): Promise<T[]>;
  get<T = Row>(sql: string, ...params: Param[]): Promise<T | undefined>;
  exec(sql: string, ...params: Param[]): Promise<number>;
}

function helpers(d: Driver): Tx {
  return {
    all: async <T,>(sql: string, ...params: Param[]) => (await d.select(sql, params)) as T[],
    get: async <T,>(sql: string, ...params: Param[]) => ((await d.select(sql, params))[0] as T | undefined),
    exec: (sql: string, ...params: Param[]) => d.execute(sql, params),
  };
}

let queue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

/** Called after every write so screens can refresh. */
export function onDbChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Runs one API operation exclusively. With `write`, it is wrapped in a
 * transaction (rolled back on any error) and listeners are notified.
 */
export function run<T>(fn: (tx: Tx) => Promise<T>, write = false): Promise<T> {
  const next = queue.then(async () => {
    const d = await driver();
    const tx = helpers(d);
    if (!write) return fn(tx);
    await d.execute('BEGIN IMMEDIATE', []);
    try {
      const result = await fn(tx);
      await d.execute('COMMIT', []);
      return result;
    } catch (e) {
      await d.execute('ROLLBACK', []).catch(() => undefined);
      throw e;
    }
  });
  queue = next.catch(() => undefined);
  if (write) void next.then(() => listeners.forEach((l) => l()), () => undefined);
  return next;
}

export async function batch(sql: string): Promise<void> {
  const d = await driver();
  await d.batch(sql);
}

/** Random id without needing a secure context (crypto.randomUUID may be missing). */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const nowIso = () => new Date().toISOString();
