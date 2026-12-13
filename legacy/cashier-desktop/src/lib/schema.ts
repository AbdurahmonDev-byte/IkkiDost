import { batch, newId, nowIso, run } from './db';

/**
 * Database schema. Money columns are INTEGER UZS. Dates are ISO-8601 UTC text
 * (they sort and compare correctly as strings). Quantities are decimal text.
 * Each entry is applied once, tracked with PRAGMA user_version.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE category (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, sortOrder INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL
  );
  CREATE TABLE product (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, categoryId TEXT NOT NULL REFERENCES category(id),
    unit TEXT NOT NULL, price INTEGER NOT NULL, costPrice INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ACTIVE', image TEXT, thumb TEXT,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE TABLE room (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, zone TEXT NOT NULL DEFAULT 'Xonalar',
    isActive INTEGER NOT NULL DEFAULT 1, createdAt TEXT NOT NULL, UNIQUE (zone, name)
  );
  CREATE TABLE room_session (
    id TEXT PRIMARY KEY, roomId TEXT NOT NULL REFERENCES room(id), status TEXT NOT NULL,
    openedAt TEXT NOT NULL, closedAt TEXT, totalAmount INTEGER NOT NULL DEFAULT 0,
    paidAmount INTEGER NOT NULL DEFAULT 0, closeOverrideReason TEXT
  );
  CREATE INDEX room_session_room ON room_session(roomId, status);
  CREATE TABLE orders (
    id TEXT PRIMARY KEY, orderNumber INTEGER NOT NULL UNIQUE, type TEXT NOT NULL, status TEXT NOT NULL,
    roomId TEXT, roomSessionId TEXT REFERENCES room_session(id), numberOfPeople INTEGER NOT NULL DEFAULT 0,
    note TEXT, customerName TEXT, itemsTotal INTEGER NOT NULL DEFAULT 0,
    serviceFeeAmount INTEGER NOT NULL DEFAULT 0, serviceFeePerPerson INTEGER NOT NULL DEFAULT 0,
    serviceFeeMethod TEXT NOT NULL DEFAULT 'PER_PERSON', totalAmount INTEGER NOT NULL DEFAULT 0,
    paidAmount INTEGER NOT NULL DEFAULT 0, cancelReason TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE INDEX orders_session ON orders(roomSessionId);
  CREATE INDEX orders_created ON orders(createdAt);
  CREATE TABLE order_item (
    id TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES orders(id), productId TEXT,
    productName TEXT NOT NULL, productUnit TEXT NOT NULL, unitPrice INTEGER NOT NULL,
    unitCost INTEGER NOT NULL DEFAULT 0, quantity TEXT NOT NULL, lineTotal INTEGER NOT NULL,
    costTotal INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', note TEXT,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE INDEX order_item_order ON order_item(orderId);
  CREATE INDEX order_item_created ON order_item(createdAt);
  CREATE TABLE payment_method (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, isActive INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE payment (
    id TEXT PRIMARY KEY, orderId TEXT, roomSessionId TEXT, amount INTEGER NOT NULL,
    methodId TEXT NOT NULL REFERENCES payment_method(id), note TEXT, idempotencyKey TEXT UNIQUE,
    reversedAt TEXT, reversalReason TEXT, createdAt TEXT NOT NULL
  );
  CREATE INDEX payment_created ON payment(createdAt);
  CREATE INDEX payment_session ON payment(roomSessionId);
  CREATE INDEX payment_order ON payment(orderId);
  CREATE TABLE expense (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, amount INTEGER NOT NULL, category TEXT, note TEXT,
    spentAt TEXT NOT NULL, createdAt TEXT NOT NULL
  );
  CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
];

async function seed(): Promise<void> {
  await run(async (tx) => {
    const t = nowIso();
    for (const name of ['Xona 1', 'Xona 2', 'Xona 3']) {
      await tx.exec('INSERT INTO room (id, name, zone, createdAt) VALUES (?, ?, ?, ?)', newId(), name, 'Xonalar', t);
    }
    const cats: Array<[string, number, Array<[string, string, number]>]> = [
      ['Asosiy taomlar', 1, [['Оқ балиқ', 'KG', 45_000], ['Сазан', 'KG', 70_000], ['Табака', 'PIECE', 70_000]]],
      ['Salat va qo‘shimchalar', 2, [['Шўр карам', 'KG', 5_000], ['Ёғли карам', 'KG', 5_000], ['Сузма', 'KG', 5_000]]],
      ['Non', 3, [['Нон', 'PIECE', 4_000], ['Нон яримта', 'PIECE', 2_000]]],
      ['Ichimliklar', 4, [['Чой', 'PIECE', 3_000], ['Pepsi 1L', 'LITER', 12_000], ['Fanta 1L', 'LITER', 12_000], ['Cola 1L', 'LITER', 12_000], ['Flesh', 'LITER', 12_000], ['Ҳамза сув', 'PIECE', 4_000]]],
    ];
    for (const [name, sortOrder, products] of cats) {
      const cid = newId();
      await tx.exec('INSERT INTO category (id, name, sortOrder, createdAt) VALUES (?, ?, ?, ?)', cid, name, sortOrder, t);
      for (const [pname, unit, price] of products) {
        await tx.exec(
          'INSERT INTO product (id, name, categoryId, unit, price, costPrice, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
          newId(), pname, cid, unit, price, 'ACTIVE', t, t,
        );
      }
    }
    await tx.exec("INSERT INTO payment_method (id, name, kind) VALUES (?, 'Naqd', 'CASH')", newId());
    await tx.exec("INSERT INTO payment_method (id, name, kind) VALUES (?, 'Karta', 'CARD')", newId());
    await tx.exec(
      "INSERT INTO setting (key, value) VALUES ('serviceFee', ?)",
      JSON.stringify({ enabled: true, amountPerPerson: 4_000, applyToDineIn: true, applyToDelivery: true, method: 'PER_PERSON', updatedAt: t }),
    );
  }, true);
}

let ready: Promise<void> | null = null;

/** Creates/updates the schema and fills the first menu on a new database. */
export function initDatabase(): Promise<void> {
  return (ready ??= (async () => {
    const version = Number((await run((tx) => tx.get<{ user_version: number }>('PRAGMA user_version')))?.user_version ?? 0);
    for (let v = version; v < MIGRATIONS.length; v++) {
      await batch(`BEGIN; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
    }
    if (version === 0) await seed();
  })());
}
