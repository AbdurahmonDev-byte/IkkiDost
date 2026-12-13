import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, BarChart3, ChevronDown, History, Loader2, Menu, Plus, RefreshCw, WifiOff } from 'lucide-react';
import { PrinterSettingsModal } from './pos/PrinterSettings';
import { ExpenseModal, FunctionsModal, HistoryScreen, MenuScreen, printDayReport } from './pos/Functions';
import type { PaymentDto } from '@ikki-dost/shared-types';
import { KIOSK_USERNAME, TOKENS_REFRESHED, api, kioskLogin, useAuth } from './lib/api';
import { useRealtime } from './lib/realtime';
import { formatLongDate, formatUzs } from './lib/format';
import { OrderScreen, type OrderTarget } from './pos/OrderScreen';
import { HallScreen, NamePrompt, SaboyScreen, TodayScreen, todayTotals } from './pos/Screens';
import { Button, cn } from './ui';

type Screen =
  | { kind: 'hall' }
  | { kind: 'saboy' }
  | { kind: 'today' }
  | { kind: 'history' }
  | { kind: 'menu' }
  | { kind: 'order'; target: OrderTarget; from: 'hall' | 'saboy' };

const ZONE_KEY = 'ikki-zone';
const SABOY_ZONE = '__saboy__';

type ServerStatus = { stage: string; log: string };
type TauriInternals = { invoke: <T>(cmd: string) => Promise<T> };

/** Stage of the built-in server (desktop app only). */
async function serverStatus(): Promise<ServerStatus | null> {
  const t = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!t) return null;
  try {
    return await t.invoke<ServerStatus>('server_status');
  } catch {
    return null;
  }
}

/** No login screen: the terminal connects itself as the `kassa` account. */
export default function App() {
  const user = useAuth((s) => s.user);
  const [attempts, setAttempts] = useState(0);
  const [lastError, setLastError] = useState('');
  const [status, setStatus] = useState<ServerStatus | null>(null);
  // A login remembered from an earlier run does not mean the built-in server is
  // up yet: open the till only after it answered in this run.
  const [connected, setConnected] = useState(false);
  const ready = connected && !!user && user.username === KIOSK_USERNAME;

  // Sessions from the old login screen are replaced by the kiosk account.
  useEffect(() => {
    if (user && user.username !== KIOSK_USERNAME) useAuth.getState().clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep trying every 2 s until the local server answers — never give up.
  useEffect(() => {
    if (ready) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        await kioskLogin();
        setConnected(true);
        return;
      } catch (e) {
        setLastError(e instanceof Error ? e.message : String(e));
        setAttempts((n) => n + 1);
        setStatus(await serverStatus());
      }
      if (!stop) setTimeout(() => void tick(), 2_000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [ready]);

  if (ready) return <Pos />;

  const stage = status?.stage ?? '';
  const log = status?.log ?? '';
  // Only a real error counts as failure: on slow PCs the first start can take minutes.
  const failed = stage.startsWith('error') || /\[local\] FAILED/.test(log);
  const errorLine = log.split('\n').find((l) => /FAILED|failed|Error:/.test(l)) ?? '';
  const slow = !failed && attempts > 45;
  const label =
    stage === 'unpacking'
      ? 'Birinchi ochilish: dastur fayllari tayyorlanmoqda… (1–3 daqiqa)'
      : 'Kassa ishga tushmoqda…';

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary text-white">
        <Banknote size={30} />
      </div>
      <p className="text-xl font-bold">Ikki Do‘st — Kassa</p>
      <p className="text-xs text-ink-soft">Internet kerak emas — hammasi shu kompyuterda ishlaydi.</p>
      {failed ? (
        <>
          <p className="flex items-center gap-2 text-sm text-red-600">
            <WifiOff size={16} /> Kassa bazasi ishga tushmadi{stage.startsWith('error') ? `: ${stage.slice(7)}` : ''}
          </p>
          <p className="max-w-md text-xs text-ink-soft">
            Dasturni yopib qayta oching. Takrorlansa, quyidagi yozuvni rasmga olib yuboring. ({lastError})
          </p>
          {errorLine && <p className="max-w-3xl break-all text-sm font-semibold text-red-700">{errorLine}</p>}
          {log && <LogBox log={log} />}
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-sm text-ink-soft">
            <Loader2 size={16} className="animate-spin" /> {label}
          </p>
          {slow && (
            <>
              <p className="text-xs text-ink-soft">Bu kompyuterda birinchi ochilish bir necha daqiqa olishi mumkin — dasturni yopmang.</p>
              {log && <LogBox log={log} />}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Server log, always scrolled to its newest lines. */
function LogBox({ log }: { log: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [log]);
  return (
    <pre ref={ref} className="max-h-64 w-full max-w-3xl overflow-auto whitespace-pre-wrap rounded-lg bg-gray-900 p-3 text-left text-[11px] text-gray-100">
      {log}
    </pre>
  );
}

function startOfDay(date = new Date()): string {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).toISOString();
}

function Pos() {
  const qc = useQueryClient();
  const [screen, setScreen] = useState<Screen>({ kind: 'hall' });
  const [notice, setNotice] = useState<string | null>(null);
  const [printerOpen, setPrinterOpen] = useState(false);
  const [functionsOpen, setFunctionsOpen] = useState(false);
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [zoneMenu, setZoneMenu] = useState(false);
  const [zone, setZoneState] = useState<string>(() => {
    try {
      return localStorage.getItem(ZONE_KEY) || 'Xonalar';
    } catch {
      return 'Xonalar';
    }
  });
  const setZone = (z: string) => {
    setZoneState(z);
    try {
      localStorage.setItem(ZONE_KEY, z);
    } catch {
      // per-session only
    }
  };
  const [now, setNow] = useState(() => new Date());

  const notify = useCallback((m: string) => {
    setNotice(m);
    setTimeout(() => setNotice((cur) => (cur === m ? null : cur)), 4000);
  }, []);

  const refetchAll = useCallback(() => void qc.invalidateQueries(), [qc]);
  // Speed: realtime events only refresh bills and rooms, at most twice a second.
  const rtTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onRealtime = useCallback(() => {
    if (rtTimer.current) return;
    rtTimer.current = setTimeout(() => {
      rtTimer.current = null;
      for (const key of ['rooms', 'orders', 'session', 'order']) void qc.invalidateQueries({ queryKey: [key] });
    }, 500);
  }, [qc]);
  const { connected } = useRealtime(onRealtime);
  useEffect(() => {
    window.addEventListener(TOKENS_REFRESHED, refetchAll);
    return () => window.removeEventListener(TOKENS_REFRESHED, refetchAll);
  }, [refetchAll]);

  // Clock + midnight rollover of the working day.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const dayStart = startOfDay(now);

  const roomsQuery = useQuery({ queryKey: ['rooms'], queryFn: () => api.rooms(), refetchInterval: 15_000 });
  // Only saboy orders are needed here (lighter than every order).
  const ordersQuery = useQuery({ queryKey: ['orders'], queryFn: () => api.orders({ type: 'DELIVERY' }), refetchInterval: 30_000 });
  const methodsQuery = useQuery({ queryKey: ['payment-methods'], queryFn: () => api.paymentMethods(), staleTime: 10 * 60_000 });
  const paymentsQuery = useQuery({
    queryKey: ['payments-today', dayStart],
    queryFn: () => api.payments({ from: dayStart }),
    refetchInterval: 20_000,
  });
  const totals = useMemo(() => todayTotals(paymentsQuery.data ?? []), [paymentsQuery.data]);

  const reverseMutation = useMutation({
    mutationFn: (v: { payment: PaymentDto; reason: string }) => api.reversePayment(v.payment.id, { reason: v.reason }),
    onSuccess: () => {
      notify('To‘lov qaytarildi');
      refetchAll();
    },
    onError: (e) => notify(e instanceof Error ? e.message : 'Qaytarib bo‘lmadi'),
  });

  const rooms = roomsQuery.data ?? [];
  const busyRooms = rooms.filter((r) => r.isActive && r.activeSession).length;
  const openSaboy = (ordersQuery.data ?? []).filter(
    (o) => o.type === 'DELIVERY' && o.status !== 'CANCELLED' && o.outstandingAmount > 0,
  ).length;
  const zones = Array.from(new Set(rooms.filter((r) => r.isActive).map((r) => r.zone || 'Xonalar'))).sort((a, b) =>
    a === 'Xonalar' ? -1 : b === 'Xonalar' ? 1 : a.localeCompare(b),
  );
  if (!zones.includes('Xonalar')) zones.unshift('Xonalar');
  const busyIn = (z: string) => rooms.filter((r) => r.isActive && (r.zone || 'Xonalar') === z && r.activeSession).length;
  const isSaboyView = screen.kind === 'saboy' || (screen.kind === 'order' && screen.from === 'saboy');
  const zoneLabel = isSaboyView ? 'SABOYLAR' : zone.toUpperCase();
  const openZone = (z: string) => {
    setZoneMenu(false);
    if (z === SABOY_ZONE) return setScreen({ kind: 'saboy' });
    setZone(z);
    setScreen({ kind: 'hall' });
  };
  const [zonePrompt, setZonePrompt] = useState(false);
  const addZone = () => {
    setZoneMenu(false);
    setZonePrompt(true);
  };
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  return (
    <div className="flex h-full flex-col">
      <header className="relative flex h-16 shrink-0 items-center gap-1 border-b border-line bg-white px-4">
        <div className="relative">
          <button
            onClick={() => setZoneMenu((v) => !v)}
            className="flex h-11 items-center gap-2 rounded-lg px-4 text-base font-bold tracking-wide hover:bg-paper"
          >
            {zoneLabel} <ChevronDown size={18} />
          </button>
          {zoneMenu && (
            <div className="absolute left-0 top-12 z-30 w-72 overflow-hidden rounded-lg bg-white shadow-xl ring-1 ring-line">
              {zones.map((z) => (
                <button key={z} onClick={() => openZone(z)} className={cn('flex h-14 w-full items-center justify-between border-b border-line/60 px-4 text-left hover:bg-paper', !isSaboyView && z === zone && 'bg-paper font-semibold')}>
                  <span>{z}</span>
                  {busyIn(z) > 0 && <span className="flex items-center gap-1.5 text-sm font-semibold">{busyIn(z)} <span className="h-2 w-2 rounded-full bg-emerald-500" /></span>}
                </button>
              ))}
              <button onClick={() => openZone(SABOY_ZONE)} className={cn('flex h-14 w-full items-center justify-between border-b border-line/60 px-4 text-left hover:bg-paper', isSaboyView && 'bg-paper font-semibold')}>
                <span>SABOYLAR</span>
                {openSaboy > 0 && <span className="flex items-center gap-1.5 text-sm font-semibold">{openSaboy} <span className="h-2 w-2 rounded-full bg-emerald-500" /></span>}
              </button>
              <button onClick={addZone} className="flex h-12 w-full items-center gap-2 px-4 text-left text-sm text-primary hover:bg-paper">
                <Plus size={16} /> Filial qo‘shish
              </button>
            </div>
          )}
        </div>

        <button
          onClick={() => setScreen({ kind: 'today' })}
          className={cn(
            'flex h-11 items-center gap-2 rounded-lg px-4 text-base font-bold tracking-wide',
            screen.kind === 'today' ? 'bg-[#243b31] text-white' : 'hover:bg-paper',
          )}
        >
          <BarChart3 size={18} /> HISOBOT
        </button>
        <button
          onClick={() => setScreen({ kind: 'history' })}
          className={cn(
            'flex h-11 items-center gap-2 rounded-lg px-4 text-base font-bold tracking-wide',
            screen.kind === 'history' ? 'bg-[#243b31] text-white' : 'hover:bg-paper',
          )}
        >
          <History size={18} /> TARIX
        </button>

        <div className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-white"><Banknote size={18} /></div>
          <span className="text-lg font-extrabold tracking-wide text-primary">IKKI DO‘ST</span>
        </div>

        <div className="ml-auto flex items-center gap-4">
          <span className="hidden text-sm font-semibold xl:inline" title="Bugun kassaga tushgan pul">{formatUzs(totals.cash + totals.card + totals.other)}</span>
          <button onClick={refetchAll} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-soft hover:bg-paper" title="Yangilash">
            <RefreshCw size={19} />
          </button>
          <div className="border-l border-line pl-4 text-right leading-tight">
            <p className="text-base font-bold">{time}</p>
            <p className="text-[11px] text-ink-faint">{formatLongDate(now)}</p>
          </div>
          <button onClick={() => setFunctionsOpen(true)} className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-white hover:bg-primary-700" title="Funksiyalar">
            <Menu size={22} />
          </button>
        </div>
      </header>

      {notice && <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900">{notice}</div>}

      <main className="min-h-0 flex-1">
        {screen.kind === 'hall' && (
          <HallScreen
            zone={zone}
            rooms={rooms}
            loading={roomsQuery.isLoading}
            onOpen={(roomId, people) => setScreen({ kind: 'order', target: { kind: 'room', roomId, people }, from: 'hall' })}
            onRemoveRoom={async (room) => {
              try {
                await api.updateRoom(room.id, { isActive: false });
                notify(`«${room.name}» o‘chirildi`);
              } catch (e) {
                notify(e instanceof Error ? e.message : 'Xonani o‘chirib bo‘lmadi');
              }
              void qc.invalidateQueries({ queryKey: ['rooms'] });
            }}
            onAddRoom={async (name) => {
              try {
                await api.createRoom({ name, zone });
                notify(`Xona qo‘shildi: ${name}`);
                await qc.invalidateQueries({ queryKey: ['rooms'] });
              } catch (e) {
                notify(e instanceof Error ? e.message : 'Xona qo‘shib bo‘lmadi');
                throw e;
              }
            }}
          />
        )}
        {screen.kind === 'saboy' && (
          <SaboyScreen
            orders={ordersQuery.data ?? []}
            loading={ordersQuery.isLoading}
            onOpen={(orderId) => setScreen({ kind: 'order', target: { kind: 'saboy', orderId }, from: 'saboy' })}
            onNew={(name) => setScreen({ kind: 'order', target: { kind: 'saboy', orderId: null, name }, from: 'saboy' })}
            onDelete={async (order) => {
              try {
                await api.cancelOrder(order.id, { reason: 'Kassada o‘chirildi' });
                notify('Saboy o‘chirildi');
              } catch (e) {
                notify(e instanceof Error ? e.message : 'O‘chirib bo‘lmadi');
              }
              void qc.invalidateQueries({ queryKey: ['orders'] });
            }}
          />
        )}
        {screen.kind === 'today' && (
          <TodayScreen
            payments={paymentsQuery.data ?? []}
            loading={paymentsQuery.isLoading}
            reversing={reverseMutation.isPending}
            onReverse={(payment, reason) => reverseMutation.mutate({ payment, reason })}
          />
        )}
        {screen.kind === 'history' && <HistoryScreen onBack={() => setScreen({ kind: 'hall' })} />}
        {screen.kind === 'menu' && <MenuScreen onBack={() => setScreen({ kind: 'hall' })} notify={notify} />}
        {screen.kind === 'order' && (
          <OrderScreen
            target={screen.target}
            rooms={rooms}
            methods={methodsQuery.data ?? []}
            notify={notify}
            onBack={() => setScreen({ kind: screen.from })}
            onTargetChange={(target) => setScreen({ ...screen, target })}
          />
        )}
      </main>
      <PrinterSettingsModal open={printerOpen} onClose={() => setPrinterOpen(false)} notify={notify} />
      <FunctionsModal
        open={functionsOpen}
        onClose={() => setFunctionsOpen(false)}
        onAction={(a) => {
          if (a === 'income') setScreen({ kind: 'today' });
          else if (a === 'expense') setExpenseOpen(true);
          else if (a === 'history') setScreen({ kind: 'history' });
          else if (a === 'menu') setScreen({ kind: 'menu' });
          else if (a === 'printer') setPrinterOpen(true);
          else if (a === 'sync') {
            refetchAll();
            notify('Ma’lumotlar yangilandi');
          } else if (a === 'close-day') {
            if (window.confirm('Kun hisoboti chop etilsinmi?')) void printDayReport(notify);
          }
        }}
      />
      <ExpenseModal open={expenseOpen} onClose={() => setExpenseOpen(false)} notify={notify} />
      <NamePrompt
        open={zonePrompt}
        title="Yangi filial"
        label="Filial nomi (masalan: Tashqari, Bog‘ ichi)"
        initial=""
        onCancel={() => setZonePrompt(false)}
        onSave={(name) => {
          setZonePrompt(false);
          setZone(name);
          setScreen({ kind: 'hall' });
          notify(`«${name}» filiali ochildi — xonalarini qo‘shing`);
        }}
      />
    </div>
  );
}

function NavButton({ active, onClick, icon, label, badge }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: number }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex h-11 items-center gap-2 rounded-lg px-4 text-sm font-bold tracking-wide transition active:scale-95',
        active ? 'bg-[#243b31] text-white' : 'text-ink hover:bg-paper',
      )}
    >
      {icon} {label}
      {badge ? (
        <span className={cn('rounded-full px-2 text-xs', active ? 'bg-white/20' : 'bg-paper')}>{badge}</span>
      ) : null}
    </button>
  );
}
