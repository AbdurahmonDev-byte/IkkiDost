/**
 * The till's "backend", running inside the app on a local SQLite file.
 * Same rules as the old NestJS API (apps/api): integer UZS, snapshots on order
 * items, service fee snapshotted per order, totals recomputed from source rows,
 * a room cannot be closed with a balance unless a reason is given.
 * Method names and DTOs match @ikki-dost/api-client so screens are unchanged.
 */
import { computeServiceFee } from '@ikki-dost/utils';
import {
  addOrderItemsSchema,
  closeSessionSchema,
  createCategorySchema,
  createExpenseSchema,
  createOrderSchema,
  createPaymentSchema,
  createProductSchema,
  createRoomSchema,
  updateOrderItemSchema,
  updateOrderMetaSchema,
  updateProductSchema,
  updateRoomSchema,
  type AddOrderItemsInput,
  type CloseSessionInput,
  type CreateCategoryInput,
  type CreateExpenseInput,
  type CreateOrderInput,
  type CreatePaymentInput,
  type CreateProductInput,
  type CreateRoomInput,
  type UpdateCategoryInput,
  type UpdateOrderItemInput,
  type UpdateProductInput,
  type UpdateRoomInput,
} from '@ikki-dost/validation';
import type {
  CategoryDto,
  DashboardSummaryDto,
  DeliveryDto,
  ExpenseDto,
  MeasurementUnit,
  OrderDto,
  OrderItemDto,
  OrderStatus,
  OrderType,
  PaymentDto,
  PaymentKind,
  PaymentMethodDto,
  ProductDto,
  RoomDto,
  RoomSessionSummaryDto,
  ServiceFeeConfigDto,
} from '@ikki-dost/shared-types';
import { newId, nowIso, run, type Tx } from './db';
import { initDatabase } from './schema';

/** Single local operator: everything is done by the till. */
const ACTOR_ID = 'kassa';
const ACTOR_NAME = 'Kassa';
const ACTIVE_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'PARTIALLY_READY', 'READY', 'SERVED'];

class LocalError extends Error {}
const fail = (msg: string): never => {
  throw new LocalError(msg);
};

function parse<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } } }, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) fail(r.error.issues.map((i) => i.message).join(', '));
  return (r as { data: T }).data;
}

// ===== Row types =====
interface OrderRow {
  id: string; orderNumber: number; type: OrderType; status: OrderStatus; roomId: string | null;
  roomSessionId: string | null; numberOfPeople: number; note: string | null; customerName: string | null;
  itemsTotal: number; serviceFeeAmount: number; serviceFeePerPerson: number; serviceFeeMethod: 'PER_PERSON';
  totalAmount: number; paidAmount: number; cancelReason: string | null; createdAt: string; updatedAt: string;
  roomName?: string | null;
}
interface ItemRow {
  id: string; orderId: string; productId: string | null; productName: string; productUnit: MeasurementUnit;
  unitPrice: number; unitCost: number; quantity: string; lineTotal: number; costTotal: number;
  status: OrderItemDto['status']; note: string | null; createdAt: string; updatedAt: string; thumb?: string | null;
}
interface SessionRow {
  id: string; roomId: string; status: 'OPEN' | 'CLOSED'; openedAt: string; closedAt: string | null;
  totalAmount: number; paidAmount: number;
}
interface ProductRow {
  id: string; name: string; categoryId: string; categoryName?: string; unit: MeasurementUnit; price: number;
  costPrice: number; status: ProductDto['status']; image: string | null; thumb: string | null; createdAt: string; updatedAt: string;
}
interface PaymentRow {
  id: string; orderId: string | null; roomSessionId: string | null; amount: number; methodId: string; note: string | null;
  reversedAt: string | null; reversalReason: string | null; createdAt: string; methodName: string; methodKind: PaymentKind;
}

// ===== Mappers =====
const mapItem = (i: ItemRow): OrderItemDto => ({
  id: i.id, orderId: i.orderId, productId: i.productId, productName: i.productName, productUnit: i.productUnit,
  unitPrice: i.unitPrice, quantity: i.quantity, lineTotal: i.lineTotal, status: i.status, note: i.note,
  imageUrl: i.thumb ?? null, createdAt: i.createdAt, updatedAt: i.updatedAt,
});

function mapOrder(o: OrderRow, items: ItemRow[]): OrderDto {
  const itemDtos = items.map(mapItem);
  const delivery: DeliveryDto | null =
    o.type === 'DELIVERY'
      ? {
          id: o.id, orderId: o.id, customerName: o.customerName || 'Saboy', customerPhone: '—', address: '—',
          status: o.status === 'COMPLETED' ? 'DELIVERED' : o.status === 'CANCELLED' ? 'CANCELLED' : 'CONFIRMED',
          assignedToId: null, assignedToName: null, orderNumber: o.orderNumber, orderStatus: o.status,
          itemsTotal: o.itemsTotal, totalAmount: o.totalAmount, paidAmount: o.paidAmount,
          outstandingAmount: Math.max(0, o.totalAmount - o.paidAmount), note: o.note, items: itemDtos,
          cashCollectedAmount: null, cashCollectedAt: null, cashHandedOverAt: null, createdAt: o.createdAt, updatedAt: o.updatedAt,
        }
      : null;
  return {
    id: o.id, orderNumber: o.orderNumber, type: o.type, status: o.status, roomId: o.roomId, roomName: o.roomName ?? null,
    roomSessionId: o.roomSessionId, numberOfPeople: o.numberOfPeople, note: o.note, items: itemDtos, delivery,
    itemsTotal: o.itemsTotal, serviceFeeAmount: o.serviceFeeAmount, serviceFeePerPerson: o.serviceFeePerPerson,
    serviceFeeMethod: o.serviceFeeMethod, totalAmount: o.totalAmount, paidAmount: o.paidAmount,
    outstandingAmount: o.totalAmount - o.paidAmount, createdById: ACTOR_ID, createdByName: ACTOR_NAME, customerId: null,
    createdAt: o.createdAt, updatedAt: o.updatedAt,
  };
}

const mapProduct = (p: ProductRow): ProductDto => ({
  id: p.id, name: p.name, categoryId: p.categoryId, categoryName: p.categoryName, unit: p.unit, price: p.price,
  costPrice: p.costPrice, status: p.status, imageUrl: p.image, thumbnailUrl: p.thumb ?? p.image, createdAt: p.createdAt, updatedAt: p.updatedAt,
});

const mapPayment = (p: PaymentRow): PaymentDto => ({
  id: p.id, orderId: p.orderId, roomSessionId: p.roomSessionId, amount: p.amount, methodId: p.methodId,
  methodName: p.methodName, methodKind: p.methodKind, note: p.note, receivedById: ACTOR_ID, receivedByName: ACTOR_NAME,
  reversedAt: p.reversedAt, reversalReason: p.reversalReason, createdAt: p.createdAt,
});

const sessionSummary = (s: SessionRow, orderCount: number): RoomSessionSummaryDto => ({
  id: s.id, status: s.status, openedAt: s.openedAt, orderCount, totalAmount: s.totalAmount, paidAmount: s.paidAmount,
  outstandingAmount: s.totalAmount - s.paidAmount, openedByName: ACTOR_NAME,
});

// ===== Loaders =====
const ORDER_SELECT = `SELECT o.*, r.name AS roomName FROM orders o
  LEFT JOIN room_session s ON s.id = o.roomSessionId LEFT JOIN room r ON r.id = s.roomId`;
const ITEM_SELECT = `SELECT i.*, p.thumb AS thumb FROM order_item i LEFT JOIN product p ON p.id = i.productId`;
const PAYMENT_SELECT = `SELECT p.*, m.name AS methodName, m.kind AS methodKind FROM payment p JOIN payment_method m ON m.id = p.methodId`;

async function loadOrders(tx: Tx, where: string, ...params: Array<string | number>): Promise<OrderDto[]> {
  const orders = await tx.all<OrderRow>(`${ORDER_SELECT} ${where}`, ...params);
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const items = await tx.all<ItemRow>(
    `${ITEM_SELECT} WHERE i.orderId IN (${ids.map(() => '?').join(',')}) ORDER BY i.createdAt, i.rowid`,
    ...ids,
  );
  const byOrder = new Map<string, ItemRow[]>();
  for (const i of items) byOrder.set(i.orderId, [...(byOrder.get(i.orderId) ?? []), i]);
  return orders.map((o) => mapOrder(o, byOrder.get(o.id) ?? []));
}

async function loadOrder(tx: Tx, id: string): Promise<OrderDto> {
  const [o] = await loadOrders(tx, 'WHERE o.id = ?', id);
  return o ?? fail('Buyurtma topilmadi');
}

async function getOrderRow(tx: Tx, id: string): Promise<OrderRow> {
  return (await tx.get<OrderRow>('SELECT * FROM orders WHERE id = ?', id)) ?? fail('Buyurtma topilmadi');
}

async function feeConfig(tx: Tx): Promise<ServiceFeeConfigDto> {
  const row = await tx.get<{ value: string }>("SELECT value FROM setting WHERE key = 'serviceFee'");
  return row
    ? (JSON.parse(row.value) as ServiceFeeConfigDto)
    : { enabled: true, amountPerPerson: 4000, applyToDineIn: true, applyToDelivery: true, method: 'PER_PERSON', updatedAt: nowIso() };
}

// ===== Totals (recomputed from items + payments) =====
async function recomputeOrderTotals(tx: Tx, orderId: string) {
  const o = await getOrderRow(tx, orderId);
  const items = await tx.get<{ s: number | null }>("SELECT SUM(lineTotal) AS s FROM order_item WHERE orderId = ? AND status <> 'CANCELLED'", orderId);
  const paid = await tx.get<{ s: number | null }>('SELECT SUM(amount) AS s FROM payment WHERE orderId = ? AND reversedAt IS NULL', orderId);
  const itemsTotal = items?.s ?? 0;
  await tx.exec(
    'UPDATE orders SET itemsTotal = ?, totalAmount = ?, paidAmount = ?, updatedAt = ? WHERE id = ?',
    itemsTotal, itemsTotal + o.serviceFeeAmount, paid?.s ?? 0, nowIso(), orderId,
  );
}

async function recomputeSessionTotals(tx: Tx, sessionId: string) {
  const total = await tx.get<{ s: number | null }>("SELECT SUM(totalAmount) AS s FROM orders WHERE roomSessionId = ? AND status <> 'CANCELLED'", sessionId);
  const paid = await tx.get<{ s: number | null }>(
    'SELECT SUM(amount) AS s FROM payment WHERE reversedAt IS NULL AND (roomSessionId = ? OR orderId IN (SELECT id FROM orders WHERE roomSessionId = ?))',
    sessionId, sessionId,
  );
  await tx.exec('UPDATE room_session SET totalAmount = ?, paidAmount = ? WHERE id = ?', total?.s ?? 0, paid?.s ?? 0, sessionId);
}

async function getOrCreateOpenSession(tx: Tx, roomId: string): Promise<SessionRow> {
  const room = (await tx.get<{ isActive: number }>('SELECT isActive FROM room WHERE id = ?', roomId)) ?? fail('Xona topilmadi');
  if (!room.isActive) fail('Xona faol emas');
  const open = await tx.get<SessionRow>("SELECT * FROM room_session WHERE roomId = ? AND status = 'OPEN'", roomId);
  if (open) return open;
  const s: SessionRow = { id: newId(), roomId, status: 'OPEN', openedAt: nowIso(), closedAt: null, totalAmount: 0, paidAmount: 0 };
  await tx.exec('INSERT INTO room_session (id, roomId, status, openedAt) VALUES (?, ?, ?, ?)', s.id, roomId, 'OPEN', s.openedAt);
  return s;
}

async function activeProducts(tx: Tx, ids: string[]): Promise<Map<string, ProductRow>> {
  const unique = [...new Set(ids)];
  const rows = await tx.all<ProductRow>(
    `SELECT * FROM product WHERE status = 'ACTIVE' AND id IN (${unique.map(() => '?').join(',')})`,
    ...unique,
  );
  const map = new Map(rows.map((p) => [p.id, p]));
  if (unique.some((id) => !map.has(id))) fail('Ba’zi mahsulotlar mavjud emas yoki faol emas');
  return map;
}

async function insertItems(tx: Tx, orderId: string, items: AddOrderItemsInput['items']) {
  const products = await activeProducts(tx, items.map((i) => i.productId));
  const t = nowIso();
  for (const i of items) {
    const p = products.get(i.productId)!;
    const qty = Number(i.quantity);
    await tx.exec(
      `INSERT INTO order_item (id, orderId, productId, productName, productUnit, unitPrice, unitCost, quantity, lineTotal, costTotal, status, note, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
      newId(), orderId, p.id, p.name, p.unit, p.price, p.costPrice, i.quantity,
      Math.round(p.price * qty), Math.round(p.costPrice * qty), i.note ?? null, t, t,
    );
  }
}

async function completeIfPaid(tx: Tx, orderId: string) {
  const o = await getOrderRow(tx, orderId);
  if (o.status === 'COMPLETED' || o.status === 'CANCELLED') return;
  if (o.paidAmount >= o.totalAmount) await tx.exec("UPDATE orders SET status = 'COMPLETED', updatedAt = ? WHERE id = ?", nowIso(), orderId);
}

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Shrinks a photo to a JPEG data URL (products keep a full and a small version). */
async function toDataUrl(file: Blob, max: number): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

const W = true; // write operation

export const localApi = {
  ready: initDatabase,

  // ===== Rooms =====
  rooms(): Promise<RoomDto[]> {
    return run(async (tx) => {
      const rooms = await tx.all<{ id: string; name: string; zone: string; isActive: number; createdAt: string }>('SELECT * FROM room ORDER BY name');
      const sessions = await tx.all<SessionRow & { n: number }>(
        "SELECT s.*, (SELECT COUNT(*) FROM orders o WHERE o.roomSessionId = s.id) AS n FROM room_session s WHERE s.status = 'OPEN'",
      );
      const byRoom = new Map(sessions.map((s) => [s.roomId, s]));
      return rooms.map((r) => {
        const s = byRoom.get(r.id);
        return { id: r.id, name: r.name, zone: r.zone, isActive: !!r.isActive, activeSession: s ? sessionSummary(s, s.n) : null, createdAt: r.createdAt };
      });
    });
  },

  async createRoom(input: CreateRoomInput): Promise<RoomDto> {
    const data = parse(createRoomSchema, input);
    const zone = data.zone ?? 'Xonalar';
    const id = await run(async (tx) => {
      const existing = await tx.get<{ id: string; isActive: number }>('SELECT id, isActive FROM room WHERE zone = ? AND name = ?', zone, data.name);
      if (existing && !existing.isActive) {
        await tx.exec('UPDATE room SET isActive = 1 WHERE id = ?', existing.id);
        return existing.id;
      }
      if (existing) fail(`«${zone}» filialida bu nomli xona allaqachon bor`);
      const rid = newId();
      await tx.exec('INSERT INTO room (id, name, zone, createdAt) VALUES (?, ?, ?, ?)', rid, data.name, zone, nowIso());
      return rid;
    }, W);
    return (await localApi.rooms()).find((r) => r.id === id)!;
  },

  async updateRoom(id: string, input: UpdateRoomInput): Promise<RoomDto> {
    const data = parse(updateRoomSchema, input);
    await run(async (tx) => {
      const room = (await tx.get<{ name: string; zone: string; isActive: number }>('SELECT name, zone, isActive FROM room WHERE id = ?', id)) ?? fail('Xona topilmadi');
      const name = data.name ?? room.name;
      const zone = data.zone ?? room.zone;
      if (name !== room.name || zone !== room.zone) {
        const taken = await tx.get<{ id: string }>('SELECT id FROM room WHERE zone = ? AND name = ? AND id <> ?', zone, name, id);
        if (taken) fail(`«${zone}» filialida bu nomli xona allaqachon bor`);
      }
      if (data.isActive === false && (await tx.get("SELECT id FROM room_session WHERE roomId = ? AND status = 'OPEN'", id))) {
        fail('Xonada ochiq hisob bor — avval yoping');
      }
      await tx.exec(
        'UPDATE room SET name = ?, zone = ?, isActive = ? WHERE id = ?',
        name, zone, data.isActive === undefined ? room.isActive : data.isActive ? 1 : 0, id,
      );
    }, W);
    return (await localApi.rooms()).find((r) => r.id === id)!;
  },

  roomSession(sessionId: string): Promise<RoomSessionSummaryDto & { orders: OrderDto[]; payments: PaymentDto[] }> {
    return run(async (tx) => {
      const s = (await tx.get<SessionRow>('SELECT * FROM room_session WHERE id = ?', sessionId)) ?? fail('Sessiya topilmadi');
      const orders = await loadOrders(tx, 'WHERE o.roomSessionId = ? ORDER BY o.createdAt', sessionId);
      const payments = await tx.all<PaymentRow>(`${PAYMENT_SELECT} WHERE p.roomSessionId = ? ORDER BY p.createdAt DESC`, sessionId);
      return { ...sessionSummary(s, orders.length), orders, payments: payments.map(mapPayment) };
    });
  },

  closeRoomSession(sessionId: string, input: CloseSessionInput = {}): Promise<RoomSessionSummaryDto> {
    const data = parse(closeSessionSchema, input);
    return run(async (tx) => {
      const s = (await tx.get<SessionRow>('SELECT * FROM room_session WHERE id = ?', sessionId)) ?? fail('Sessiya topilmadi');
      const n = (await tx.get<{ n: number }>('SELECT COUNT(*) AS n FROM orders WHERE roomSessionId = ?', sessionId))?.n ?? 0;
      if (s.status === 'CLOSED') return sessionSummary(s, n);
      const outstanding = s.totalAmount - s.paidAmount;
      if (outstanding > 0 && (!data.overrideReason || data.overrideReason.trim().length < 3)) {
        fail('Qarzdorlik bilan yopish uchun sabab kiritilishi shart');
      }
      const t = nowIso();
      await tx.exec(
        "UPDATE room_session SET status = 'CLOSED', closedAt = ?, closeOverrideReason = ? WHERE id = ?",
        t, outstanding > 0 ? data.overrideReason!.trim() : null, sessionId,
      );
      await tx.exec("UPDATE orders SET status = 'COMPLETED', updatedAt = ? WHERE roomSessionId = ? AND status NOT IN ('COMPLETED', 'CANCELLED')", t, sessionId);
      return sessionSummary({ ...s, status: 'CLOSED', closedAt: t }, n);
    }, W);
  },

  // ===== Categories & products =====
  categories(): Promise<CategoryDto[]> {
    return run(async (tx) =>
      (await tx.all<CategoryDto>(
        "SELECT c.id, c.name, c.sortOrder, (SELECT COUNT(*) FROM product p WHERE p.categoryId = c.id AND p.status <> 'ARCHIVED') AS productCount FROM category c ORDER BY c.sortOrder, c.name",
      )),
    );
  },

  createCategory(input: CreateCategoryInput): Promise<CategoryDto> {
    const data = parse(createCategorySchema, input);
    return run(async (tx) => {
      if (await tx.get('SELECT id FROM category WHERE name = ?', data.name)) fail('Bu kategoriya allaqachon mavjud');
      const id = newId();
      await tx.exec('INSERT INTO category (id, name, sortOrder, createdAt) VALUES (?, ?, ?, ?)', id, data.name, data.sortOrder ?? 0, nowIso());
      return { id, name: data.name, sortOrder: data.sortOrder ?? 0, productCount: 0 };
    }, W);
  },

  updateCategory(id: string, input: UpdateCategoryInput): Promise<CategoryDto> {
    return run(async (tx) => {
      const c = (await tx.get<CategoryDto>('SELECT id, name, sortOrder FROM category WHERE id = ?', id)) ?? fail('Kategoriya topilmadi');
      const name = input.name ?? c.name;
      if (name !== c.name && (await tx.get('SELECT id FROM category WHERE name = ?', name))) fail('Bu kategoriya allaqachon mavjud');
      const sortOrder = input.sortOrder ?? c.sortOrder;
      await tx.exec('UPDATE category SET name = ?, sortOrder = ? WHERE id = ?', name, sortOrder, id);
      return { id, name, sortOrder };
    }, W);
  },

  products(opts?: { includeArchived?: boolean; categoryId?: string }): Promise<ProductDto[]> {
    return run(async (tx) => {
      const where: string[] = [];
      const params: string[] = [];
      if (!opts?.includeArchived) where.push("p.status <> 'ARCHIVED'");
      if (opts?.categoryId) {
        where.push('p.categoryId = ?');
        params.push(opts.categoryId);
      }
      const rows = await tx.all<ProductRow>(
        `SELECT p.*, c.name AS categoryName FROM product p JOIN category c ON c.id = p.categoryId
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.sortOrder, p.name`,
        ...params,
      );
      return rows.map(mapProduct);
    });
  },

  async createProduct(input: CreateProductInput): Promise<ProductDto> {
    const data = parse(createProductSchema, input);
    const id = await run(async (tx) => {
      if (!(await tx.get('SELECT id FROM category WHERE id = ?', data.categoryId))) fail('Kategoriya topilmadi');
      const pid = newId();
      const t = nowIso();
      await tx.exec(
        'INSERT INTO product (id, name, categoryId, unit, price, costPrice, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        pid, data.name, data.categoryId, data.unit, data.price, data.costPrice ?? 0, 'ACTIVE', t, t,
      );
      return pid;
    }, W);
    return localApi.product(id);
  },

  async product(id: string): Promise<ProductDto> {
    return run(async (tx) =>
      mapProduct(
        (await tx.get<ProductRow>('SELECT p.*, c.name AS categoryName FROM product p JOIN category c ON c.id = p.categoryId WHERE p.id = ?', id)) ??
          fail('Mahsulot topilmadi'),
      ),
    );
  },

  async updateProduct(id: string, input: UpdateProductInput): Promise<ProductDto> {
    const data = parse(updateProductSchema, input);
    await run(async (tx) => {
      const p = (await tx.get<ProductRow>('SELECT * FROM product WHERE id = ?', id)) ?? fail('Mahsulot topilmadi');
      if (data.categoryId && !(await tx.get('SELECT id FROM category WHERE id = ?', data.categoryId))) fail('Kategoriya topilmadi');
      await tx.exec(
        'UPDATE product SET name = ?, categoryId = ?, unit = ?, price = ?, costPrice = ?, status = ?, updatedAt = ? WHERE id = ?',
        data.name ?? p.name, data.categoryId ?? p.categoryId, data.unit ?? p.unit, data.price ?? p.price,
        data.costPrice ?? p.costPrice, data.status ?? p.status, nowIso(), id,
      );
    }, W);
    return localApi.product(id);
  },

  async uploadProductImage(id: string, formData: FormData): Promise<ProductDto> {
    const file = formData.get('image');
    if (!(file instanceof Blob)) fail('Rasm tanlanmagan');
    const [image, thumb] = await Promise.all([toDataUrl(file as Blob, 640), toDataUrl(file as Blob, 240)]);
    await run(async (tx) => {
      const n = await tx.exec('UPDATE product SET image = ?, thumb = ?, updatedAt = ? WHERE id = ?', image, thumb, nowIso(), id);
      if (!n) fail('Mahsulot topilmadi');
    }, W);
    return localApi.product(id);
  },

  async deleteProductImage(id: string): Promise<ProductDto> {
    await run((tx) => tx.exec('UPDATE product SET image = NULL, thumb = NULL, updatedAt = ? WHERE id = ?', nowIso(), id), W);
    return localApi.product(id);
  },

  // ===== Orders =====
  orders(opts?: { status?: string; type?: string; active?: boolean }): Promise<OrderDto[]> {
    return run((tx) => {
      const where: string[] = [];
      const params: string[] = [];
      if (opts?.active) where.push(`o.status IN (${ACTIVE_STATUSES.map((s) => `'${s}'`).join(',')})`);
      else if (opts?.status) {
        where.push('o.status = ?');
        params.push(opts.status);
      }
      if (opts?.type) {
        where.push('o.type = ?');
        params.push(opts.type);
      }
      return loadOrders(tx, `${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY o.createdAt DESC LIMIT 200`, ...params);
    });
  },

  order(id: string): Promise<OrderDto> {
    return run((tx) => loadOrder(tx, id));
  },

  createOrder(input: CreateOrderInput): Promise<OrderDto> {
    const data = parse(createOrderSchema, input);
    return run(async (tx) => {
      const fee = computeServiceFee(await feeConfig(tx), data.type, data.numberOfPeople);
      let sessionId: string | null = null;
      let roomId: string | null = null;
      if (data.type === 'DINE_IN') {
        sessionId = (await getOrCreateOpenSession(tx, data.roomId)).id;
        roomId = data.roomId;
      }
      const max = await tx.get<{ m: number | null }>('SELECT MAX(orderNumber) AS m FROM orders');
      const id = newId();
      const t = nowIso();
      await tx.exec(
        `INSERT INTO orders (id, orderNumber, type, status, roomId, roomSessionId, numberOfPeople, note, customerName,
          serviceFeeAmount, serviceFeePerPerson, serviceFeeMethod, createdAt, updatedAt)
         VALUES (?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, (max?.m ?? 0) + 1, data.type, roomId, sessionId, data.numberOfPeople, data.note ?? null,
        data.type === 'DELIVERY' ? data.customerName || 'Saboy' : null, fee.amount, fee.perPerson, fee.method, t, t,
      );
      await insertItems(tx, id, data.items);
      await recomputeOrderTotals(tx, id);
      if (sessionId) await recomputeSessionTotals(tx, sessionId);
      return loadOrder(tx, id);
    }, W);
  },

  /** Adds items; the service fee is charged once per order and is not recalculated. */
  addOrderItems(orderId: string, input: AddOrderItemsInput): Promise<OrderDto> {
    const data = parse(addOrderItemsSchema, input);
    return run(async (tx) => {
      const o = await getOrderRow(tx, orderId);
      if (o.status === 'COMPLETED' || o.status === 'CANCELLED') fail('Yakunlangan yoki bekor qilingan buyurtmaga mahsulot qo‘shib bo‘lmaydi');
      await insertItems(tx, orderId, data.items);
      await recomputeOrderTotals(tx, orderId);
      if (o.roomSessionId) await recomputeSessionTotals(tx, o.roomSessionId);
      return loadOrder(tx, orderId);
    }, W);
  },

  updateOrderItem(orderId: string, itemId: string, input: UpdateOrderItemInput): Promise<OrderDto> {
    const data = parse(updateOrderItemSchema, input);
    return run(async (tx) => {
      const o = await getOrderRow(tx, orderId);
      if (o.status === 'COMPLETED' || o.status === 'CANCELLED') fail('Yakunlangan buyurtmani tahrirlab bo‘lmaydi');
      const item = (await tx.get<ItemRow>('SELECT * FROM order_item WHERE id = ? AND orderId = ?', itemId, orderId)) ?? fail('Mahsulot topilmadi');
      const t = nowIso();
      if (data.quantity) {
        const q = Number(data.quantity);
        await tx.exec(
          'UPDATE order_item SET quantity = ?, lineTotal = ?, costTotal = ?, note = ?, updatedAt = ? WHERE id = ?',
          data.quantity, Math.round(item.unitPrice * q), Math.round(item.unitCost * q),
          data.note === undefined ? item.note : data.note, t, itemId,
        );
      } else if (data.note !== undefined) {
        await tx.exec('UPDATE order_item SET note = ?, updatedAt = ? WHERE id = ?', data.note, t, itemId);
      }
      await recomputeOrderTotals(tx, orderId);
      if (o.roomSessionId) await recomputeSessionTotals(tx, o.roomSessionId);
      return loadOrder(tx, orderId);
    }, W);
  },

  /** Removes a mistaken line (kept as CANCELLED); an order left empty is cancelled. */
  removeOrderItem(orderId: string, itemId: string): Promise<OrderDto> {
    return run(async (tx) => {
      const o = await getOrderRow(tx, orderId);
      if (o.status === 'COMPLETED' || o.status === 'CANCELLED') fail('Yakunlangan buyurtmadan mahsulot o‘chirib bo‘lmaydi');
      const item = (await tx.get<ItemRow>('SELECT * FROM order_item WHERE id = ? AND orderId = ?', itemId, orderId)) ?? fail('Mahsulot topilmadi');
      if (item.status === 'CANCELLED') return loadOrder(tx, orderId);
      const active = (await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM order_item WHERE orderId = ? AND status <> 'CANCELLED'", orderId))?.n ?? 0;
      if (active <= 1 && o.paidAmount > 0) fail('To‘lov qilingan buyurtmaning oxirgi mahsulotini o‘chirib bo‘lmaydi');
      const t = nowIso();
      await tx.exec("UPDATE order_item SET status = 'CANCELLED', updatedAt = ? WHERE id = ?", t, itemId);
      if (active <= 1) await tx.exec("UPDATE orders SET status = 'CANCELLED', serviceFeeAmount = 0, updatedAt = ? WHERE id = ?", t, orderId);
      await recomputeOrderTotals(tx, orderId);
      if (o.roomSessionId) await recomputeSessionTotals(tx, o.roomSessionId);
      return loadOrder(tx, orderId);
    }, W);
  },

  /** ⋯ menu: guests (re-snapshots the fee), drop the fee, or move the bill to another room. */
  updateOrderMeta(orderId: string, input: { numberOfPeople?: number; removeServiceFee?: boolean; roomId?: string }): Promise<OrderDto> {
    const data = parse(updateOrderMetaSchema, input);
    return run(async (tx) => {
      const o = await getOrderRow(tx, orderId);
      if (o.status === 'COMPLETED' || o.status === 'CANCELLED') fail('Yakunlangan buyurtmani o‘zgartirib bo‘lmaydi');
      if (data.numberOfPeople !== undefined || data.removeServiceFee) {
        const people = data.numberOfPeople ?? o.numberOfPeople;
        const fee = data.removeServiceFee ? { amount: 0, perPerson: 0 } : computeServiceFee(await feeConfig(tx), o.type, people);
        await tx.exec('UPDATE orders SET numberOfPeople = ?, serviceFeeAmount = ?, serviceFeePerPerson = ? WHERE id = ?', people, fee.amount, fee.perPerson, orderId);
      }
      const oldSessionId = o.roomSessionId;
      if (data.roomId && data.roomId !== o.roomId) {
        if (o.type !== 'DINE_IN') fail('Faqat xona buyurtmasini ko‘chirish mumkin');
        if (o.paidAmount > 0) fail('To‘lov qilingan buyurtmani ko‘chirib bo‘lmaydi');
        if (oldSessionId) {
          const pays = (await tx.get<{ n: number }>('SELECT COUNT(*) AS n FROM payment WHERE roomSessionId = ? AND reversedAt IS NULL', oldSessionId))?.n ?? 0;
          if (pays > 0) fail('Xonada to‘lov bor — ko‘chirib bo‘lmaydi');
        }
        const target = await getOrCreateOpenSession(tx, data.roomId);
        await tx.exec('UPDATE orders SET roomId = ?, roomSessionId = ? WHERE id = ?', data.roomId, target.id, orderId);
        await recomputeOrderTotals(tx, orderId);
        await recomputeSessionTotals(tx, target.id);
      }
      await recomputeOrderTotals(tx, orderId);
      if (oldSessionId) {
        await recomputeSessionTotals(tx, oldSessionId);
        if (data.roomId) {
          const left = (await tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM orders WHERE roomSessionId = ? AND status <> 'CANCELLED'", oldSessionId))?.n ?? 0;
          if (left === 0) await tx.exec("UPDATE room_session SET status = 'CLOSED', closedAt = ? WHERE id = ?", nowIso(), oldSessionId);
        }
      }
      const fresh = await getOrderRow(tx, orderId);
      if (fresh.roomSessionId) await recomputeSessionTotals(tx, fresh.roomSessionId);
      return loadOrder(tx, orderId);
    }, W);
  },

  cancelOrder(orderId: string, input: { reason?: string } = {}): Promise<OrderDto> {
    return run(async (tx) => {
      const o = await getOrderRow(tx, orderId);
      if (o.status === 'CANCELLED') fail('Buyurtma allaqachon bekor qilingan');
      if (o.status === 'COMPLETED') fail('Yakunlangan buyurtmani bekor qilib bo‘lmaydi');
      if (o.paidAmount > 0) fail('To‘lov qilingan buyurtmani bekor qilish uchun avval to‘lovlar qaytarilishi kerak');
      const t = nowIso();
      await tx.exec("UPDATE order_item SET status = 'CANCELLED', updatedAt = ? WHERE orderId = ? AND status <> 'SERVED'", t, orderId);
      await tx.exec(
        "UPDATE orders SET status = 'CANCELLED', cancelReason = ?, totalAmount = 0, itemsTotal = 0, updatedAt = ? WHERE id = ?",
        input.reason || 'Bekor qilindi', t, orderId,
      );
      if (o.roomSessionId) await recomputeSessionTotals(tx, o.roomSessionId);
      return loadOrder(tx, orderId);
    }, W);
  },

  // ===== Payments =====
  payments(opts?: { from?: string; to?: string }): Promise<PaymentDto[]> {
    return run(async (tx) => {
      const where: string[] = [];
      const params: string[] = [];
      if (opts?.from) {
        where.push('p.createdAt >= ?');
        params.push(new Date(opts.from).toISOString());
      }
      if (opts?.to) {
        where.push('p.createdAt <= ?');
        params.push(new Date(opts.to).toISOString());
      }
      const rows = await tx.all<PaymentRow>(`${PAYMENT_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.createdAt DESC LIMIT 500`, ...params);
      return rows.map(mapPayment);
    });
  },

  paymentMethods(): Promise<PaymentMethodDto[]> {
    return run(async (tx) =>
      (await tx.all<{ id: string; name: string; kind: PaymentKind; isActive: number }>('SELECT * FROM payment_method ORDER BY name')).map((m) => ({
        ...m,
        isActive: !!m.isActive,
      })),
    );
  },

  payOrder(orderId: string, input: CreatePaymentInput): Promise<PaymentDto> {
    return recordPayment({ orderId }, input);
  },

  payRoomSession(sessionId: string, input: CreatePaymentInput): Promise<PaymentDto> {
    return recordPayment({ roomSessionId: sessionId }, input);
  },

  reversePayment(paymentId: string, input: { reason: string }): Promise<PaymentDto> {
    return run(async (tx) => {
      const p = (await tx.get<PaymentRow>(`${PAYMENT_SELECT} WHERE p.id = ?`, paymentId)) ?? fail('To‘lov topilmadi');
      if (p.reversedAt) fail('Bu to‘lov allaqachon qaytarilgan');
      await tx.exec('UPDATE payment SET reversedAt = ?, reversalReason = ? WHERE id = ?', nowIso(), input.reason, paymentId);
      if (p.orderId) {
        await recomputeOrderTotals(tx, p.orderId);
        const o = await getOrderRow(tx, p.orderId);
        if (o.status === 'COMPLETED' && o.paidAmount < o.totalAmount) await tx.exec("UPDATE orders SET status = 'SERVED' WHERE id = ?", o.id);
        if (o.roomSessionId) await recomputeSessionTotals(tx, o.roomSessionId);
      }
      if (p.roomSessionId) await recomputeSessionTotals(tx, p.roomSessionId);
      return mapPayment((await tx.get<PaymentRow>(`${PAYMENT_SELECT} WHERE p.id = ?`, paymentId))!);
    }, W);
  },

  // ===== Expenses =====
  expenses(opts?: { from?: string; to?: string }): Promise<ExpenseDto[]> {
    return run(async (tx) => {
      const rows = await tx.all<Omit<ExpenseDto, 'createdByName'>>(
        'SELECT * FROM expense WHERE spentAt >= ? AND spentAt <= ? ORDER BY spentAt DESC LIMIT 500',
        opts?.from ? new Date(opts.from).toISOString() : '0000',
        opts?.to ? new Date(opts.to).toISOString() : '9999',
      );
      return rows.map((e) => ({ ...e, createdByName: ACTOR_NAME }));
    });
  },

  createExpense(input: CreateExpenseInput): Promise<ExpenseDto> {
    const data = parse(createExpenseSchema, input);
    return run(async (tx) => {
      const e = {
        id: newId(), title: data.title, amount: data.amount, category: data.category ?? null, note: data.note ?? null,
        spentAt: data.spentAt ? new Date(data.spentAt).toISOString() : nowIso(), createdAt: nowIso(),
      };
      await tx.exec(
        'INSERT INTO expense (id, title, amount, category, note, spentAt, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
        e.id, e.title, e.amount, e.category, e.note, e.spentAt, e.createdAt,
      );
      return { ...e, createdByName: ACTOR_NAME };
    }, W);
  },

  async deleteExpense(id: string): Promise<void> {
    await run((tx) => tx.exec('DELETE FROM expense WHERE id = ?', id), W);
  },

  // ===== Settings =====
  serviceFeeConfig(): Promise<ServiceFeeConfigDto> {
    return run((tx) => feeConfig(tx));
  },

  updateServiceFeeConfig(input: Partial<Omit<ServiceFeeConfigDto, 'updatedAt'>>): Promise<ServiceFeeConfigDto> {
    return run(async (tx) => {
      const next = { ...(await feeConfig(tx)), ...input, updatedAt: nowIso() };
      await tx.exec("INSERT OR REPLACE INTO setting (key, value) VALUES ('serviceFee', ?)", JSON.stringify(next));
      return next;
    }, W);
  },

  // ===== Reports =====
  dashboard(): Promise<DashboardSummaryDto> {
    return run(async (tx) => {
      const today = startOfDay(new Date());
      const todayIso = today.toISOString();
      const weekIso = new Date(today.getTime() - 6 * 86400_000).toISOString();
      const one = async (sql: string, ...p: Array<string | number>) => Number(Object.values((await tx.get(sql, ...p)) ?? {})[0] ?? 0);

      const paidToday = await one('SELECT COALESCE(SUM(amount),0) FROM payment WHERE createdAt >= ? AND reversedAt IS NULL', todayIso);
      const todayOrderCount = await one("SELECT COUNT(*) FROM orders WHERE createdAt >= ? AND status <> 'CANCELLED'", todayIso);
      const activeRooms = await one("SELECT COUNT(*) FROM room_session WHERE status = 'OPEN'");
      const activeList = ACTIVE_STATUSES.map((s) => `'${s}'`).join(',');
      const activeDineInOrders = await one(`SELECT COUNT(*) FROM orders WHERE type = 'DINE_IN' AND status IN (${activeList})`);
      const activeDeliveryOrders = await one(`SELECT COUNT(*) FROM orders WHERE type = 'DELIVERY' AND status IN (${activeList})`);
      const unpaidOutstanding = await one("SELECT COALESCE(SUM(totalAmount - paidAmount),0) FROM room_session WHERE status = 'OPEN'");
      const serviceFeeRevenueToday = await one("SELECT COALESCE(SUM(serviceFeeAmount),0) FROM orders WHERE createdAt >= ? AND status <> 'CANCELLED'", todayIso);
      const todayExpenses = await one('SELECT COALESCE(SUM(amount),0) FROM expense WHERE spentAt >= ?', todayIso);
      const todayCostOfGoods = await one("SELECT COALESCE(SUM(costTotal),0) FROM order_item WHERE createdAt >= ? AND status <> 'CANCELLED'", todayIso);

      const top = await tx.all<{ productName: string; revenue: number; cost: number; quantities: string }>(
        `SELECT productName, SUM(lineTotal) AS revenue, SUM(costTotal) AS cost, GROUP_CONCAT(quantity, '|') AS quantities
         FROM order_item WHERE createdAt >= ? AND status <> 'CANCELLED' GROUP BY productName ORDER BY revenue DESC LIMIT 10`,
        todayIso,
      );
      const popularProducts = top.map((p) => {
        const qty = String(p.quantities ?? '').split('|').reduce((s, q) => s + Math.round(Number(q || 0) * 1000), 0) / 1000;
        return { productName: p.productName, quantity: String(qty), revenue: p.revenue, profit: p.revenue - p.cost };
      });

      const byDay = new Map<string, { revenue: number; expenses: number; costOfGoods: number }>();
      for (let i = 6; i >= 0; i--) byDay.set(dayKey(new Date(today.getTime() - i * 86400_000).toISOString()), { revenue: 0, expenses: 0, costOfGoods: 0 });
      const add = (iso: string, field: 'revenue' | 'expenses' | 'costOfGoods', amount: number) => {
        const cur = byDay.get(dayKey(iso));
        if (cur) cur[field] += amount;
      };
      for (const p of await tx.all<{ amount: number; createdAt: string }>('SELECT amount, createdAt FROM payment WHERE createdAt >= ? AND reversedAt IS NULL', weekIso)) add(p.createdAt, 'revenue', p.amount);
      for (const e of await tx.all<{ amount: number; spentAt: string }>('SELECT amount, spentAt FROM expense WHERE spentAt >= ?', weekIso)) add(e.spentAt, 'expenses', e.amount);
      for (const i of await tx.all<{ costTotal: number; createdAt: string }>("SELECT costTotal, createdAt FROM order_item WHERE createdAt >= ? AND status <> 'CANCELLED'", weekIso)) add(i.createdAt, 'costOfGoods', i.costTotal);

      const todayPays = await tx.all<{ amount: number; createdAt: string; methodName: string; methodKind: PaymentKind }>(
        `${PAYMENT_SELECT} WHERE p.createdAt >= ? AND p.reversedAt IS NULL`,
        todayIso,
      );
      const byHour = new Map<number, { revenue: number; orderCount: number }>();
      const byMethod = new Map<string, { methodName: string; kind: PaymentKind; amount: number; count: number }>();
      for (const p of todayPays) {
        const h = new Date(p.createdAt).getHours();
        const cur = byHour.get(h) ?? { revenue: 0, orderCount: 0 };
        cur.revenue += p.amount;
        cur.orderCount += 1;
        byHour.set(h, cur);
        const m = byMethod.get(p.methodName) ?? { methodName: p.methodName, kind: p.methodKind, amount: 0, count: 0 };
        m.amount += p.amount;
        m.count += 1;
        byMethod.set(p.methodName, m);
      }

      return {
        todayRevenue: paidToday, todayOrderCount, activeRooms, activeDineInOrders, activeDeliveryOrders, paidToday,
        todayCostOfGoods, todayProfit: paidToday - todayExpenses - todayCostOfGoods, unpaidOutstanding,
        serviceFeeRevenueToday, todayExpenses, popularProducts, recentActivity: [],
        revenueByDay: [...byDay.entries()].map(([date, v]) => ({ date, ...v, profit: v.revenue - v.expenses - v.costOfGoods })),
        hourlySales: [...byHour.entries()].sort(([a], [b]) => a - b).map(([hour, v]) => ({ hour, ...v })),
        paymentsByMethod: [...byMethod.values()],
      };
    });
  },
};

/** Idempotent payment against an order or a room bill; overpayment is rejected. */
function recordPayment(target: { orderId?: string; roomSessionId?: string }, input: CreatePaymentInput): Promise<PaymentDto> {
  const data = parse(createPaymentSchema, input);
  return run(async (tx) => {
    if (data.idempotencyKey) {
      const existing = await tx.get<PaymentRow>(`${PAYMENT_SELECT} WHERE p.idempotencyKey = ?`, data.idempotencyKey);
      if (existing) return mapPayment(existing);
    }
    const method = await tx.get<{ isActive: number }>('SELECT isActive FROM payment_method WHERE id = ?', data.methodId);
    if (!method || !method.isActive) fail('To‘lov usuli topilmadi yoki faol emas');

    let sessionId: string | null = target.roomSessionId ?? null;
    let orderIds: string[] = [];
    if (target.orderId) {
      const o = await getOrderRow(tx, target.orderId);
      if (o.status === 'CANCELLED') fail('Bekor qilingan buyurtmaga to‘lov qilib bo‘lmaydi');
      if (o.status === 'COMPLETED') fail('Buyurtma allaqachon to‘liq to‘langan');
      const outstanding = o.totalAmount - o.paidAmount;
      if (data.amount > outstanding) fail(`To‘lov summasi qarzdorlikdan oshmasligi kerak (qoldiq: ${outstanding} so‘m)`);
      sessionId = o.roomSessionId;
      orderIds = [o.id];
    } else if (target.roomSessionId) {
      const s = (await tx.get<SessionRow>('SELECT * FROM room_session WHERE id = ?', target.roomSessionId)) ?? fail('Sessiya topilmadi');
      if (s.status === 'CLOSED') fail('Yopilgan sessiyaga to‘lov qilib bo‘lmaydi');
      const outstanding = s.totalAmount - s.paidAmount;
      if (data.amount > outstanding) fail(`To‘lov summasi qarzdorlikdan oshmasligi kerak (qoldiq: ${outstanding} so‘m)`);
    } else fail('To‘lov nishoni ko‘rsatilmagan');

    const id = newId();
    await tx.exec(
      'INSERT INTO payment (id, orderId, roomSessionId, amount, methodId, note, idempotencyKey, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, target.orderId ?? null, target.roomSessionId ?? null, data.amount, data.methodId, data.note ?? null, data.idempotencyKey ?? null, nowIso(),
    );
    if (target.orderId) await recomputeOrderTotals(tx, target.orderId);
    if (sessionId) await recomputeSessionTotals(tx, sessionId);
    // A fully paid saboy (or single order) is finished; room bills finish when the room is closed.
    for (const oid of orderIds) await completeIfPaid(tx, oid);
    return mapPayment((await tx.get<PaymentRow>(`${PAYMENT_SELECT} WHERE p.id = ?`, id))!);
  }, W);
}

export type LocalApi = typeof localApi;
