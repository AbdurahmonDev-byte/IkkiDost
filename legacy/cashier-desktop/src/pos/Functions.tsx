import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Camera,
  History,
  KeyRound,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  TrendingUp,
  UtensilsCrossed,
  Wallet,
} from 'lucide-react';
import type { CategoryDto, MeasurementUnit, OrderDto, ProductDto } from '@ikki-dost/shared-types';
import { api, assetUrl } from '../lib/api';
import { formatTime, formatUzs } from '../lib/format';
import { Button, Field, Input, Modal, Select, Spinner, cn } from '../ui';
import { printReceipt } from './Receipt';
import { todayTotals } from './Screens';

export type FunctionAction = 'income' | 'expense' | 'history' | 'menu' | 'sync' | 'close-day' | 'printer';

/** «Funksiyalar» grid opened from the ☰ button. */
export function FunctionsModal({ open, onClose, onAction }: { open: boolean; onClose: () => void; onAction: (a: FunctionAction) => void }) {
  const tiles: Array<{ id: FunctionAction; label: string; icon: React.ReactNode; tone?: 'primary' | 'dark' }> = [
    { id: 'close-day', label: 'Kunni yopish', icon: <KeyRound size={28} />, tone: 'dark' },
    { id: 'income', label: 'Smenadagi daromad', icon: <TrendingUp size={28} />, tone: 'primary' },
    { id: 'expense', label: 'Summa chiqarish', icon: <Wallet size={26} /> },
    { id: 'history', label: 'Sotish tarixi', icon: <History size={26} /> },
    { id: 'menu', label: 'Ovqatlar va kategoriyalar', icon: <UtensilsCrossed size={26} /> },
    { id: 'printer', label: 'Chek printeri', icon: <Printer size={26} /> },
    { id: 'sync', label: 'Sinxronizatsiya', icon: <RefreshCw size={26} /> },
  ];
  return (
    <Modal open={open} onClose={onClose} title="Funksiyalar" xl>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-line md:grid-cols-4">
        {tiles.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              onClose();
              onAction(t.id);
            }}
            className={cn(
              'flex h-32 flex-col items-center justify-center gap-3 text-sm font-semibold',
              t.tone === 'primary' ? 'bg-primary text-white' : t.tone === 'dark' ? 'bg-[#243b31] text-white' : 'bg-white text-ink hover:bg-paper',
              (t.tone === 'primary' || t.tone === 'dark') && 'md:col-span-2',
            )}
          >
            <span className={t.tone ? '' : 'text-primary'}>{t.icon}</span>
            {t.label}
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** «Summa chiqarish»: money taken out of the till, recorded as an expense. */
export function ExpenseModal({ open, onClose, notify }: { open: boolean; onClose: () => void; notify: (m: string) => void }) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const n = Number(amount.replace(/\D/g, ''));
    if (!(n > 0)) return;
    setBusy(true);
    try {
      await api.createExpense({ title: title.trim() || 'Kassadan chiqarildi', amount: n });
      notify(`Chiqarildi: ${formatUzs(n)}`);
      setAmount('');
      setTitle('');
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onClose();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Saqlab bo‘lmadi');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Summa chiqarish">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <Field label="Summa (so‘m)">
          <Input autoFocus inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d ]/g, ''))} className="h-14 text-2xl font-bold" placeholder="0" />
        </Field>
        <Field label="Nima uchun">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Masalan: go‘sht, gaz, ish haqi" className="h-12" />
        </Field>
        <div className="flex flex-wrap gap-2">
          {['Go‘sht', 'Non', 'Gaz', 'Ish haqi', 'Boshqa'].map((t) => (
            <button key={t} type="button" onClick={() => setTitle(t)} className="h-10 rounded-lg bg-paper px-3 text-sm ring-1 ring-line hover:bg-primary-50">
              {t}
            </button>
          ))}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>Bekor</Button>
          <Button type="submit" loading={busy} disabled={!(Number(amount.replace(/\D/g, '')) > 0)}>Saqlash</Button>
        </div>
      </form>
    </Modal>
  );
}

/** «Kunni yopish»: today's totals on screen and on the receipt printer. */
export async function printDayReport(notify: (m: string) => void) {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  try {
    const [payments, dash] = await Promise.all([api.payments({ from }), api.dashboard()]);
    const t = todayTotals(payments);
    const total = t.cash + t.card + t.other;
    await printReceipt({
      heading: 'KUN HISOBOTI',
      subheading: now.toLocaleDateString('ru-RU'),
      details: `Naqd: ${formatUzs(t.cash)} · Karta: ${formatUzs(t.card)}${t.other ? ` · Boshqa: ${formatUzs(t.other)}` : ''} · Xarajat: ${formatUzs(dash.todayExpenses)} · Sof foyda: ${formatUzs(dash.todayProfit)} · Qarz: ${formatUzs(dash.unpaidOutstanding)} · To‘lovlar: ${t.count} ta`,
      orders: [],
      total,
      paid: total,
      outstanding: 0,
      payments: payments.filter((p) => !p.reversedAt),
    });
    notify(`Kun hisoboti chiqarildi: ${formatUzs(total)}`);
  } catch (e) {
    window.alert(`Hisobotni chiqarib bo‘lmadi: ${e instanceof Error ? e.message : e}`);
  }
}

/** «Sotish tarixi»: today's finished and open bills with a reprint button. */
export function HistoryScreen({ onBack }: { onBack: () => void }) {
  const ordersQuery = useQuery({ queryKey: ['orders-history'], queryFn: () => api.orders() });
  const today = new Date().toDateString();
  const list = (ordersQuery.data ?? [])
    .filter((o) => new Date(o.createdAt).toDateString() === today && o.status !== 'CANCELLED')
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const reprint = (o: OrderDto) =>
    void printReceipt({
      heading: o.type === 'DINE_IN' ? o.roomName ?? 'Xona' : o.delivery?.customerName ?? 'Saboy',
      subheading: `#${o.orderNumber}`,
      orders: [o],
      total: o.totalAmount,
      paid: o.paidAmount,
      outstanding: o.outstandingAmount,
      payments: [],
    }).catch((e) => window.alert(`Chek chiqmadi: ${e instanceof Error ? e.message : e}`));
  return (
    <div className="h-full overflow-y-auto bg-white p-4">
      <BackTitle onBack={onBack} title="Sotish tarixi (bugun)" />
      {ordersQuery.isLoading ? (
        <div className="flex justify-center py-10"><Spinner /></div>
      ) : (
        <div className="overflow-hidden rounded-xl ring-1 ring-line">
          {list.length === 0 && <p className="py-12 text-center text-sm text-ink-soft">Bugun hali sotuv yo‘q</p>}
          {list.map((o) => (
            <div key={o.id} className="flex items-center gap-4 border-b border-line/70 px-4 py-3 last:border-0">
              <span className="w-12 text-sm text-ink-soft">{formatTime(o.createdAt)}</span>
              <span className="w-16 text-sm text-ink-faint">#{o.orderNumber}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">
                {o.type === 'DINE_IN' ? o.roomName : o.delivery?.customerName ?? 'Saboy'}
                <span className="ml-2 text-xs font-normal text-ink-faint">{o.items.filter((i) => i.status !== 'CANCELLED').length} xil · {o.createdByName}</span>
              </span>
              <span className="w-28 text-right font-bold">{formatUzs(o.totalAmount)}</span>
              <span className={cn('w-24 text-right text-xs font-semibold', o.outstandingAmount > 0 ? 'text-red-600' : 'text-emerald-700')}>
                {o.outstandingAmount > 0 ? 'To‘lanmagan' : 'To‘langan'}
              </span>
              <Button size="sm" variant="secondary" onClick={() => reprint(o)}><Printer size={14} /> Chek</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const UNITS: Array<{ id: MeasurementUnit; label: string }> = [
  { id: 'KG', label: 'kg' },
  { id: 'PIECE', label: 'dona' },
  { id: 'LITER', label: 'litr' },
];

/** «Ovqatlar va kategoriyalar»: add/edit food, prices, photos, hide items, add categories (e.g. Xizmatlar). */
export function MenuScreen({ onBack, notify }: { onBack: () => void; notify: (m: string) => void }) {
  const qc = useQueryClient();
  const productsQuery = useQuery({ queryKey: ['products-all'], queryFn: () => api.products() });
  const categoriesQuery = useQuery({ queryKey: ['categories'], queryFn: () => api.categories() });
  const categories = categoriesQuery.data ?? [];
  const [catId, setCatId] = useState<string | null>(null);
  const [edit, setEdit] = useState<ProductDto | 'new' | null>(null);
  const [newCat, setNewCat] = useState(false);
  const activeCat = catId ?? categories[0]?.id ?? null;
  const products = useMemo(
    () => (productsQuery.data ?? []).filter((p) => p.categoryId === activeCat && p.status !== 'ARCHIVED').sort((a, b) => a.name.localeCompare(b.name)),
    [productsQuery.data, activeCat],
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['products'] });
    void qc.invalidateQueries({ queryKey: ['products-all'] });
    void qc.invalidateQueries({ queryKey: ['categories'] });
  };

  return (
    <div className="flex h-full min-h-0 bg-white">
      <aside className="w-64 shrink-0 overflow-y-auto border-r border-line p-3">
        <BackTitle onBack={onBack} title="Menyu" />
        <div className="space-y-1">
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setCatId(c.id)}
              className={cn('flex h-12 w-full items-center rounded-lg px-3 text-left text-sm font-semibold', activeCat === c.id ? 'bg-[#243b31] text-white' : 'hover:bg-paper')}
            >
              {c.name}
            </button>
          ))}
        </div>
        <Button variant="secondary" className="mt-3 w-full" onClick={() => setNewCat(true)}>
          <Plus size={16} /> Kategoriya (masalan Xizmatlar)
        </Button>
      </aside>
      <section className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between">
          <p className="text-lg font-bold">{categories.find((c) => c.id === activeCat)?.name ?? ''}</p>
          <Button disabled={!activeCat} onClick={() => setEdit('new')}><Plus size={16} /> Ovqat qo‘shish</Button>
        </div>
        {productsQuery.isLoading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4">
            {products.map((p) => {
              const img = assetUrl(p.thumbnailUrl ?? p.imageUrl);
              return (
                <button key={p.id} onClick={() => setEdit(p)} className={cn('text-left', p.status !== 'ACTIVE' && 'opacity-50')}>
                  <div className="relative aspect-square overflow-hidden rounded-lg bg-[#eceef2] ring-1 ring-line">
                    {img ? <img src={img} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-ink-faint"><UtensilsCrossed size={30} /></div>}
                    <span className="absolute right-1.5 top-1.5 rounded-full bg-white/90 p-1.5 text-ink"><Pencil size={14} /></span>
                    {p.status !== 'ACTIVE' && <span className="absolute left-1.5 top-1.5 rounded bg-red-600 px-1.5 text-[11px] font-bold text-white">Yashirin</span>}
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-sm font-semibold">{p.name}</p>
                  <p className="text-xs text-ink-soft">{formatUzs(p.price)}{p.unit === 'KG' ? ' / kg' : p.unit === 'LITER' ? ' / l' : ''}</p>
                </button>
              );
            })}
            {products.length === 0 && <p className="col-span-full py-12 text-center text-sm text-ink-soft">Bu kategoriyada ovqat yo‘q</p>}
          </div>
        )}
      </section>

      {edit && (
        <ProductForm
          product={edit === 'new' ? null : edit}
          categories={categories}
          defaultCategoryId={activeCat ?? ''}
          onClose={() => setEdit(null)}
          onSaved={(m) => {
            notify(m);
            refresh();
            setEdit(null);
          }}
          notify={notify}
        />
      )}
      <CategoryForm
        open={newCat}
        onClose={() => setNewCat(false)}
        onSaved={(c) => {
          notify(`Kategoriya qo‘shildi: ${c.name}`);
          refresh();
          setCatId(c.id);
          setNewCat(false);
        }}
        notify={notify}
      />
    </div>
  );
}

function ProductForm({
  product,
  categories,
  defaultCategoryId,
  onClose,
  onSaved,
  notify,
}: {
  product: ProductDto | null;
  categories: CategoryDto[];
  defaultCategoryId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
  notify: (m: string) => void;
}) {
  const [name, setName] = useState(product?.name ?? '');
  const [price, setPrice] = useState(product ? String(product.price) : '');
  const [cost, setCost] = useState(product?.costPrice ? String(product.costPrice) : '');
  const [unit, setUnit] = useState<MeasurementUnit>(product?.unit && product.unit !== 'PORTION' ? product.unit : 'KG');
  const [categoryId, setCategoryId] = useState(product?.categoryId ?? defaultCategoryId);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const priceN = Number(price.replace(/\D/g, ''));
  const costN = Number(cost.replace(/\D/g, '')) || 0;
  const valid = name.trim().length > 0 && priceN > 0 && !!categoryId;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const saved = product
        ? await api.updateProduct(product.id, { name: name.trim(), price: priceN, costPrice: costN, unit, categoryId })
        : await api.createProduct({ name: name.trim(), price: priceN, costPrice: costN, unit, categoryId });
      if (photo) {
        const fd = new FormData();
        fd.append('image', photo);
        await api.uploadProductImage(saved.id, fd);
      }
      onSaved(product ? `Saqlandi: ${saved.name}` : `Qo‘shildi: ${saved.name}`);
    } catch (e) {
      window.alert(`Saqlab bo‘lmadi: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(false);
    }
  };
  const toggleHidden = async () => {
    if (!product) return;
    setBusy(true);
    try {
      const hide = product.status === 'ACTIVE';
      await api.updateProduct(product.id, { status: hide ? 'DISABLED' : 'ACTIVE' });
      onSaved(hide ? `Yashirildi: ${product.name}` : `Qaytarildi: ${product.name}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Saqlab bo‘lmadi');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={product ? 'Ovqatni tahrirlash' : 'Yangi ovqat'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <Field label="Nomi">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} className="h-12" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Sotish narxi (so‘m)">
            <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d ]/g, ''))} className="h-12 text-lg font-bold" />
          </Field>
          <Field label="Tannarx / sof narx (so‘m)" hint={priceN > 0 && costN > 0 ? `Foyda: ${formatUzs(priceN - costN)}` : 'Foydani hisoblash uchun'}>
            <Input inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d ]/g, ''))} className="h-12 text-lg" />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3">
          <Field label="Kategoriya">
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="h-12">
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="O‘lchov">
          <div className="grid grid-cols-3 gap-2">
            {UNITS.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => setUnit(u.id)}
                className={cn('h-11 rounded-lg text-sm font-semibold ring-1', unit === u.id ? 'bg-primary text-white ring-primary' : 'bg-white ring-line')}
              >
                {u.label}
              </button>
            ))}
          </div>
        </Field>
        <div className="flex items-center gap-3">
          <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          <Button type="button" variant="secondary" onClick={() => file.current?.click()}><Camera size={16} /> Rasm</Button>
          <span className="truncate text-xs text-ink-soft">{photo ? photo.name : product?.imageUrl ? 'Rasm bor' : 'Rasm yo‘q'}</span>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
          {product ? (
            <Button type="button" variant="secondary" onClick={() => void toggleHidden()} disabled={busy} className={product.status === 'ACTIVE' ? 'text-red-600' : ''}>
              {product.status === 'ACTIVE' ? 'Menyudan yashirish' : 'Menyuga qaytarish'}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Bekor</Button>
            <Button type="submit" loading={busy} disabled={!valid}>Saqlash</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function CategoryForm({ open, onClose, onSaved, notify }: { open: boolean; onClose: () => void; onSaved: (c: CategoryDto) => void; notify: (m: string) => void }) {
  const [name, setName] = useState('Xizmatlar');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Yangi kategoriya">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setBusy(true);
          try {
            onSaved(await api.createCategory({ name: name.trim(), sortOrder: 0 }));
            setName('');
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Saqlab bo‘lmadi');
          } finally {
            setBusy(false);
          }
        }}
        className="space-y-3"
      >
        <Field label="Nomi">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} className="h-12" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Bekor</Button>
          <Button type="submit" loading={busy} disabled={!name.trim()}>Saqlash</Button>
        </div>
      </form>
    </Modal>
  );
}

function BackTitle({ onBack, title }: { onBack: () => void; title: string }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <button onClick={onBack} className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-paper" title="Orqaga">
        <ArrowLeft size={20} />
      </button>
      <p className="text-lg font-bold">{title}</p>
    </div>
  );
}
