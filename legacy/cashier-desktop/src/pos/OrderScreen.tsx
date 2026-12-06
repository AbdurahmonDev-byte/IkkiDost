import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronsRight, Delete, MoreHorizontal, Printer, Search, Trash2, UtensilsCrossed, Users } from 'lucide-react';
import type { OrderDto, PaymentDto, PaymentMethodDto, ProductDto, RoomDto } from '@ikki-dost/shared-types';
import { computeServiceFee, lineTotalUzs } from '@ikki-dost/utils';
import { api, assetUrl } from '../lib/api';
import { formatQty, formatUzs, isMassUnit, quantityForApi } from '../lib/format';
import { Button, Field, Modal, Spinner, Textarea, cn } from '../ui';
import { PaymentScreen } from './PaymentScreen';
import { ReceiptModal, printReceipt, type ReceiptData } from './Receipt';

export type OrderTarget =
  | { kind: 'room'; roomId: string; people?: number }
  | { kind: 'saboy'; orderId: string | null; name?: string };

interface DraftLine {
  productId: string;
  qty: string;
}

const isOpenOrder = (o: OrderDto) => o.status !== 'COMPLETED' && o.status !== 'CANCELLED';
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const num = (n: number) => new Intl.NumberFormat('ru-RU').format(n).replace(/ /g, ' ');

function startOfDayIso(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
}

type KeyMode = 'qty' | 'people';

export function OrderScreen({
  target,
  rooms,
  methods,
  onBack,
  onTargetChange,
  notify,
}: {
  target: OrderTarget;
  rooms: RoomDto[];
  methods: PaymentMethodDto[];
  onBack: () => void;
  onTargetChange: (t: OrderTarget) => void;
  notify: (message: string) => void;
}) {
  const qc = useQueryClient();
  const isRoom = target.kind === 'room';
  const room = isRoom ? rooms.find((r) => r.id === target.roomId) : undefined;
  const sessionId = room?.activeSession?.id ?? null;
  const saboyId = target.kind === 'saboy' ? target.orderId : null;

  // ---------- catalogue ----------
  const productsQuery = useQuery({ queryKey: ['products'], queryFn: () => api.products(), staleTime: 5 * 60_000 });
  const categoriesQuery = useQuery({ queryKey: ['categories'], queryFn: () => api.categories(), staleTime: 5 * 60_000 });
  const feeQuery = useQuery({ queryKey: ['service-fee'], queryFn: () => api.serviceFeeConfig(), staleTime: 10 * 60_000 });
  const products = useMemo(() => (productsQuery.data ?? []).filter((p) => p.status === 'ACTIVE'), [productsQuery.data]);
  const categories = useMemo(
    () => (categoriesQuery.data ?? []).filter((c) => products.some((p) => p.categoryId === c.id)),
    [categoriesQuery.data, products],
  );
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [view, setView] = useState<'main' | 'categories'>('main');
  const [search, setSearch] = useState('');
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return products.filter((p) => (term ? p.name.toLowerCase().includes(term) : categoryId ? p.categoryId === categoryId : true));
  }, [products, categoryId, search]);

  // ---------- bill ----------
  const sessionQuery = useQuery({ queryKey: ['session', sessionId], queryFn: () => api.roomSession(sessionId!), enabled: !!sessionId });
  const saboyQuery = useQuery({ queryKey: ['order', saboyId], queryFn: () => api.order(saboyId!), enabled: !!saboyId });
  const saboy = saboyQuery.data;
  const saboyPaymentsQuery = useQuery({
    queryKey: ['order-payments', saboyId, saboy?.createdAt],
    queryFn: () => api.payments({ from: startOfDayIso(saboy!.createdAt) }),
    enabled: !!saboy,
  });
  const session = sessionId ? sessionQuery.data : undefined;
  const billOrders: OrderDto[] = isRoom
    ? (session?.orders ?? []).slice().sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
    : saboy
      ? [saboy]
      : [];
  const billPayments: PaymentDto[] = isRoom ? session?.payments ?? [] : (saboyPaymentsQuery.data ?? []).filter((p) => p.orderId === saboyId);
  const total = isRoom ? session?.totalAmount ?? 0 : saboy?.totalAmount ?? 0;
  const paid = isRoom ? session?.paidAmount ?? 0 : saboy?.paidAmount ?? 0;
  const outstanding = isRoom ? session?.outstandingAmount ?? 0 : saboy?.outstandingAmount ?? 0;
  const billFee = billOrders.reduce((s, o) => s + o.serviceFeeAmount, 0);
  const appendTo = [...billOrders].reverse().find(isOpenOrder) ?? null;
  const hasBill = billOrders.length > 0;
  const loadingBill = (isRoom && !!sessionId && sessionQuery.isLoading) || (!!saboyId && saboyQuery.isLoading);
  const savedItems = billOrders.flatMap((o) => o.items.filter((i) => i.status !== 'CANCELLED'));

  // ---------- live ticket (every tap is saved immediately, like a till) ----------
  const [people, setPeople] = useState(0);
  /** Selected bill line (order item id) that the keypad edits. */
  const [selected, setSelected] = useState<string | null>(null);
  /** Quantity being typed for the selected line, committed after a short pause. */
  const [editQty, setEditQty] = useState<string | null>(null);
  const [mode, setMode] = useState<KeyMode>('qty');
  const [pending, setPending] = useState(0);
  /** First key after selecting a line replaces its quantity instead of appending. */
  const freshKey = useRef(true);
  const targetKey = target.kind === 'room' ? `r:${target.roomId}` : `s:${target.orderId ?? 'new'}`;
  useEffect(() => {
    setSelected(null);
    setEditQty(null);
    setMode('qty');
  }, [targetKey]);
  useEffect(() => {
    setPeople(hasBill ? 0 : target.kind === 'room' ? target.people ?? 1 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, hasBill]);

  // Operations run one after another so quick taps never create two orders.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** Latest open order as returned by the API (ahead of the refetched queries). */
  const openRef = useRef<OrderDto | null>(null);
  useEffect(() => {
    openRef.current = appendTo;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, appendTo?.id, appendTo?.updatedAt]);

  const refresh = () => {
    for (const key of ['rooms', 'orders', 'session', 'order', 'order-payments', 'payments-today', 'dashboard']) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };

  // Speed: the screen updates from each API answer at once; the wider refetch
  // (room tiles, totals) runs once when the queue goes idle.
  const inFlight = useRef(0);
  const lightRefresh = () => {
    for (const key of ['rooms', 'session', 'order', 'orders']) void qc.invalidateQueries({ queryKey: [key] });
  };
  const run = <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    inFlight.current += 1;
    setPending((n) => n + 1);
    const next = queue.current.then(fn).then(
      (r) => r,
      (e) => {
        notify(errorText(e, 'Saqlab bo‘lmadi'));
        return undefined;
      },
    );
    queue.current = next.finally(() => {
      inFlight.current -= 1;
      setPending((n) => n - 1);
      if (inFlight.current === 0) lightRefresh();
    });
    return next;
  };

  const adopt = (order: OrderDto) => {
    openRef.current = order.status === 'COMPLETED' || order.status === 'CANCELLED' ? null : order;
    // Put the answer straight into the cached bill so the ticket redraws without a refetch.
    if (order.roomSessionId) {
      qc.setQueryData(['session', order.roomSessionId], (old: (typeof session) | undefined) => {
        if (!old) return old;
        const has = old.orders.some((o) => o.id === order.id);
        const orders = has ? old.orders.map((o) => (o.id === order.id ? order : o)) : [...old.orders, order];
        const totalAmount = orders.filter((o) => o.status !== 'CANCELLED').reduce((sum, o) => sum + o.totalAmount, 0);
        return { ...old, orders, totalAmount, outstandingAmount: totalAmount - old.paidAmount };
      });
    } else {
      qc.setQueryData(['order', order.id], order);
    }
    if (target.kind === 'saboy' && !target.orderId) onTargetChange({ kind: 'saboy', orderId: order.id, name: target.name });
  };
  /** Products tapped but not yet confirmed by the server — shown at once, greyed. */
  const [pendingTaps, setPendingTaps] = useState<Array<{ key: number; product: ProductDto }>>([]);
  const tapSeq = useRef(0);

  const needsNewOrder = !appendTo;
  const billLines = billOrders.flatMap((o) =>
    o.items.filter((i) => i.status !== 'CANCELLED').map((i) => ({ item: i, editable: isOpenOrder(o) })),
  );
  const grandItems = billLines.reduce((s, l) => s + l.item.lineTotal, 0);
  const grandFee = billFee;
  const toPay = outstanding;
  const lines = billLines.filter((l) => l.editable).map((l) => ({ productId: l.item.productId ?? '' }));
  const saveMutation = { isPending: pending > 0 };

  const commitQty = (itemId: string, qty: string | null) => {
    if (qty === null) return;
    const order = openRef.current;
    const line = billLines.find((l) => l.item.id === itemId);
    setEditQty(null);
    if (!order || !line || !line.editable) return;
    const n = Number(qty);
    // «C» only clears the typed number; deleting a line is the 🗑 button's job.
    if (!(n > 0)) return;
    if (quantityForApi(n) === quantityForApi(Number(line.item.quantity))) return;
    void run(async () => adopt(await api.updateOrderItem(order.id, itemId, { quantity: quantityForApi(n) })));
  };

  // Commit a typed quantity after a pause, or when the line/screen changes.
  const editRef = useRef<{ itemId: string; qty: string } | null>(null);
  useEffect(() => {
    editRef.current = selected && editQty !== null ? { itemId: selected, qty: editQty } : null;
    if (!selected || editQty === null) return;
    const id = setTimeout(() => commitQty(selected, editQty), 1200);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, editQty]);
  const flush = async () => {
    const e = editRef.current;
    if (e) commitQty(e.itemId, e.qty);
    await queue.current.catch(() => undefined);
  };
  useEffect(
    () => () => {
      const e = editRef.current;
      if (e) commitQty(e.itemId, e.qty);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const removeLine = (itemId: string) => {
    if (selected === itemId) {
      setSelected(null);
      setEditQty(null);
      editRef.current = null;
    }
    void run(async () => {
      const order = openRef.current;
      if (order) adopt(await api.removeOrderItem(order.id, itemId));
    });
  };

  const tapProduct = (p: ProductDto) => {
    const e = editRef.current;
    if (e) commitQty(e.itemId, e.qty);
    setMode('qty');
    freshKey.current = true;
    const key = ++tapSeq.current;
    setPendingTaps((list) => [...list, { key, product: p }]);
    void run(async () => {
      try {
        await tapProductNow(p);
      } finally {
        setPendingTaps((list) => list.filter((t) => t.key !== key));
      }
    });
  };

  const tapProductNow = async (p: ProductDto) => {
    {
      const open = openRef.current;
      const existing = open?.items.find((i) => i.productId === p.id && i.status !== 'CANCELLED');
      let order: OrderDto;
      if (open && existing) {
        if (isMassUnit(p.unit)) {
          setSelected(existing.id);
          return;
        }
        order = await api.updateOrderItem(open.id, existing.id, { quantity: quantityForApi(Number(existing.quantity) + 1) });
      } else if (open) {
        order = await api.addOrderItems(open.id, { items: [{ productId: p.id, quantity: '1' }] });
      } else if (isRoom) {
        order = await api.createOrder({ type: 'DINE_IN', roomId: target.roomId, numberOfPeople: people, items: [{ productId: p.id, quantity: '1' }] });
      } else {
        const name = target.kind === 'saboy' ? target.name?.trim() : '';
        order = await api.createOrder({
          type: 'DELIVERY',
          numberOfPeople: 0,
          items: [{ productId: p.id, quantity: '1' }],
          ...(name ? { customerName: name } : {}),
        });
      }
      adopt(order);
      const line = [...order.items].reverse().find((i) => i.productId === p.id && i.status !== 'CANCELLED');
      if (line) setSelected(line.id);
    }
  };

  const pressKey = (k: string) => {
    if (mode === 'people') {
      if (!needsNewOrder) return notify('Mehmonlar soni hisob ochilganda belgilanadi');
      const cur = freshKey.current ? '' : String(people);
      freshKey.current = false;
      if (k === 'C') return setPeople(0);
      if (k === '⌫') return setPeople(Number(String(people).slice(0, -1)) || 0);
      if (!/^\d$/.test(k)) return;
      return setPeople(Math.min(500, Number(cur + k)));
    }
    const line = billLines.find((l) => l.item.id === selected);
    if (!selected || !line) return notify('Avval o‘ngdan mahsulot tanlang');
    if (!line.editable) return notify('To‘langan buyurtmani o‘zgartirib bo‘lmaydi');
    const decimals = isMassUnit(line.item.productUnit) ? 3 : 0;
    let v = freshKey.current ? '' : editQty ?? String(Number(line.item.quantity));
    freshKey.current = false;
    if (k === 'C') v = '';
    else if (k === '⌫') v = v.slice(0, -1);
    else if (k === '.') {
      if (decimals === 0 || v.includes('.')) return;
      v = v === '' ? '0.' : `${v}.`;
    } else {
      const dot = v.indexOf('.');
      if (dot >= 0 && v.length - dot > decimals) return;
      v = v === '0' ? k : v + k;
      if (v.length > 7) return;
    }
    setEditQty(v);
  };

  const save = async (): Promise<boolean> => {
    await flush();
    return true;
  };

  const goBack = async () => {
    await flush();
    onBack();
  };

  const [paying, setPaying] = useState(false);
  const openPayment = async () => {
    await flush();
    setPaying(true);
  };

  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const saboyName = saboy?.delivery?.customerName && saboy.delivery.customerName !== 'Saboy' ? saboy.delivery.customerName : '';
  const title = isRoom
    ? room
      ? room.zone && room.zone !== 'Xonalar'
        ? `${room.zone} · ${room.name}`
        : room.name
      : 'Xona'
    : saboy
      ? `${saboyName || 'Saboy'} · #${saboy.orderNumber}`
      : target.kind === 'saboy' && target.name
        ? target.name
        : 'Yangi saboy';
  const receiptData = (): ReceiptData => ({
    heading: title,
    subheading: isRoom ? `${billOrders.reduce((s, o) => s + o.numberOfPeople, 0) || ''} kishi`.trim() : 'Saboy',
    orders: billOrders,
    total,
    paid,
    outstanding,
    payments: billPayments,
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [closeReason, setCloseReason] = useState<string | null>(null);
  const closeMutation = useMutation({
    mutationFn: (reason?: string) => api.closeRoomSession(sessionId!, reason ? { overrideReason: reason } : {}),
    onSuccess: () => {
      setCloseReason(null);
      refresh();
      notify(`${room?.name ?? 'Xona'} yopildi`);
      onBack();
    },
    onError: (e) => notify(errorText(e, 'Xonani yopib bo‘lmadi')),
  });
  /** «Chekni o‘chirish»: cancels the unpaid bill in one tap (no reason needed). */
  const clearMutation = useMutation({
    mutationFn: async () => {
      await flush();
      const open = billOrders.filter(isOpenOrder);
      if (open.some((o) => o.paidAmount > 0)) throw new Error('To‘lov qilingan chekni o‘chirib bo‘lmaydi — avval to‘lovni qaytaring');
      for (const o of open) await api.cancelOrder(o.id, { reason: 'Kassada o‘chirildi' });
      if (isRoom && sessionId) await api.closeRoomSession(sessionId, {});
    },
    onSuccess: () => {
      refresh();
      notify(isRoom ? `${room?.name ?? 'Xona'} bo‘shatildi` : 'Saboy o‘chirildi');
      onBack();
    },
    onError: (e) => {
      refresh();
      notify(errorText(e, 'O‘chirib bo‘lmadi'));
    },
  });
  const clearBill = () => {
    setMenuOpen(false);
    if (window.confirm(isRoom ? 'Chek o‘chirilsinmi? Xona bo‘shaydi.' : 'Saboy o‘chirilsinmi?')) clearMutation.mutate();
  };

  // ⋯ menu actions on the open orders of this bill.
  const [metaModal, setMetaModal] = useState<'people' | 'move' | null>(null);
  const openOrders = billOrders.filter(isOpenOrder);
  const metaAction = async (label: string, fn: () => Promise<void>) => {
    setMenuOpen(false);
    setMetaModal(null);
    try {
      await flush();
      await fn();
      notify(label);
    } catch (e) {
      notify(errorText(e, 'Bajarib bo‘lmadi'));
    }
    lightRefresh();
  };
  const clearItems = () => {
    setMenuOpen(false);
    if (!window.confirm('Chekdagi hamma ovqat o‘chirilsinmi? Xona ochiq qoladi.')) return;
    void metaAction('Chek tozalandi', async () => {
      if (openOrders.some((o) => o.paidAmount > 0)) throw new Error('To‘lov qilingan chekni tozalab bo‘lmaydi');
      for (const o of openOrders) await api.cancelOrder(o.id, { reason: 'Chek tozalandi' });
      openRef.current = null;
    });
  };
  const removeFee = () =>
    void metaAction('Xizmat to‘lovi olib tashlandi', async () => {
      for (const o of openOrders) if (o.serviceFeeAmount > 0) await api.updateOrderMeta(o.id, { removeServiceFee: true });
    });
  const setGuests = (n: number) =>
    void metaAction(`Mehmonlar: ${n}`, async () => {
      const first = openOrders[0];
      if (!first) {
        setPeople(n);
        return;
      }
      await api.updateOrderMeta(first.id, { numberOfPeople: n });
    });
  const moveTo = (roomId: string) =>
    void metaAction('Boshqa xonaga ko‘chirildi', async () => {
      for (const o of openOrders) await api.updateOrderMeta(o.id, { roomId });
      openRef.current = null;
      onTargetChange({ kind: 'room', roomId });
    });

  if (paying) {
    return (
      <PaymentScreen
        title={title}
        outstanding={outstanding}
        methods={methods}
        isRoom={isRoom}
        target={isRoom ? { kind: 'session', id: sessionId! } : { kind: 'order', id: saboyId! }}
        onBack={() => setPaying(false)}
        onDone={async ({ fullyPaid, printCheck }) => {
          refresh();
          if (printCheck) {
            try {
              const fresh = isRoom ? await api.roomSession(sessionId!) : await api.order(saboyId!);
              const pays = isRoom ? (fresh as { payments: PaymentDto[] }).payments : (await api.payments({ from: startOfDayIso((fresh as OrderDto).createdAt) })).filter((p) => p.orderId === saboyId);
              await printReceipt({
                ...receiptData(),
                orders: isRoom ? (fresh as { orders: OrderDto[] }).orders : [fresh as OrderDto],
                total: fresh.totalAmount,
                paid: fresh.paidAmount,
                outstanding: fresh.outstandingAmount,
                payments: pays,
              });
            } catch (e) {
              window.alert(`Chek chiqmadi: ${errorText(e, 'printer xatosi')}\n\nYuqoridagi 🖨 tugmasidan printerni tekshiring.`);
            }
          }
          if (fullyPaid && isRoom && sessionId) {
            try {
              await api.closeRoomSession(sessionId, {});
            } catch (e) {
              notify(errorText(e, 'Xonani yopib bo‘lmadi'));
            }
          }
          setPaying(false);
          if (fullyPaid) onBack();
        }}
        notify={notify}
      />
    );
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(520px,46%)_1fr]">
      {/* ===== Left: ticket ===== */}
      <section className="flex min-h-0 flex-col border-r border-line bg-[#eceef2]">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-white px-3">
          <button onClick={() => void goBack()} className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-paper" title="Orqaga">
            <ArrowLeft size={22} />
          </button>
          <p className="min-w-0 flex-1 truncate text-lg font-bold">{title}</p>
          <button
            onClick={() => {
              setMode('people');
              freshKey.current = true;
            }}
            className={cn('flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold ring-1', mode === 'people' ? 'bg-primary text-white ring-primary' : 'bg-white ring-line')}
            title="Mehmonlar soni"
          >
            <Users size={16} /> {hasBill && !needsNewOrder ? billOrders.reduce((s, o) => s + o.numberOfPeople, 0) : people}
          </button>
        </div>

        {/* table */}
        <div className="grid grid-cols-[1fr_96px_88px_104px_36px] items-center gap-2 border-b border-line bg-white px-3 py-2 text-xs font-semibold text-ink-soft">
          <span>Nom</span><span className="text-right">Narx</span><span className="text-right">Miqdor</span><span className="text-right">Summa</span><span />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loadingBill && <div className="flex justify-center py-8"><Spinner /></div>}
          {billLines.map(({ item: i, editable }) => {
            const isSel = selected === i.id;
            const qty = isSel && editQty !== null ? editQty : String(Number(i.quantity));
            const unit = formatQty('1', i.productUnit).replace(/^1\s?/, '');
            return (
              <div
                key={i.id}
                onClick={() => {
                  if (!editable) return;
                  const e = editRef.current;
                  if (e && e.itemId !== i.id) commitQty(e.itemId, e.qty);
                  setSelected(i.id);
                  setMode('qty');
                  freshKey.current = true;
                }}
                className={cn(
                  'grid grid-cols-[1fr_96px_88px_104px_36px] items-center gap-2 border-b border-line/70 px-3 py-2.5 text-sm',
                  editable ? 'cursor-pointer bg-white' : 'bg-white/50 text-ink-soft',
                  isSel && 'ring-2 ring-inset ring-primary',
                )}
              >
                <span className="truncate font-semibold">{i.productName}</span>
                <span className="text-right">{num(i.unitPrice)}</span>
                <span className={cn('text-right', isSel && editQty !== null && 'font-bold text-primary')}>{qty || '0'} {unit}</span>
                <span className="text-right font-semibold">{num(isSel && editQty !== null && Number(editQty) > 0 ? lineTotalUzs(i.unitPrice, Number(editQty)) : i.lineTotal)}</span>
                {editable ? (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeLine(i.id);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded text-ink-faint hover:bg-red-50 hover:text-red-600"
                    title="O‘chirish"
                  >
                    <Trash2 size={16} />
                  </button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
          {pendingTaps.map(({ key, product }) => (
            <div key={`p${key}`} className="grid grid-cols-[1fr_96px_88px_104px_36px] items-center gap-2 border-b border-line/70 bg-white px-3 py-2.5 text-sm text-ink-faint">
              <span className="truncate font-semibold">{product.name}</span>
              <span className="text-right">{num(product.price)}</span>
              <span className="text-right">+1</span>
              <span className="text-right">…</span>
              <Spinner className="h-4 w-4" />
            </div>
          ))}
          {!loadingBill && billLines.length === 0 && pendingTaps.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-soft">
              <UtensilsCrossed size={32} />
              <p>Buyurtma bo‘sh</p>
            </div>
          )}
        </div>

        {/* summary bar */}
        <div className="flex shrink-0 items-center gap-2 bg-[#243b31] px-3 py-2.5 text-white">
          <div className="relative">
            <button onClick={() => setMenuOpen((v) => !v)} className="flex h-11 w-16 items-center justify-center rounded-md bg-white text-ink">
              <MoreHorizontal size={20} />
            </button>
            {menuOpen && (
              <div className="absolute bottom-12 left-0 z-20 w-60 overflow-hidden rounded-lg bg-white text-sm text-ink shadow-xl ring-1 ring-line">
                <button
                  disabled={!hasBill || paid > 0 || clearMutation.isPending}
                  onClick={clearBill}
                  className="block w-full px-4 py-3 text-left font-semibold text-red-600 hover:bg-paper disabled:opacity-40"
                >
                  {isRoom ? 'Chekni o‘chirish' : 'Saboyni o‘chirish'}
                </button>
                <MenuItem disabled={openOrders.length === 0 || paid > 0} onClick={clearItems}>Chekni tozalash</MenuItem>
                {isRoom && <MenuItem onClick={() => { setMenuOpen(false); setMetaModal('people'); }}>Mehmonlar sonini o‘zgartirish</MenuItem>}
                {isRoom && <MenuItem disabled={openOrders.length === 0 || paid > 0} onClick={() => { setMenuOpen(false); setMetaModal('move'); }}>Stolni o‘zgartirish</MenuItem>}
                <MenuItem disabled={!openOrders.some((o) => o.serviceFeeAmount > 0)} onClick={removeFee}>Xizmat to‘lovini olib tashlash</MenuItem>
                {isRoom && (
                  <button
                    disabled={!sessionId}
                    onClick={() => {
                      setMenuOpen(false);
                      if (outstanding > 0) setCloseReason('');
                      else closeMutation.mutate(undefined);
                    }}
                    className="block w-full px-4 py-3 text-left hover:bg-paper disabled:opacity-40"
                  >
                    {outstanding > 0 ? 'Qarz bilan yopish…' : 'Xonani yopish'}
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            disabled={!hasBill}
            onClick={() => setReceipt(receiptData())}
            className="flex h-11 w-16 items-center justify-center rounded-md bg-white text-ink disabled:opacity-40"
            title="Chek"
          >
            <Printer size={20} />
          </button>
          <div className="ml-auto text-right text-sm leading-tight">
            <p>Buyurtma summasi: <b>{num(grandItems)}</b></p>
            <p>Xizmat to‘lovi: <b>{num(grandFee)}</b></p>
            {paid > 0 && <p>To‘langan: <b>{num(paid)}</b></p>}
            <p className="text-base">Jami to‘lov: <b>{num(toPay)}</b></p>
          </div>
        </div>

        {/* keypad */}
        <div className="grid shrink-0 grid-cols-[1.1fr_1fr_1fr_1fr_1.4fr] grid-rows-4 border-t border-line bg-white text-lg" style={{ height: 232 }}>
          <ModeKey active={mode === 'qty'} onClick={() => { setMode('qty'); freshKey.current = true; }}>Miqdor</ModeKey>
          <Key onClick={() => pressKey('1')}>1</Key>
          <Key onClick={() => pressKey('2')}>2</Key>
          <Key onClick={() => pressKey('3')}>3</Key>
          <button
            onClick={() => void openPayment()}
            disabled={(toPay <= 0) || saveMutation.isPending}
            className="row-span-3 flex flex-col items-center justify-center gap-1 bg-primary text-white hover:bg-primary-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? <Spinner className="text-white" /> : <ChevronsRight size={30} />}
            <span className="text-lg font-bold">To‘lov</span>
            <span className="text-xs text-white/75">{num(toPay)} so‘m</span>
          </button>
          <ModeKey active={mode === 'people'} onClick={() => { setMode('people'); freshKey.current = true; }}>Mehmon</ModeKey>
          <Key onClick={() => pressKey('4')}>4</Key>
          <Key onClick={() => pressKey('5')}>5</Key>
          <Key onClick={() => pressKey('6')}>6</Key>
          <div className="flex items-center justify-center border-b border-r border-line px-2 text-center text-[11px] leading-tight text-ink-faint">
            {mode === 'qty' ? (selected ? byId.get(selected)?.name ?? '' : 'Mahsulot tanlang') : 'Mehmonlar soni'}
          </div>
          <Key onClick={() => pressKey('7')}>7</Key>
          <Key onClick={() => pressKey('8')}>8</Key>
          <Key onClick={() => pressKey('9')}>9</Key>
          <Key onClick={() => pressKey('⌫')}><Delete size={20} /></Key>
          <Key onClick={() => pressKey('0')}>0</Key>
          <Key onClick={() => pressKey('.')}>.</Key>
          <Key onClick={() => pressKey('C')}>C</Key>
          <button
            onClick={() => void save()}
            disabled={editQty === null}
            className="border-l border-line bg-paper text-sm font-semibold hover:bg-primary-50 disabled:opacity-40"
          >
            {saveMutation.isPending ? <Spinner /> : 'OK'}
          </button>
        </div>
      </section>

      {/* ===== Right: products ===== */}
      <section className="flex min-h-0 flex-col bg-white">
        <div className="space-y-3 px-5 pt-4">
          <div className="relative">
            <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-faint" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Mahsulot qidirish"
              className="h-12 w-full rounded-lg bg-[#f1f2f5] pl-11 pr-4 text-sm outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Chip active={view === 'main' && !search} onClick={() => { setView('main'); setCategoryId(null); setSearch(''); }}>Asosiy</Chip>
            <Chip active={view === 'categories' && !search} onClick={() => { setView('categories'); setCategoryId(null); setSearch(''); }}>Kategoriyalar</Chip>
          </div>
          {view === 'categories' && categoryId && !search && (
            <button onClick={() => setCategoryId(null)} className="flex items-center gap-2 text-sm font-semibold text-primary">
              <ArrowLeft size={16} /> {categories.find((c) => c.id === categoryId)?.name ?? 'Kategoriyalar'}
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {productsQuery.isLoading ? (
            <div className="flex justify-center py-16"><Spinner /></div>
          ) : view === 'categories' && !categoryId && !search ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-4">
              {categories.map((c) => {
                const withPhoto = products.find((p) => p.categoryId === c.id && (p.thumbnailUrl || p.imageUrl));
                const img = withPhoto ? assetUrl(withPhoto.thumbnailUrl ?? withPhoto.imageUrl) : null;
                const count = products.filter((p) => p.categoryId === c.id).length;
                return (
                  <button key={c.id} onClick={() => setCategoryId(c.id)} className="text-left active:scale-[0.97]">
                    <div className="aspect-[4/3] overflow-hidden rounded-lg bg-[#eceef2] ring-1 ring-line">
                      {img ? (
                        <img src={img} alt="" className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-ink-faint"><UtensilsCrossed size={38} /></div>
                      )}
                    </div>
                    <p className="mt-1.5 text-base font-semibold">{c.name}</p>
                    <p className="text-xs text-ink-faint">{count} ta</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4">
              {visible.map((p) => {
                const img = assetUrl(p.thumbnailUrl ?? p.imageUrl);
                const inDraft = lines.some((l) => l.productId === p.id);
                return (
                  <button key={p.id} onClick={() => tapProduct(p)} className="group text-left active:scale-[0.97]">
                    <div className={cn('relative aspect-square overflow-hidden rounded-lg bg-[#eceef2] ring-1', inDraft ? 'ring-2 ring-primary' : 'ring-line')}>
                      {img ? (
                        <img src={img} alt="" className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-ink-faint"><UtensilsCrossed size={34} /></div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-6">
                        <span className="text-base font-bold text-white">{num(p.price)}</span>
                        {isMassUnit(p.unit) && <span className="text-xs text-white/80"> / {p.unit === 'KG' ? 'kg' : 'l'}</span>}
                      </div>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-sm font-semibold uppercase leading-tight">{p.name}</p>
                  </button>
                );
              })}
              {visible.length === 0 && <p className="col-span-full py-16 text-center text-sm text-ink-soft">Mahsulot topilmadi</p>}
            </div>
          )}
        </div>
      </section>

      {receipt && <ReceiptModal data={receipt} onClose={() => setReceipt(null)} />}

      <Modal open={metaModal === 'people'} onClose={() => setMetaModal(null)} title="Mehmonlar soni">
        <div className="grid grid-cols-5 gap-2">
          {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => (
            <button key={n} onClick={() => setGuests(n)} className="h-14 rounded-lg bg-[#eceef2] text-lg font-semibold hover:bg-primary hover:text-white">
              {n}
            </button>
          ))}
        </div>
      </Modal>

      <Modal open={metaModal === 'move'} onClose={() => setMetaModal(null)} title="Qaysi xonaga ko‘chirilsin?">
        <div className="grid max-h-[60vh] grid-cols-4 gap-2 overflow-y-auto">
          {rooms
            .filter((r) => r.isActive && !r.activeSession && r.id !== (target.kind === 'room' ? target.roomId : ''))
            .sort((a, b) => (a.zone ?? '').localeCompare(b.zone ?? '') || a.name.localeCompare(b.name, undefined, { numeric: true }))
            .map((r) => (
              <button key={r.id} onClick={() => moveTo(r.id)} className="flex h-16 flex-col items-center justify-center rounded-lg bg-[#d5d7dc] font-bold hover:bg-primary hover:text-white">
                <span className="text-lg">{r.name}</span>
                <span className="text-[10px] font-normal opacity-70">{r.zone ?? ''}</span>
              </button>
            ))}
        </div>
      </Modal>

      <Modal open={closeReason !== null} onClose={() => setCloseReason(null)} title="Qarz bilan yopish">
        <p className="text-sm text-ink-soft">Qarz {formatUzs(outstanding)} qoladi. Sabab audit jurnaliga yoziladi.</p>
        <div className="mt-3">
          <Field label="Sabab">
            <Textarea value={closeReason ?? ''} onChange={(e) => setCloseReason(e.target.value)} placeholder="Masalan: mijoz ertaga to‘laydi" />
          </Field>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setCloseReason(null)}>Bekor</Button>
          <Button variant="danger" disabled={(closeReason ?? '').trim().length < 3} loading={closeMutation.isPending} onClick={() => closeMutation.mutate((closeReason ?? '').trim())}>
            Qarz bilan yopish
          </Button>
        </div>
      </Modal>

    </div>
  );
}

function MenuItem({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button disabled={disabled} onClick={onClick} className="block w-full border-t border-line/60 px-4 py-3 text-left hover:bg-paper disabled:opacity-40">
      {children}
    </button>
  );
}

function Key({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex items-center justify-center border-b border-r border-line font-medium hover:bg-paper active:bg-primary-50">
      {children}
    </button>
  );
}

function ModeKey({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={cn('flex items-center justify-center border-b border-r border-line text-sm font-semibold', active ? 'bg-[#dfe3e9] text-ink' : 'bg-[#f3f4f6] text-ink-soft')}>
      {children}
    </button>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn('h-11 shrink-0 rounded-lg px-5 text-sm font-semibold transition', active ? 'bg-[#243b31] text-white' : 'bg-[#f1f2f5] text-ink hover:bg-[#e6e8ec]')}
    >
      {children}
    </button>
  );
}
