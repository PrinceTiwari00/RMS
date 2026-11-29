# End-to-end audit — 28 November 2026

The existing Next.js/React/TypeScript/SQLite application and visual design were retained. The requested notification, floor-builder, Kitchen routing and reconciliation changes are implemented. All final automated and HTTP checks listed below passed. **Browser and responsive visual certification is incomplete because the browser/native automation host is unavailable.** The application remains local at http://127.0.0.1:3000; nothing was published.

## Project health and initial findings

- Initial fresh suite: **393 tests in 36 files passed**. Initial clean production build passed.
- Final fresh suite: **420 tests in 38 files passed**. The additional whole-page render audit ran the suite plus one audit case: **421 tests in 39 files passed**, including **192 loaded role/page renders**.
- Final clean production build, standalone startup and normal TypeScript check passed. Dependency audit: **zero reported vulnerabilities**; no dependencies were changed.
- Initial source/page/service/API/schema/session/permission review used the existing audit records and a fresh source/schema/dependency inventory. Current inventory: **27 page routes**, **44 server service files**, **191 staff/public API registrations**, **16 platform registrations**, **63 tenant tables**. See [page and service inventory](END_TO_END_PAGES.md) and [exact machine-readable dependencies](CURRENT_ROUTE_INVENTORY.json).
- SQLite source/tenant snapshots were saved under local `.runtime/e2e-*` before edits. Business tests used isolated copies, including a fresh copy for the final operating-day replay. The restaurant’s live financial days were not closed and test staff were not activated in the live database.

## Confirmed problems and fixes

| Severity | Issue/root cause | Fix | Verification and limits |
| --- | --- | --- | --- |
| High | All confirmed items entered preparation; there was no preparation requirement. | Persist menu `requires_preparation`, snapshot it on order lines, filter KDS and timers, make confirmed direct items ready immediately, alert servers. | Food/drinks/mixed quantities, additional rounds, approval, menu changes, stock deduction, cancellation and real HTTP pickup tested. Actual browser interactions pending. |
| High | Floor table UPDATE omitted its final ID parameter, silently updating nothing. | Bind the table ID; retain transactional updates and clear errors. | Real table movement, section reassignment, capacity, refresh and atomic batch rollback tested. |
| Medium | Builder used pixel coordinates while stored/operational floor coordinates use percentages. | Convert only at the builder boundary, save changed tables only, validate bounds and keep malformed old placements accessible in the unplaced tray. | Round trips, original coordinates, movement persistence and invalid geometry tested. Existing malformed positions were preserved for staff review. |
| Medium | Add Table silently selected the first section. | Minimal form requires explicit existing section, label and capacity; no-section guidance; backend verifies section and normalized duplicate labels under transaction. | Missing/invalid section, invalid capacities/positions, concurrent duplicate labels, multi-section save/reload and permissions tested. |
| Medium | No section delete action; the existing nonempty guard was not transactional with deletion/audit. | Confirm named section; block nonempty sections; provide reassignment selector and section editing; transactionally delete empty section and audit. | Empty/nonempty/active/historical table safety, missing section and injected audit rollback tested. |
| Medium | Notification fixed overlay lived inside a filtered sticky header; nested scrolling and long titles could overflow. | Portal overlays to document body, dynamic viewport height/width limits, fixed header/controls, independent list scrolling, long-word wrapping and outside-click dismissal. | Notification role/read/read-all/tenant tests and actual served bundles passed. Positioning/touch/outside-click/scroll behavior still needs browser verification. |
| Medium | Notification action handlers relied only on React state to suppress repeated clicks. | Immediate ref lock, with backend idempotent read records retained. | Backend duplicate read/permission tests passed; actual double-click interaction pending. |
| Medium | Reconcile review button was disabled for missing counts, stale drafts and earlier open days; errors were transient. | Persistent validation errors, actionable earlier-day link, review-time draft save, request locks, explicit final review/variance/locked-day explanation. | Actual live blockers diagnosed without closing days. Backend close/failure/idempotency/carryover tested; frontend clicks remain pending. |
| Medium | Cash presentation did not make customer versus additional income obvious enough. | Separate opening/customer/additional/expense figures and formula; nine denomination inputs; immediate physical count and clear Matched/Short/Excess labels. | Exact paisa arithmetic, denomination counts, Cash/Bank separation, expenses, variance and saved drafts tested. Narrow-screen CSS checked in source, not a browser. |
| Medium | Customer prep countdown treated restaurant-local sent time as UTC. | Compare timestamps consistently in the restaurant clock; exclude direct items from preparation estimates. | Time-advance regression and zero cooking time for direct items passed. |
| Medium | Ready food quantities could increase without returning extra food to the kitchen. | Require a new line/round for extra already-ready food; prevent quantity changes after collection. | Ready-food rejection, new rounds, direct quantity updates and collection rules tested. |
| Medium | Menu edits allowed negative/unsafe prices and blank names. | Validate trimmed name, safe nonnegative integer price and preparation flag on backend. | Invalid edits rejected without changing the saved item; existing menu/order tests passed. |
| Incomplete | New/custom tables lacked a QR generation action in the UI. | Add Generate missing table codes using existing API; repeated generation reuses an active token transactionally. | Actual concurrent generation returned one active code. Existing/unassigned printed tokens were not reassigned. Printing/clipboard still need browser checks. |
| Cleanup | Station Boards, Expo and Prep duplicated the requested Back of House workflow. | Remove three page routes, their dedicated route module/navigation/shortcuts, unused helpers/types and future demo prep-sheet generation. Preserve shared kitchen counters, roles, reports and archived tables. | 216 retired URL checks across eight roles, no dead links in 20 checked production bundles; Kitchen/FOH/inventory/reports regressions passed. |
| Low | Documentation/error text instructed staff to reopen immutable closed days or use removed Expo pages. | Correct operating guide, final-close warning and error text; label older PDF/implementation evidence as historical. | Text/source review; no financial policy change. |

## Business logic retained

Stock is maintained in base pieces with a separate pack conversion and sale mode. Drafts reserve stock; successful confirmation posts deduction once. Piece/pack links share one balance. Waste and manual corrections retain immutable snapshots and stock movement history. SQLite write transactions, stale-state checks and idempotency records prevent duplicate or negative movements.

Menu routing is snapped onto each order line. Editing a menu item does not reroute existing work. Confirmed direct items appear in Food pickup immediately, with a Direct serve indicator and server alert. Prepared food alone follows Order Received → Start Cooking → Order Ready. A mixed order keeps its original complete item list, stock records, payments and one bill. Later food rounds remain separate preparation batches.

Cash expected = opening Cash + captured Cash customer receipts + additional Cash income − Cash expenses. Bank expected uses the corresponding Bank / Online amounts separately. Actual counts do not change expected balances. All nine counts, including zeros, plus the actual Bank balance are required. Staff review and explicitly acknowledge variances before closing. Closing is transactional, idempotent and final for that business date; actual Cash/Bank closing balances become the next opening balances. Frozen reports remain unchanged.

## Executed tests

| Area | Executed evidence/result |
| --- | --- |
| Unit/service/database regressions | 420/420 passed, 38 files. New floor, coordinate and routing tests plus retained stock, financial, session, tenant, attendance, report and production-security coverage. |
| Loaded page rendering | 192/192 checks passed: 24 client components × eight existing roles, actual copied database API responses. Effects, browser hydration and clicks are not executed by SSR. |
| Development and production route sweeps | Each: 27 pages × eight roles = 216 route checks; 80 selected API checks. No unexpected route 404/5xx or missing checked assets. Expected API 401/403 retained. HTTP shells do not establish authorization. |
| Roles | Manager, shift lead, server, cashier, host, cook, expo and bartender signed in/out/re-signed in on copies. Direct mutation denial, expired/missing session, role revocation and CSRF checks passed. Removed expo/prep grants remain inert; no new access grants. |
| Floor | Sections, rename, explicit table/section choice, duplicate concurrent labels, geometry/capacity persistence, safe deletion, active/historical orders, transaction rollback and QR generation tested through real APIs. |
| Orders and stock | QR visit approval, mixed pieces/packs, repeated submissions/approval, competing stock requests, insufficient/invalid quantities, cancellation restoration once, stock reservations and ledger consistency passed. |
| Kitchen/server | Food-only and mixed routing, direct pickup, two independent API clients, SSE arrivals, simultaneous start/ready, stale revisions, one durable ready alert, follow-up batch, collection race, delivery and cancelled work passed. This is API-session testing, not two visual browser screens. |
| Payments | Cash with change/tips, Bank/Online, failed and unauthorized payments, simultaneous/repeated request IDs, completed-visit retry, captured income separation, cancellation exclusion and Z totals passed. Real external payment-provider settlement is not configured. |
| Waste/corrections | Piece/pack/remainders, zero-stock filtering, invalid/excess waste, reservations, changing conversion, competing screens, duplicate retries, mandatory reasons, immutable audit/history, permission checks and injected audit failure rollback passed. |
| Reconciliation | Opening once; empty/unopened day; Cash/Bank/manual flows; exact denominations/paisa; missing/invalid information; shortage/excess/match; saved counts and re-login; stale review; audit/database failure rollback; concurrent/repeated close; closed-day protection; frozen history; actual next-day carryover passed. |
| Main local deployment | Sign-in/bootstrap, 27 route shells, 13 removed URLs and retained APIs checked read-only except normal authentication audit entries. No test financial/stock mutations on live data. |
| Dependencies/types/build | Registry audit reports 0 vulnerabilities; normal TypeScript and clean production build pass. Native SQLite experimental warnings remain visible. Intentional injected SQLite failures are logged and return controlled 500s; these are not hidden. |

## Database migration and preservation

Only two application columns were added: `menu_items.requires_preparation` and `order_items.requires_preparation`, constrained to 0/1. The existing idempotent migrator records `migration.preparation_routing_v1` in settings. Known sealed water/soft-drink names are classified once; uncertain products keep a preparation default and can be changed in Menu. New demo menu rows use the same classification. Existing configuration is not reclassified on restart.

The migration snapshots existing order routing without rewriting prices or payment history. Only eligible already-sent active direct items may receive ready status; historical closed preparation statuses are retained. No database tables, stock balances, archived suppliers/purchases/recipes/prep data, payments or frozen reports were deleted or reset. Floor geometry remains in its existing percentage storage format.

Live comparison with the pre-change snapshot retained all original **4 payments, 1 frozen Z Report, 45 stock movements, 1 waste record, 1 manual daybook entry and 5 closed/voided orders**; no stock-ledger discrepancies. All 63 tables remain; SQLite integrity is **ok**, foreign-key violations **0**, negative stock records **0**. Ordinary user activity while the local application is running can add audit/QR records; these are preserved rather than overwritten from a test backup.

## Responsive and browser test status

Source fixes target viewport-contained modal/popups, minimum flex sizes, long notification text, denomination input widths, touch-sized controls, scrolling floor workspaces and existing KDS overflow areas. Existing colors, typography, cards and navigation design were retained apart from the requested cleanup.

**Not executed at any of these viewport sizes:** 320×568, 360×800, 375×812, 390×844, 430×932, 768×1024, 820×1180, 1024×768, 1280×720, 1366×768, 1440×900, 1920×1080. Orientation changes also remain untested. Two discovery attempts during this request returned no browsers/apps and reported unavailable browser access host/native pipe. Therefore visual overlap, screenshots, touch, modal/dropdown clicks, keyboard focus, actual notification positioning, print/clipboard, browser console errors and hydration are not certified.

Physical network disconnection/reconnection, tab/browser termination during writes, actual lost-response transport interruption and a physically dropped database connection were not executed. Repeated requests, retained idempotency keys, stale responses and injected database/audit failures were tested instead; they do not establish those physical interruption cases. Real printers, biometric attendance devices, email delivery, external wallets/bank settlement and platform onboarding clicks were not exercised.

SSE uses the existing single-process event infrastructure, with polling fallback. No load/stress benchmark or multi-process event-bus certification was performed. Current functional tests did not justify adding caching or infrastructure.

## Remaining staff actions and limitations

1. Reconcile Day was initially blocked by **26 November 2026 still open** and **four blank denomination counts** on 28 November. Use the earlier-date action and enter actual Cash/Bank figures; these financial decisions were not filled in or closed automatically.
2. Review menu preparation flags for uncertain ready-to-serve products, particularly **Nepal Lager** and **Whisky 60ml**, based on how the restaurant serves them. Current classification has 3 direct items and 41 preparation items. Prepared coffee/lassi/tea/soda/cocktails deliberately retain preparation routing.
3. Existing **P1** has zero size and **T3** lies outside the floor bounds. Both remain selectable in the unplaced tray. Place/resize them in Floor Plan Builder and save; their original database positions were not silently changed.
4. Generate any missing table QR codes from QR Codes and print/test the corresponding stickers. Old unassigned printed codes were preserved and are not silently bound to another table.
5. Complete actual browser/mobile verification before claiming production usability. The checked backend workflows are working; every page still requires browser verification, and external integrations remain subject to their existing configuration limits.

## Files changed in this request

This list is compared with the fresh source snapshot for this request, not the repository’s earlier uncommitted work. No reset/revert was used.

### Added source/test files

- `src/domain/floor-layout.ts`
- `src/domain/preparation.ts`
- `tests/floor-builder.test.ts`
- `tests/floor-layout.test.ts`
- `tests/kitchen-actions.ts`
- `tests/preparation-routing.test.ts`

### Modified source/test files

- `src/app/(staff)/admin/executive/page.tsx`
- `src/app/(staff)/admin/floorplan/page.tsx`
- `src/app/(staff)/admin/menu/page.tsx`
- `src/app/(staff)/admin/qrcodes/page.tsx`
- `src/app/(staff)/floor/page.tsx`
- `src/app/(staff)/overview/page.tsx`
- `src/app/(staff)/service/page.tsx`
- `src/app/(theatre)/layout.tsx`
- `src/components/AppShell.tsx`
- `src/components/NotificationCenter.tsx`
- `src/components/ReconcileDay.tsx`
- `src/components/ui.tsx`
- `src/db/client.ts`
- `src/db/schema.sql`
- `src/db/seed.ts`
- `src/domain/navigation.ts`
- `src/domain/notifications.ts`
- `src/domain/permissions.ts`
- `src/domain/plans.ts`
- `src/domain/reconciliation.ts`
- `src/server/customer.ts`
- `src/server/floor.ts`
- `src/server/kitchen-display.ts`
- `src/server/kitchen.ts`
- `src/server/menu.ts`
- `src/server/notifications.ts`
- `src/server/orders.ts`
- `src/server/routes/customer.ts`
- `src/server/routes/floor.ts`
- `src/server/routes/index.ts`
- `src/server/routes/menu.ts`
- `src/server/service.ts`
- `src/types.ts`
- `tests/domain.test.ts`
- `tests/guest-settlement.test.ts`
- `tests/kitchen-display.test.ts`
- `tests/notifications.test.ts`
- `tests/operations.test.ts`
- `tests/order-stock-payments.test.ts`
- `tests/plans.test.ts`
- `tests/reconciliation-page.test.ts`
- `tests/seed.test.ts`
- `tests/table-visits.test.ts`
- `tests/ticket-handoff.test.ts`
- `tests/workflow-10stages.test.ts`

### Removed exclusive/obsolete files

- `src/app/(theatre)/expo/page.tsx`
- `src/app/(theatre)/kds/[station]/page.tsx`
- `src/app/(theatre)/kds/[station]/station-board.tsx`
- `src/app/(theatre)/prep/page.tsx`
- `src/server/routes/kitchen.ts`
- `tests/station-timer.test.ts`

### Documentation and local evidence

- Updated `README.md`, `docs/KITCHEN_DISPLAY.md` and `docs/CURRENT_ROUTE_INVENTORY.json`.
- Added `docs/END_TO_END_AUDIT.md` and `docs/END_TO_END_PAGES.md`.
- Local, uncommitted test drivers, snapshots and logs live under `.runtime/e2e-*`; they are not application functionality or demo responses. Historical reports remain labelled historical.
