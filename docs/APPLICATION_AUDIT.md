# Application audit and safe fixes

This is the historical audit before removal approval. A1/A2/A3 were subsequently approved and applied; see [the completed removal report](APPROVED_REMOVALS.md) for the current state and final tests.

28 November 2026, Asia/Kathmandu. The application remains local at **http://127.0.0.1:3000**. Nothing was published. No existing module was removed or approved for removal.

## Initial health and inspection

The existing Next.js 15 / React 19 / TypeScript / Tailwind / native SQLite architecture was retained. The initial type check, **380 tests in 33 files**, and actual production build passed. Passing these checks did not detect the filter, overnight setup, timer and monetary-unit defects described below.

The audit inventory covered 247 existing source/script/test/configuration files, 33 page routes, 242 staff/public API registrations and 16 separate platform registrations. Inspection included imports/call dependencies, shared layouts/navigation/styles, API dispatch, authentication/session/tenant resolution, role permissions, settings/environment use, database schema/additive migration code, transaction helpers, existing tests, startup/build scripts and available runtime logs. The route/dependency inventory is saved in [AUDIT_ROUTE_INVENTORY.json](AUDIT_ROUTE_INVENTORY.json). Source listing and dependency inspection are distinct from executing every feature.

The tenant database had **63 tables**, a successful `PRAGMA integrity_check`, no foreign-key violations, and no negative stock. A database copy and source snapshot were captured before fixes. Mutating API tests ran against isolated database copies using the application's real services and transactions. Existing catalogue records were reused where appropriate; additional test transactions/items stayed in those isolated copies. No demonstration values were substituted for real application behavior.

## Findings and resolutions

No Critical issue involving demonstrated current data corruption or an authentication bypass was confirmed. The following reproducible defects were fixed. Severity describes their initial impact; it does not mean every browser interaction has been certified afterward.

### High — malformed query strings silently ignored filters and checkout split mode

- **Files/features:** inventory, executive, Product Mix, recipe costing, supplier orders, waste/counts, host, prep and checkout client pages.
- **Reproduce:** their calls combined an explicit `?` with `qs()`/`rangeQuery()`, which already returns `?`. For example, `inventory??health=out` parses a key named `?health`; the backend's `health` parameter is absent. The same construction affected split-mode selection and modifier-component removal.
- **Expected:** selected health, date/range, party, supplier status, split mode and modifier IDs reach the registered backend parameter unchanged.
- **Actual:** the first parameter fell back to its default; results or mutations could target the wrong selection despite an HTTP 200.
- **Fix:** removed the redundant query delimiter at 14 call sites across nine pages. The query helper and backend contracts remain unchanged.
- **Verification:** initial/final loaded-page requests were captured against real cloned database APIs; final requests contain no double delimiter. Inventory's regression test checks the parsed `health` parameter. Existing order/payment/stock regressions and real HTTP checkout workflows passed. Interactive split selection still needs browser testing.

### High — four-digit auto-submit intercepted six-digit staff PINs

- **File:** `src/app/login/page.tsx`.
- **Reproduce:** enter a six-digit PIN with a pause after its fourth digit. The old code submitted that prefix after 90 ms, regardless of the remaining digits. If the prefix itself was another valid employee's PIN, the wrong employee could be selected.
- **Expected:** the complete PIN explicitly entered by the employee determines their session.
- **Actual:** an incomplete prefix could fail, clear the pad, increment throttling or sign into a different existing account.
- **Fix:** four-digit PINs use the existing Sign in button/Enter; automatic submission happens only at the unambiguous maximum of six digits. Submission no longer occurs as a side effect inside the state updater, avoiding duplicate scheduling under React strict mode.
- **Verification:** production HTTP authentication distinguished a six-digit Cook PIN from a valid four-digit Manager prefix in an isolated copy; role sign-in/logout/re-login checks passed. Actual keypad typing and browser redirects could not be exercised without the browser connection. This limitation is explicit rather than treating backend sign-in as a full UI test.

### High — demo initialization crashed during overnight service

- **File:** `src/db/seed-history.ts`.
- **Reproduce:** initialize an empty demo database at 01:00 Asia/Kathmandu, before the configured 04:00 rollover.
- **Expected:** fourteen closed historical days precede the currently open business day.
- **Actual:** history used the calendar date, attempted to insert the current business date again, and raised `UNIQUE constraint failed: business_days.business_date`.
- **Fix:** anchor historical days to `businessDateNow()`.
- **Verification:** a frozen overnight regression failed before the change and now passes, with one open current day, no duplicate dates and no foreign-key violations. The standard suite passes without the earlier temporary daytime-clock workaround.

### High — live cost figures were 100 times too large and used calendar dates overnight

- **Files:** `src/server/state.ts`, `src/server/reports.ts`.
- **Reproduce:** an item costing 2,500 paisa with two wasted pieces yielded 500,000 rather than 5,000 paisa in live metrics. Sale consumption used the same extra multiplication. After midnight, queries used calendar dates instead of the transaction's recorded business date.
- **Expected:** piece quantity times stored paisa cost, attributed to the recorded business day.
- **Actual:** duplicate conversion inflated waste/consumption/prime cost, with overnight transactions potentially excluded from the active business day's report.
- **Fix:** removed the extra factor of 100; used recorded business dates with a calendar-date fallback for legacy rows.
- **Verification:** a regression first reproduced the 100-fold overstatement, then verified waste of 5,000 and consumption of 7,500 paisa at 01:00. Financial, order and reconciliation tests and real HTTP closing/carryover checks passed.
- **History:** existing saved Z Report payloads and historical payment rows were not recalculated or rewritten.

### Medium — explicitly authorized demo reset failed after a manual adjustment

- **File:** `src/db/demo-opening.ts`.
- **Reproduce:** make a manual stock correction in a disposable demo database, then invoke opening-day preparation with its existing explicit reset authorization.
- **Expected:** transactional activity reset respects foreign keys and removes stale idempotency responses while preserving configured stock.
- **Actual:** `inventory_adjustments.audit_id` still referenced an audit row when `audit_log` was cleared, causing a foreign-key failure; `order_requests` was also omitted from reset activity.
- **Fix:** include adjustment and request activity before audit cleanup, inside the existing transaction. All demo/reset/non-production guards remain.
- **Verification:** reproduced the foreign-key failure first; the regression now passes and verifies both activity tables and foreign keys. **No reset was run against the main local database.**

### Medium — native database failures were exposed as client validation errors

- **File:** `src/server/router.ts`.
- **Reproduce:** a native `node:sqlite` query for a nonexistent table yields an error whose message lacks the literal `SQLITE`, but whose code is `ERR_SQLITE_ERROR`.
- **Expected:** unexpected infrastructure errors are logged and return a generic HTTP 500; explicit validation remains readable.
- **Actual:** the message-based classifier returned HTTP 400 and exposed raw database/schema error text without the unexpected-error log path.
- **Fix:** errors carrying an infrastructure error code take the logged generic error path; explicit `ApiError` statuses and uncoded domain errors retain their existing behavior.
- **Verification:** native SQLite error test changed from 400 to logged 500; readable insufficient-stock validation remains 400. Real fault-injection HTTP checks verified that failed stock-audit and closing-audit inserts return generic 500 and roll back stock/report/request writes atomically. Those deliberately injected errors are expected test log entries, not unresolved runtime incidents.

### Medium — API failures appeared as perpetual loading or empty boards

- **Files/features:** shared `PageLoadError`, inventory, recipes, purchasing, menu, floor builder, operational floor, host, executive, Product Mix, waste/counts, QR codes, expo, prep and station boards.
- **Reproduce:** open a restricted data page with a role lacking its permission, or return a failed API response while the first payload is unavailable.
- **Expected:** the existing API error and a retry action are visible.
- **Actual:** several pages ignored `usePoll().error`, displaying an endless loading message or an apparently empty board.
- **Fix:** show the real error and Retry using existing UI components. API permission checks, shared read access, working page layouts and business operations were retained.
- **Verification:** loaded-page role checks exercise 403 responses; final captured errors were visible in the rendered page. The inventory test explicitly verifies the alert/Retry rather than the loading placeholder. Browser retry clicks are unverified.

### Medium — station timers treated local restaurant timestamps as UTC

- **File:** `src/app/(theatre)/kds/[station]/station-board.tsx`.
- **Reproduce:** at Kathmandu 12:10:42, an order sent at stored local `12:00:00` was parsed as UTC and could show `00:00` until the timezone offset elapsed.
- **Expected:** `10:42` elapsed; explicit offset/UTC timestamps should still work.
- **Actual:** the 05:45 timezone difference distorted elapsed times.
- **Fix:** compare local stamps in restaurant wall-clock space; compare explicitly offset timestamps against actual epoch time.
- **Verification:** a focused regression checks local and UTC timestamps plus missing/invalid timestamp fallback. No order preparation stages were changed.

### Requested Kitchen changes

- `/kitchen` retains the existing order cards, colors, status arrangement, polling/SSE, revisions and Start Cooking / Order Ready actions.
- Managers receive a compact collapsible sidebar using the existing navigation configuration, now shared in `src/domain/navigation.ts`. Links are filtered by the real session capabilities; role identity does not grant administrative permissions. The panel sits in normal layout flow and is expandable above content on smaller screens, rather than overlaying cards.
- Cooks receive no sidebar or management navigation. A clearly labelled Logout button is placed in the header corner. It uses existing session termination and redirect behavior and prevents overlapping logout calls; session errors remain visible.
- Markup tests verify that a restricted Manager sees only permitted links, a Cook has no navigation, all statuses/cards/actions remain, and overflow orders remain visible through the existing scroll strategy. Production HTTP tests independently passed start/ready, stale revisions, simultaneous actions, a single durable server notification and server collect/serve.
- Visual layout, sidebar expansion/navigation clicks and the actual Logout click still need an available browser connection.

## Test results

| Executed check | Result |
|---|---|
| Initial production build | Passed |
| Initial type check and standard automated suite | Passed: 380 tests / 33 files |
| Focused regression reproduction before fixes | Confirmed overnight unique-date failure, demo reset FK failure, SQLite 400 classification and 100-fold cost error |
| Final `npm run typecheck` | Passed |
| Final `npm test` | Passed: **387 tests / 35 files**, normal clock configuration |
| Final `npm run build`, including type validation and standalone postbuild | Passed |
| Isolated development server (`npm run dev`, loopback) | Started and compiled every page route; final HTTP sweep passed |
| Production server startup (main and isolated copy) | Passed |
| Loaded page component/API checks | Passed: **240 render checks**, 30 client pages × 8 roles; effects-based forms remain limited |
| Development HTTP sweep | Passed: 264 page requests, 104 selected API requests, 38 assets |
| Production HTTP sweep | Passed: 264 page requests, 104 selected API requests, 46 assets |
| Role authentication/session checks | Passed sign-in, sign-out cookie expiration and re-login for all eight roles; unauthenticated bootstrap denied |
| Ordering/stock/payment HTTP regression | Passed pieces/packs/mixed stock, concurrent customers, duplicates, failed/unauthorized payments, Cash change/tips, Bank/Online capture and one-time cancellation restoration |
| Kitchen/server HTTP regression | Passed incoming SSE, start/ready from two screens, repeated/stale actions, one notification, pickup/serve, later batches, cancellation and preserved financial/stock state |
| Waste HTTP regression | Passed units, remainder stock, zero filtering, limits, concurrency, duplicates, immutable history, permissions and database checks |
| Manual adjustment HTTP regression | Passed reasons, units, stale values, reservations, duplicates, immutable audit history, permissions and forced audit-failure rollback |
| Reconcile Day HTTP regression | Passed payment-derived income, manual four-way cash/bank entries, persisted drafts, re-login, stale review rejection, concurrent close, rollback, frozen history and actual next-day carryover |
| Main local smoke | Passed read-only business checks: sign-in, bootstrap, 24 page URLs, 15 APIs, notification/navigation bundles |
| Dependency vulnerability scan | `npm audit`: **0 reported vulnerabilities**. Initial sandbox request failed with `EACCES`; rerun with approved registry access succeeded. No dependency versions were changed. |
| Database consistency and historical retention | Passed; details below |
| Browser console/network, screenshots and full interactive page matrix | **Not executed: browser/native access host unavailable** |
| External hardware, live supplier/provider delivery and complete platform-owner CRUD | **Not executed**; no external transactions or messages were sent |

The project intentionally disables ESLint within the Next build; its separate `lint` script is TypeScript checking. Type validation was executed explicitly. The native SQLite experimental warning and Vitest worker performance suggestions remain visible; they were not suppressed or represented as errors. Temporary audit harness issues (a wrong component export selection and a false positive matching Next's embedded 404 fallback text) were corrected, and affected checks rerun; those were not application defects.

## Data preservation and migration result

No schema migration, table/column drop or permission grant was needed. All 63 existing tenant tables remain. Final integrity and foreign-key checks passed with zero negative inventory.

The main local app was used during the audit: its audit trail records water service, receiving, kitchen preparation, service handoff, void and checkout activity. Consequently, current mutable quantities/order state and new rows legitimately differ from the initial backup. They were preserved, not overwritten with the backup or test fixtures. A separate retention check verified that **all original payment rows, the existing saved Z Report, all 39 original inventory movements, original waste rows and the three already closed/voided orders remain unchanged**. The audit does not claim that every live table stayed byte-for-byte unchanged while the application was in use.

Mutating workflow tests and temporary role activation/PIN fixtures were confined to isolated copies under `.runtime`. The main app received only the documented read-only business smoke checks (authentication itself creates its normal audit entries). No reset or destructive cleanup was run on the main restaurant data.

## Files changed in this audit

This list is relative to the source snapshot at audit start, excluding earlier uncommitted work, generated build output, private `.runtime` evidence and audit documentation.

**Existing application files (23):**

- `src/app/(staff)/admin/executive/page.tsx` — range request and API failure display.
- `src/app/(staff)/admin/floorplan/page.tsx` — API failure display.
- `src/app/(staff)/admin/inventory/page.tsx` — filter request and API failure display.
- `src/app/(staff)/admin/menu/page.tsx` — API failure display.
- `src/app/(staff)/admin/pmix/page.tsx` — range request and API failure display.
- `src/app/(staff)/admin/qrcodes/page.tsx` — API failure display.
- `src/app/(staff)/admin/recipes/page.tsx` — query requests and API failure display.
- `src/app/(staff)/admin/vendors/page.tsx` — query requests and API failure display.
- `src/app/(staff)/admin/waste/page.tsx` — query requests and log/count/reconciliation failure display.
- `src/app/(staff)/checkout/[orderId]/checkout-view.tsx` — split-mode query request.
- `src/app/(staff)/floor/page.tsx` — API failure display.
- `src/app/(staff)/host/page.tsx` — party/estimate requests and API failure display.
- `src/app/(theatre)/expo/page.tsx` — API failure display.
- `src/app/(theatre)/kds/[station]/station-board.tsx` — elapsed timer and API failure display.
- `src/app/(theatre)/prep/page.tsx` — station request and API failure display.
- `src/app/kitchen/page.tsx` — role-specific navigation and corner Logout.
- `src/app/login/page.tsx` — complete-PIN submission.
- `src/components/AppShell.tsx` — reuse extracted navigation; original staff shell retained.
- `src/db/demo-opening.ts` — demo-only cleanup dependency ordering.
- `src/db/seed-history.ts` — business-date anchor.
- `src/server/reports.ts` — monetary units and business-date attribution.
- `src/server/router.ts` — logged unexpected error classification.
- `src/server/state.ts` — waste monetary units/business-date attribution.

**New application files (3):** `src/components/KitchenNavigation.tsx`, `src/components/PageLoadError.tsx`, `src/domain/navigation.ts`.

**Tests (4):** updated `tests/inventory-page.test.ts` and `tests/kitchen-display-page.test.ts`; added `tests/audit-regressions.test.ts` and `tests/station-timer.test.ts`.

**Reports (4):** this report, [AUDIT_PAGE_REPORT.md](AUDIT_PAGE_REPORT.md), [AUDIT_REMOVAL_PROPOSAL.md](AUDIT_REMOVAL_PROPOSAL.md), and [AUDIT_ROUTE_INVENTORY.json](AUDIT_ROUTE_INVENTORY.json).

## Remaining work and approval boundary

There are **zero approved module removals and zero application files deleted**. No unused dependency or business functionality was removed. Generated build artifacts were regenerated as part of the normal production build. Further module/unused-code cleanup is intentionally pending your explicit selection in [the removal proposal](AUDIT_REMOVAL_PROPOSAL.md).

All fixed defects passed their stated checks. Complete browser interaction/visual verification remains blocked by the unavailable computer/browser host. This includes Manager navigation/return/Logout clicks, Cook Logout clicks, six-digit keypad entry, browser console/network inspection and every other page's full interactive matrix. Hardware/network/provider integrations and exhaustive CRUD for all retained administration modules were not represented as tested.

After approved removals, the remaining-page regression audit must be repeated, with shared dependencies and historical data preserved. Until approval, recipe costing, supplier purchasing, host/seating, and every other existing module remain installed.
