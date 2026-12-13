# PROJECT STATUS

Last updated: 2026-11-15 — Dark-only Mini App with cashier revenue/expense/profit
charts, on top of cashier admin access, all-order visibility, room and
catalog management, product cost snapshots, net-profit KPIs, printable cashier
receipts, the dark customer-menu design and locally bundled product photos. Delivery-address capture (bot location prompt, saved
customer address, Mini App prefill), courier cash collection with cashier
“To‘lov qilindi” handover, and owner-managed employee roles/activation are
implemented on top of Telegram-ID staff authentication, the DELIVERY role,
mandatory customer registration, the remote-ordering workflow, owner
menu/photo management, the redesigned customer Mini App and printable receipts.
Environment-limited artifacts (Android APK, Windows EXE, AppImage) remain
documented only.

## Legend
- ✅ done · 🟡 in progress / partial · ⬜ not started

## Phases

| Phase | Scope | Status |
|---|---|---|
| 1. Repo inspection | Environment & tooling audit | ✅ |
| 2. Architecture & docs | Monorepo skeleton, docs, decision log | ✅ |
| 3. Backend core | NestJS, Prisma schema, migrations, auth, RBAC, seed | ✅ |
| 4. Business workflows | Products, images, rooms/sessions, orders, service fee, delivery, payments | ✅ |
| 5. Kitchen app + realtime | chef-web (now `legacy/`), Socket.IO events, push fallback | ✅ |
| 6. Android app | Expo app: waiter + owner interfaces (now `legacy/`) | ✅ code + bundle; ⬜ APK (no SDK) |
| 7. Cashier desktop | Tauri 2 + React billing UI (now `legacy/`) | ✅ UI + Linux packages; ⬜ Windows EXE (needs Windows) |
| 8. Admin panel | All 15 sections + reports | ✅ |
| 9. Tests & integration | Unit/integration/E2E critical flows | ✅ backend 51/51; manual UI smoke |
| 10. Deliverables | Deployment docs, build instructions | ✅ (limitations documented) |
| 11. Telegram bot | Omni-device staff bot (rooms, orders, kitchen, delivery, stats, alerts) | ✅ code; live run needs `BOT_TOKEN` |
| 12. Customer Mini App | Telegram Mini App self-service (menu, room/delivery orders, notes, receipts, call waiter) + staff screens | ✅ |
| 13. Telegram-ID staff auth | Staff login by verified Telegram identity, owner-assigned IDs, passwordless owner allowlist, bot auto-login | ✅ |
| 14. Delivery role & remote orders | Dedicated DELIVERY role, customer → kitchen → courier workflow, claimable deliveries, delivery-only public orders | ✅ |
| 15. Registration, receipts & UI | Mandatory name/phone registration via Telegram contact, printable receipts, redesigned Mini App, owner menu/photo management | ✅ |
| 16. Location, cash handover & roles | Telegram location address capture + saved address, courier cash collection, cashier handover confirmation, owner role/activation management, passwordless owner login with customer-first screen | ✅ |
| 17. Dark mode everywhere | Telegram-synced light/dark theme with manual toggle; all staff panels, modals, owner/cashier workspaces themed; contrast-audited | ✅ |

Docs: `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`,
`docs/DEPLOYMENT.md`, `docs/TESTING.md`, plus `DECISIONS.md`.

## Verification snapshot (2026-11-15)

- Mini App dark mode contrast-audited with headless Chrome: cashier (all six
  views), waiter, kitchen, delivery, owner (all sections) and every modal pass
  the 3:1 minimum for body text in both themes; theme toggle persistence and
  Telegram `themeChanged` sync verified end-to-end.
- All workspace TypeScript checks and production builds pass.

## Earlier verification snapshot (2026-11-14)

- `npm run test:api` — **51/51 tests pass**, including cashier room/product
  management, debt-close reason auditing, and cost-aware profit reporting.
- All workspace TypeScript checks pass; API, admin-web and Mini App production
  builds pass after cashier, cost, dashboard and receipt changes.

## Earlier verification snapshot (2026-11-13)

- `npm run typecheck` — passes for all 9 workspaces.
- Backend: `cd apps/api && npx vitest run` — **51/51 tests pass**, including
  owner-assigned Telegram IDs, employee password-login rejection, passwordless
  owner login via the Telegram allowlist, verified customer registration and
  delivery-only public ordering, saved delivery location, and courier cash →
  cashier handover.
- Builds: `@ikki-dost/api`, `@ikki-dost/bot`, `@ikki-dost/mini-app` and
  `@ikki-dost/admin-web` all pass.
- Mini App production bundle: JS 256.97 kB (71.87 kB gzip), CSS 34.50 kB
  (6.60 kB gzip).
- API serves the built Mini App at `/` (HTML 200, `/api/health` 200,
  unknown `/api/*` → 404, SPA fallback → 200).
- Live checks against the production host: bot connected to `@ikkidostbot`,
  Mini App at `https://ikkidost.abitcore.uz`, smoke delivery order created and
  cancelled, owner login verified. The 2026-11-13 change set (location, cash
  handover, role management) and the 2026-11-14 passwordless-owner release
  (commit `d8a2c16`) are deployed; `/api/health` is healthy and the owner
  allowlist login returned `201` without any password, while an unknown
  Telegram ID returned `TELEGRAM_NOT_LINKED`.
- DB migrations `20261112120000_telegram_auth_delivery_customers`,
  `20261112180000_enforce_telegram_staff_login` and
  `20261113005418_delivery_cash_handover` are applied in production and seeded
  locally; the API container runs `prisma migrate deploy` on every start.
- Legacy admin-web/chef-web/mobile/cashier-desktop build results from
  2026-11-09 are preserved under `legacy/`.

## Implemented

### Backend (`apps/api`)
- Embedded PostgreSQL bootstrap for dev/tests (`npm run db:start`), Prisma schema
  plus 6 migrations.
- Seed: owner/ofitsiant/oshpaz/kassir/kuryer + `bot` self-service actor, 3 rooms,
  4 categories, all 14 specified products with exact names/prices/units,
  Naqd/Karta methods, service fee 4 000 UZS/person enabled for both order
  types.
- Auth: argon2, JWT access + rotating refresh tokens with family reuse detection,
  login throttling.
- Staff authenticate only through owner-assigned Telegram IDs; the API resolves
  the employee role from the ID and rejects employee username/password logins.
  OWNER is resolved from `OWNER_TELEGRAM_IDS` and also logs in passwordlessly.
  The rollout migration revokes existing non-owner refresh sessions.
  Bot-only routes are protected by the shared `BOT_TOKEN` secret header.
- RBAC enforced server-side on every route
  (OWNER/WAITER/CHEF/CASHIER/DELIVERY).
- Customers register with first/last name and verify their phone by sharing a
  Telegram contact; verified customers only may place remote (delivery) orders.
  `Customer.deliveryAddress` stores the latest location/manual address and is
  prefilled on the next order; `POST /public/orders` refreshes it.
- Delivery cash reconciliation: the courier records collected cash on
  `DELIVERED` (`Delivery.cashCollectedAmount`/`cashCollectedAt`), and
  CASHIER/OWNER confirm receipt with `POST /deliveries/:id/handover`
  (“To‘lov qilindi”), which records a CASH payment, sets `cashHandedOverAt`,
  audits `DELIVERY_CASH_HANDED_OVER` and notifies the courier.
- Owner-managed employee lifecycle: `PATCH /employees/:id` changes role,
  activation, name/phone or Telegram ID; the last active OWNER cannot be
  deactivated.
- Rooms with a single OPEN session enforced by a row lock; multi-order sessions.
- Orders: dine-in and delivery, item-level workflow, status history, cancellation,
  historical price/fee/cost snapshots.
- Delivery workflow with enforced transitions and optional courier assignment;
  DELIVERY staff see their own deliveries plus claimable unassigned ones and may
  only set `OUT_FOR_DELIVERY` / `DELIVERED` (kitchen readiness syncs to READY).
- Payments: full/partial, order- or session-level, idempotency, reversal with
  audit, overpayment rejection, transactional cached totals.
- Room close blocked with debt; owner override requires reason + audit entry.
- Product images: sharp → WebP + thumbnail, MIME/size validation, replace/remove.
- Expenses, reports/dashboard, audit log, notifications, Web Push (VAPID).
- Socket.IO `/rt` with JWT auth, role/user rooms, central `RealtimeService`.

### Admin panel (`apps/admin-web`)
All 15 admin sections for OWNER and CASHIER, auth shell, shared UI kit, toasts,
charts, CSV export, product cost/margin entry, net-profit KPIs and printable
payment receipts.
Production build passes; every route returned 200 in the live preview.

### Legacy chef kitchen app (`legacy/chef-web`)
iPhone-Safari-first kitchen screen, realtime queue, item status updates, Web Push
fallback, PWA manifest/service worker/icon. Production build passes and was
verified end-to-end against the live API.

### Legacy cashier desktop (`legacy/cashier-desktop`)
Two-pane bills, partial/full payments, payment methods, idempotency keys,
reversals, session close with owner override, delivery transitions, 80 mm
printable receipt. Vite build passes. Tauri 2 Linux build produced:
- `src-tauri/target/release/ikki-dost-cashier` (≈11 MB)
- `bundle/deb/Ikki Do'st Kassir_0.1.0_amd64.deb` (≈2.9 MB)
- `bundle/rpm/Ikki Do'st Kassir-0.1.0-1.x86_64.rpm` (≈2.95 MB)

### Legacy mobile app (`legacy/mobile`)
Expo SDK 51 + Expo Router app for OWNER and WAITER:
- SecureStore-persisted auth, automatic access-token refresh and retry.
- Rooms list with live occupancy/balances; room session screen with multi-order
  display, item serving, cancellation with reason, owner close-with-debt override.
- Menu picker with categories/search, decimal KG quantities, live service-fee
  preview based on people count.
- Delivery list/new/detail with workflow progression and phone/address actions.
- Notifications screen, owner dashboard (revenue, expenses, debt, fee, popular
  products, 7-day chart, recent activity).
- Socket.IO realtime invalidation using the canonical `RtEvent` names.
- Android JS bundle export validated; APK not built (no Android SDK).

### Shared packages
`shared-types` (DTOs, enums, realtime events), `validation` (Zod request
schemas), `utils` (integer-UZS money math, service fee, formatting),
`api-client` (typed fetch client with auth + errors), `design-system` (tokens).

### Telegram bot (`apps/bot`)
Multi-role staff bot built with grammY on Node.js/TypeScript:
- Staff login by verified Telegram identity for every role, including the
  owner allowlist; no password is requested. Non-owner password login and
  self-linking are rejected.
- Role-adapted home menu and commands (`/rooms`, `/kitchen`, `/delivery`, `/newdel`, `/dash`, `/me`, `/help`).
- Waiter / Owner room sessions: browse rooms, create dine-in orders with people count and menu categories, mark items as served, close sessions with reason when debt override is needed.
- Kitchen queue for Chefs & Owners: view incoming orders, start preparation (`PREPARING`), mark items `READY`; couriers cannot advance kitchen states.
- Delivery workflow: view active deliveries, claim unassigned ones, advance
  `OUT_FOR_DELIVERY` → `DELIVERED`, and create new deliveries.
- Customer registration and phone verification by Telegram contact sharing;
  `/start` and the customer menu immediately prompt for a delivery location
  (Telegram location, manual text or skip) and save it to the profile.
- Courier cash prompt on `DELIVERED` (defaults to the outstanding amount) and a
  cashier “To‘lov qilindi” handover confirmation, with pending-cash badges in
  the delivery list.
- The bot no longer runs customer order wizards — customers order through the
  Mini App.
- Owner dashboard (`/dash`): real-time summary of today's revenue, collected payments, unpaid debt, expenses, popular dishes.
- Background notification poller with emoji alerts sent directly to staff chat.
- Command menu registered with Telegram; `/newdel` deep link for creating deliveries.

> The legacy admin-web, chef-web, mobile (Expo) and cashier-desktop apps were
> moved to `legacy/`; their original status text is kept there for history.
> The active client set is API + bot + Mini App (+ `admin-web` still present).

### Customer Mini App (`apps/mini-app`)
Telegram Mini App served by the API at `/` (same origin as `/api`), Vite + React
+ Tailwind + lucide-react:
- Modern hero/search/category menu, cart, decimal KG quantities, and live
  service-fee preview (default 4 000 UZS/person).
- Mandatory first-run registration: first/last name plus phone verification
  through Telegram contact sharing; bot `/start` offers Telegram profile names
  for confirmation/editing, and the official name replaces the display name.
- Remote ordering is delivery-only and requires a verified customer; on-site
  guests can call a waiter from the room picker instead of ordering from a
  phone.
- Per-item kitchen notes, delivery details validation, order tracker polling
  every 5 s, and a printable electronic receipt (items, service fee, total).
- Cart prefills the saved `Customer.deliveryAddress` (or the last local address)
  and still allows manual edits or a mapped geolocation link.
- Staff mode: Telegram auto-login for OWNER/WAITER/CHEF/CASHIER/DELIVERY with
  role tabs (rooms, kitchen, delivery, cashier, owner) and owner-assigned IDs.
  There is no extra owner password; OWNER opens on the customer screen and
  enters the owner panel via the “Ega” tab.
- Owner screen: revenue/debt stats, add products, upload/replace dish photos,
  add categories, manage the product list, assign Telegram IDs, change an
  employee's role, activate/deactivate staff, and create
  WAITER/CHEF/CASHIER/DELIVERY employees without needing the separate admin-web.
- Delivery checkout requests device geolocation with user permission and stores
  the resulting map URL with the manually editable delivery address.
- DELIVERY screen: claim unassigned deliveries, advance hand-off status, and
  record the cash collected at the door.
- Cashier screen (OWNER/CASHIER): pending courier handovers with totals,
  customer/courier details and a “To‘lov qilindi” confirmation.
- Public endpoints throttled: orders 20/min, call-waiter 6/min, registration
  10/min.
- Customer receipts and tracking are scoped to the Telegram identity.

### Deployment
- `Dockerfile.deploy` builds api + bot + mini-app; `deploy/ikki-dost/compose.yaml`
  runs api + PostgreSQL, optional `bot` profile.
- nginx terminates TLS for `ikkidost.abitcore.uz` and proxies everything to the
  API, which also serves the Mini App and `/uploads`.


## Known limitations of this environment

- **No Android SDK** → no APK/AAB. The JavaScript bundle is validated by
  `expo export`; build the APK with EAS or Android Studio (see DEPLOYMENT §12).
- **Windows** is required for the cashier `.exe`/`.msi`; Linux builds cannot
  cross-compile Tauri. Linux binary + `.deb` + `.rpm` exist.
- **AppImage** bundling failed while downloading `linuxdeploy-plugin-appimage`
  (network restriction). Retry on an unrestricted machine.
- **No automated browser UI suite** (Playwright/Cypress); frontends were checked
  by production builds and manual smoke tests against the live API.
- **No load testing**; single-node deployment is the target (ADR-008).
- **Telegram runtime config** — production needs `BOT_TOKEN`, `BOT_USERNAME`
  and `TELEGRAM_AUTH_MAX_AGE_SECONDS`; Telegram Mini App auth cannot be
  exercised outside Telegram (the browser shows the menu only).
- **Real SMS OTP is not used** — phone confirmation relies on Telegram contact
  sharing, which requires the Mini App/bot to run inside Telegram.
- Docker deploy files are provided and lint-reviewed, but no Docker daemon is
  available here, so the image was not built in this environment.

## Next steps for the owner

1. Change the seeded owner password and create real staff accounts, assigning
   each employee's Telegram ID in the owner panel.
2. Upload real product images and confirm prices/units with the 14 products.
3. Configure rooms and the service fee policy.
4. Deploy per `docs/DEPLOYMENT.md`; enable HTTPS, backups, VAPID push.
5. Set `BOT_TOKEN`, `BOT_USERNAME` and `TELEGRAM_AUTH_MAX_AGE_SECONDS` in the
   deploy `.env`, restart API + bot, and roll out the new migration.
6. Register the Mini App URL via `/setmenubutton` on `@BotFather`.
7. Build/sign the Android APK and the Windows cashier installer on suitable
   machines, then run the manual QA checklist in `docs/TESTING.md`.

## Staff-only ordering (ADR-030)
- Bot, Mini App and API no longer accept customer orders or waiter calls.
- Mini App order flow is staff-only for OWNER, WAITER and CASHIER, with exact kg/liter quantities.
- API e2e: 52/52 passing. Typecheck and Mini App build pass.
- Remaining: Windows cashier `.exe` (Tauri app in `legacy/cashier-desktop` needs a rebuild and a Windows build machine).

## Windows cashier build (2026-11-16)
- `legacy/cashier-desktop` (Tauri 2) builds on GitHub Actions `windows-latest` via `.github/workflows/cashier-windows.yml`.
- Produces `ikki-dost-cashier.exe` (8.6 MB) and `Ikki Do'st Kassir_0.1.0_x64_en-US.msi` (2.9 MB); artifact `ikki-dost-kassir-windows` on run 43877447520.
- NSIS bundling fails (NSIS 3.13 issue), so bundle target is `msi`.
- Production CORS allows `http://tauri.localhost`, `https://tauri.localhost`, `tauri://localhost`.
- Not yet runtime-tested on Windows; installer is unsigned (SmartScreen warning).

## Desktop cashier order entry (ADR-031)
- New «Saboy» tab: cashier records phone/home delivery orders (name, phone, address, items).
- «Yangi buyurtma» creates room (dine-in) orders; existing room sessions are reused.
- Shared product picker with decimal kg/litre quantities; service fee preview.
- Verified in headless Chrome against local API: saboy order with 1.82 kg -> 81 900 so'm line, room order created on an open session.
- Remaining: rebuild Windows artifact from this commit and test the installer on a Windows machine.

## Cashier: add items to an existing order
- «Qo'shish» on a room order (session) and on a Saboy/delivery order opens the product picker in append mode.
- Verified against local API: saboy 87 900 -> 111 900 so'm after adding 2 l Fanta; room order updated too.
- Service fee is not recalculated when appending (order fee stays as snapshotted at creation).

## Bot payments and cashier desktop 0.2.0 (2026-11-20, ADR-032)
- **Bot — payments:** OWNER/CASHIER see «💰 To‘lov qabul qilish» on room bills and
  delivery orders with a balance; full payment per method (Naqd/Karta) or a typed
  partial amount. Each attempt sends a fresh idempotency key; the API's overpayment
  rejection protects against double taps.
- **Bot — cashier role:** CASHIER can take room orders, create deliveries, open
  `/dash`, and close a session with debt by giving a reason (same as the API rule).
- **Bot — fixes:** the chef note typed in the order wizard was ignored (now saved);
  «✍️ Aniq miqdor yozish» accepts exact kg/litre amounts such as `1,82`; the
  «Manzilni qo‘lda yozish» / «O‘tkazib yuborish» reply buttons were saved as the
  delivery address (now handled, reply keyboard removed); receipt shows «Xodim».
- **Bot — structure:** `createBot()` lives in `apps/bot/src/bot.ts`, so the bot can be
  driven with fake Telegram updates. Verified against a local API: cashier
  Telegram-ID login, partial 20 000 + full card payment, 1.82 kg order with chef
  note, new delivery via the manual-address button, cashier dashboard.
- **Cashier desktop 0.2.0:** «Kuryer» tab lists couriers' collected cash with a
  «To‘lov qilindi» confirmation (also shown on the delivery bill); header shows
  today's cash/card/total; payment lists no longer freeze at app start (session
  payments come from the session detail, saboy payments from the order's day);
  the working day rolls over at midnight; queries refetch after a token refresh;
  CASHIER can close a session with debt by giving a reason; readable Uzbek date.
  Verified in headless Chrome against the local API.
- **CI:** the Windows cashier workflow also runs on `claude/**` branches and on
  `package-lock.json` changes. The installer is still unsigned and not yet
  runtime-tested on a real Windows machine.

## Cashier desktop 0.3.0 — login-free POS terminal (2026-11-20, ADR-033)
- **No login/password:** the app connects itself through `POST /api/auth/kiosk` as the
  dedicated CASHIER account `kassa` (created on first use, random password, cannot
  use the password login). Server switch `CASHIER_KIOSK=on`; optional shared key
  `CASHIER_KIOSK_KEY` (sent as `x-kiosk-key`, embedded at build time from the GitHub
  secret of the same name). Deactivating «Kassa» in the owner panel stops the terminal.
  Expired sessions reconnect automatically.
- **POS layout:** top bar with Zal / Saboy / Bugun, today's cash/card/total and a clock.
  Zal = room tiles (free/busy, total, debt, time open). Opening a room shows the menu
  (category chips, search, large product tiles) next to a ticket panel: sent items,
  unsent draft with −/+ and a keypad for exact kg/litre, people count for a new bill,
  chef note, totals, «Oshxonaga yuborish», «To‘lov», «Chek», «Yopish».
- **Payment dialog:** Naqd/Karta buttons, keypad amount (defaults to the full debt),
  «Mijoz berdi» with change (qaytim), quick banknotes, and «To‘lovdan keyin xonani
  yopish» for a full room payment. Unsent items are sent before paying.
- **Saboy:** tiles for today's/unpaid phone orders and «Yangi saboy» (name, phone,
  address on the ticket); status advance and cancel (only while unpaid).
- **Bugun:** today's totals by method and every payment with reversal (reason required).
- Removed: login screen, «Kuryer» tab, the separate Yetkazish list.
- Verified in headless Chrome against the local API: kiosk auto-connect, 2 × Табака +
  1.82 kg Оқ балиқ sent to the kitchen, cash payment of 225 900 with 500 000 given
  (change 274 100 shown), room auto-closed; new saboy auto-sent and
  paid by card; API tests 55/55 (kiosk refused when off, key enforced, stops when
  `kassa` is deactivated).

## Bot in the same POS flow as the desktop till (2026-11-21, ADR-034)
- Home: «🏠 Zal», «📞 Saboy», «➕ Yangi saboy»; OWNER/CASHIER also «💵 Bugungi kassa»
  (`/bugun`: cash/card/total and the last 10 payments) and «📊 Hisobot».
- Zal: room tiles two per row (🟢 free, 🟡 debt, ✅ paid). A room opens as a ticket:
  every item of the bill summed per product, service fee, total/paid/debt, and
  «➕ Mahsulot qo‘shish», «💰 To‘lov», «🧾 Chek», «🔒 Yopish».
- Adding to an open bill appends to its open order (no people question, no second
  service fee); categories/products are two per row; cart → confirm with optional
  «✍️ Izoh» → «📤 Oshxonaga yuborish» → back to the room.
- Payment: per method «to‘liq» or «Mijoz berdi / qaytim» (cash above the balance pays
  the balance and shows the change) / «Qisman»; after a full room payment
  «🔒 Xonani yopish» closes the room in one tap.
- Verified with fake Telegram updates against the local API: append «Чой» with a note
  to Xona 1, cash 500 000 for 228 900 → change 271 100, room closed, /bugun totals.

## Simpler wording (2026-11-22)
- «Zal» renamed back to «Xonalar» in the bot and the desktop till; «Bugun» → «Bugungi kassa».
- Bot texts simplified for staff: colour legend spelled out, «Taom qo‘shish»,
  «Tanlab bo‘ldim», «Oshpazga izoh»; payment buttons show the amount
  («💵 Naqd: 7 000») with «boshqa summa» for less/more money; cash listed first.

## Cashier desktop 0.3.1 (2026-11-22)
- «Bugungi kassa»: kirim, sof foyda (kirim − xarajat − tannarx), xarajat, to‘lanmagan
  qarz, naqd/karta, buyurtmalar, xizmat haqi; 7 kunlik kirim/xarajat/foyda grafigi,
  bugungi soatlik kirim, eng ko‘p sotilgan taomlar (data: `GET /reports/dashboard`).
- Receipt printing now uses a hidden iframe with a standalone 80 mm page; printing
  the whole app made the Windows WebView2 print preview hang (seen on the cashier PC).
  Not yet re-tested on the real printer.

## Automatic deploy + Xprinter receipt (2026-11-22)
- `.github/workflows/deploy.yml` + `deploy/ikki-dost/remote-deploy.sh`: push → SSH →
  DB dump, code sync from the commit tarball, rebuild api + bot, health check,
  automatic rollback. Needs `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` secrets
  (skips with a warning until they exist). See DEPLOYMENT §16.
- Receipt page fitted to Xprinter 80 mm (72 mm printable): bold monospace, no page
  margins, wider quantity column. Checked as an 80 mm PDF render; not yet printed on
  the real printer.

## Till redesign, no kitchen, take-away saboy (2026-11-22, ADR-035)
- **Desktop cashier:** light POS layout. Rooms are square tiles (grey = free, dark =
  busy with the waiter's name and total); a free room asks «Mehmon» 1–20 first.
  Order screen: left — ticket table (Nom / Narx / Miqdor / Summa), summary bar
  (Buyurtma summasi, Xizmat to‘lovi, Jami to‘lov), keypad with «Miqdor» / «Mehmon»
  modes and a large «To‘lov»; right — search, category chips, photo product grid.
  Payment page: Jami to‘lov / Qaytim, cash field with «Aniq summa», quick
  +50 000 / +100 000 / +200 000, cashless methods (mixed payments supported),
  «Chekni chop etish» toggle, «Tasdiqlash». A fully paid room closes automatically.
- **Saboy = take-away:** no customer name/phone/address anywhere (desktop, bot, Mini
  App). API stores «Saboy» / «—» defaults; a full payment completes a saboy order
  (delivery marked DELIVERED) — no courier steps needed.
- **No kitchen role:** CHEF removed from the Mini App role picker and the owner’s
  tabs; bot kitchen menu/command removed; wording «oshxonaga yuborish» → «Saqlash».
- `RoomSessionSummaryDto.openedByName` (first order’s creator) for the room tiles.
- API tests 56/56; typecheck and builds pass; desktop flow verified in headless
  Chrome (3 guests → 1.82 kg + 2 pcs → 300 000 cash → change 66 100 → room closed;
  saboy created and paid without details); bot saboy flow checked with fake updates.

## Silent receipt printing (2026-11-22)
- Desktop cashier prints receipts straight to the receipt printer without the
  Windows print dialog: the receipt is drawn on a canvas, converted to a 1-bit
  bitmap and sent to Rust (`print_receipt_raster`), which wraps it in ESC/POS
  `GS v 0` raster bands + cut and writes it as a RAW spooler job (Windows
  `winspool`; CUPS `lp -o raw` on Linux). Any alphabet prints (Cyrillic Қ Ғ Ў Ҳ).
- Header «🖨» opens printer settings: printer list (`list_printers`), 80/58 mm,
  «Sinov cheki». Without a saved choice an Xprinter/POS-named printer (or the
  Windows default) is picked automatically. Browser builds fall back to the dialog.
- Verified: Rust unit tests for the ESC/POS job; Windows code compiled with
  `cargo check --target x86_64-pc-windows-gnu`; bitmap rendering checked as an image.
  Not yet printed on the real Xprinter.
- Distribution: only a portable Windows `.exe` is built now
  (`tauri build --no-bundle`, artifact `ikki-dost-kassa-exe` →
  `IkkiDost-Kassa-<version>.exe`); the MSI and the Linux AppImage workflow were
  removed. The exe needs the WebView2 runtime (preinstalled on Windows 10/11).

## Cashier 0.5.0 — fixes from the first day at the till (2026-12-04)
- **Every tap is saved at once** (till behaviour): tapping a product adds it to the
  room/saboy bill on the server immediately; the keypad edits the selected line and
  commits after a short pause; the bin removes a line (new `DELETE
  /orders/:id/items/:itemId`, kept as CANCELLED; removing the last line cancels the
  empty order). Before, items stayed in an unsaved draft and were lost when staff
  switched screens with the top tabs — reported as "can't add to a room/saboy".
- **Add rooms from the till:** «Xona qo‘shish» tile (name prefilled with the next number).
- **Named saboy:** «Yangi saboy» asks for a name on the PC (prefilled «Saboy N»);
  tiles and the ticket show it.
- **Printing through the Windows driver (default):** the receipt bitmap is drawn with
  GDI on the selected printer, silently — the same path other till apps use. ESC/POS
  RAW stays as an alternative in 🖨 settings («Usul»). Print errors now show in a dialog.
- API tests 57/57; Windows code cross-checked with `cargo check --target
  x86_64-pc-windows-gnu`; desktop flows verified in headless Chrome. Printing is
  still unverified on the real Xprinter.

## Cashier 0.6.0 — faster deletes, no portions (2026-12-05)
- Food is sold by weight: migration `20261205090000_no_portion_unit` turns PORTION
  products into KG (tea → PIECE); seed and Mini App product forms no longer offer
  «Porsiya». Old order items keep their snapshot unit.
- One-tap deletes on the till (with a quick confirm, no reason): bill/saboy
  «Chekni o‘chirish» in the ⋯ menu (cancels unpaid orders, frees the room), 🗑 on
  saboy tiles, «Xona o‘chirish» mode on the rooms screen (hides free rooms; a removed
  name can be added back). API: cancel reason optional; rooms with an open bill
  cannot be removed; re-adding a removed room name revives it.
- Note: line delete (`DELETE /orders/:id/items/:itemId`, 0.5.0) needs this API on the
  server — it reaches production when `main` is pushed (auto-deploy).
- API tests 57/57; flows verified in headless Chrome against the local API.

## Cashier 0.7.0 — till-style operations (2026-12-06)
- **Filial (zones):** `Room.zone` (migration `20261206100000_room_zone`, default
  «Xonalar»). Top-left dropdown lists filials with busy counts plus «SABOYLAR»;
  «Filial qo‘shish»; new rooms go into the current filial. Rooms sort 1, 2, … 10.
- **Ordering:** «Asosiy / Kategoriyalar» on the right; categories as photo tiles.
  Tapped food appears instantly (pending row) and the screen updates from each API
  answer; one light refetch when idle. «C» only clears the typed number.
- **⋯ menu:** Chekni o‘chirish, Chekni tozalash, Mehmonlar sonini o‘zgartirish,
  Stolni o‘zgartirish (move bill to a free room), Xizmat to‘lovini olib tashlash,
  Xonani yopish. API `PATCH /orders/:id/meta` {numberOfPeople, removeServiceFee, roomId}.
- **☰ Funksiyalar:** Kunni yopish (day report on the receipt printer), Smenadagi
  daromad, Summa chiqarish (expense), Sotish tarixi (reprint), Ovqatlar va
  kategoriyalar (add/edit food, price, kg/dona/litr, photo, hide; add categories such
  as «Xizmatlar»), Chek printeri, Sinxronizatsiya.
- **Telegram bot retired:** deploy removes the `ikki-dost-bot` container.
- API tests 57/57; flows verified in headless Chrome against the local API.

## Room names per filial (2026-12-06, cashier 0.7.4)
- Migration `20261206120000_room_name_per_zone`: unique (zone, name) instead of a
  global unique name — «1» may exist in Xonalar and in Tashqari. The till suggests
  the next number within the current filial and shows «Filial · Xona» in the ticket.
- API tests 58/58.

## Till 0.9.0 — SQLite, no server (2026-12-13, ADR-038)
- PostgreSQL, Node and the API are gone from the cashier app. Data is one SQLite file; all till logic is in `legacy/cashier-desktop/src/lib/localApi.ts` (same rules as `apps/api`).
- Exe ~15 MB (was ~110 MB), no first-run unpacking. Old 0.8.x `server-*` folders are deleted on start.
- Checked: browser flow on sql.js (room → 2 guests → items → payment with exact cash → room closed → report 18 000 = 6 000 + 4 000 + 8 000 fee; saboy paid; room added; history); real Linux binary creates and seeds `ikkidost.db`. Windows CI starts the exe and waits for the database file.

## Till 0.8.2 — Windows start fix (2026-12-13)
- 0.8.1 showed "Failed to fetch" on Windows: the built-in database did not start. PostgreSQL is now created with `initdb --encoding=UTF8 --locale=C` (Windows has no C.UTF-8) and started/stopped with `pg_ctl` (works when the app runs as administrator and stops cleanly).
- The start screen never stops retrying, shows the stage ("fayllar tayyorlanmoqda" on first run) and, on failure, the end of `server.log`.
- Unpacking runs in a background thread so the window does not freeze.
- 0.8.3: a login remembered from an older version no longer skips the start screen; the till opens only after the built-in server answered in this run.
- 0.8.4: lighter for low-end PCs (Celeron N2920, 4 GB): PostgreSQL shared_buffers 32MB, max_connections 20, synchronous_commit off; Prisma pool 4; Node heap capped at 256 MB; Swagger off (DISABLE_SWAGGER=1). Server RAM ~290 → ~200 MB.
- 0.8.5: only one copy runs (tauri-plugin-single-instance: opening the exe again focuses the open window); a launcher left over from an earlier run is stopped via data/launcher.pid.
- 0.8.6: start screen waits as long as the first start needs (slow PCs) and fails only on a real error or if the launcher exits; log box scrolls to the newest lines and shows the error line; PostgreSQL tools print English messages (Windows code page garbled Russian ones); initdb --no-sync; header Wi-Fi icon removed (the till is offline).
- CI starts the local database + API on the Windows runner before building (smoke test).

## Single-file till 0.8.1 (2026-12-13, ADR-037)
- Windows: one `IkkiDost-Kassa-<v>.exe` (CI artifact `ikki-dost-kassa-windows`), no folder next to it. The server (Node + PostgreSQL + API) is built into the exe and unpacked on first launch.
- Linux: `local-server/linux-appimage.sh` makes a plain AppImage with the same embedded server.
- Verified on Linux as a normal user: first launch ready in 12 s (unpack + DB), next launches in ~1 s; upgrading 0.8.0 → 0.8.1 keeps data and removes the old server folder; PostgreSQL stops when the app closes.

## Offline till 0.8.0 — no server, no internet (2026-12-08, ADR-036)
- The production server was wiped by an unrelated cleanup on the VPS (containers,
  database volume, backups, nginx, certificate). The owner decided to run the
  teahouse fully offline on the cashier PC.
- The desktop app now starts its own **embedded PostgreSQL + the API** on
  127.0.0.1 (`legacy/cashier-desktop/local-server/launcher.cjs`, spawned and stopped
  by `src-tauri/src/local_server.rs`). Data: `%APPDATA%\uz.ikkidost.cashier\data`
  (Linux `~/.local/share/uz.ikkidost.cashier/data`). First run creates the database,
  applies the SQL migrations (`_local_migrations` table) and seeds the menu/rooms.
  Closing the app stops PostgreSQL cleanly.
- Packing: `local-server/build.mjs` (API bundle, seed, Prisma client, production
  node_modules for this OS, Node runtime, foreign prebuilds pruned) →
  `src-tauri/server/`. Windows CI ships `IkkiDost-Kassa-<v>.zip` (exe + `server/`);
  Linux uses `local-server/linux-appimage.sh` (AppImage repacked with the server).
- Server auto-deploy is switched to manual; the Telegram bot and VPS are not used.
- Verified: fresh start as a normal Linux user (database ready in ~10 s), restart
  keeps data, clean PostgreSQL stop on exit, order → payment → report in the UI.
  No backups by the owner's choice (data is lost if the PC fails).
