# Approved module removals — 28 November 2026

The user's “all of this” reply approved **A1 Recipe Costing, A2 Vendors/Supplier Purchase Orders and A3 host-only reservations, waitlist and seating controls**, following the explicit three-item approval question. Those removals are complete. Section B candidates and the separately scoped floor-plan builder were not included.

The application remains local at **http://127.0.0.1:3000**. Its existing stack and design system are retained. No publication, database table drop, schema migration, historical-record purge or dependency upgrade was performed.

## Removed functionality

- Recipe costing page, navigation, dedicated APIs, component/BOM editing and ingredient-cost recalculation. Sellable-item costs and stored historical dish costs remain available to retained menu/reporting code; unlinked historical costs are no longer recalculated from recipes.
- Vendor and supplier purchase-order pages, APIs, service/controller code, EDI/PDF helpers, supplier form fields/search labels/links, supplier-only integration controls and purchasing dashboard counters. **Regular Add Stock and all customer order APIs remain.**
- Host Stand page, waitlist/reservation APIs and service code, manual seating/server-assignment dialog, automatic table suggestions, direct manual seating/status endpoints and booking navigation. QR visit authorization, customer table orders, service/water requests, clean/release operations, physical layout/label configuration and order destinations remain.
- Retired-only test cases for EDI documents and PO receipt were removed. Their mixed test files retain inventory, order, security and financial coverage. New retirement/history tests replace the retired feature assertions.
- New demo databases no longer generate vendors, supplier orders, recipe components, waitlists or reservations. Existing databases are not reseeded or reset.

**Three page routes removed:** `/admin/recipes`, `/admin/vendors`, `/host`.

**Eight dedicated source files deleted:**

- `src/app/(staff)/admin/recipes/page.tsx`
- `src/app/(staff)/admin/vendors/page.tsx`
- `src/app/(staff)/host/page.tsx`
- `src/domain/edi.ts`
- `src/server/hosting.ts`
- `src/server/purchasing.ts`
- `src/server/routes/host.ts`
- `src/server/routes/purchasing.ts`

## Permissions and shared dependencies

The active permission catalogue, templates and navigation no longer contain `admin.recipes`, `admin.purchasing` or `host.waitlist`. Persisted legacy grant rows are retained but inert, filtered from both effective sessions and role-management responses. Wildcards expand only to active capabilities. No role received additional access.

The existing `host.seat` key is deliberately retained as a compatibility key for **QR visit approval and table service/cleanup**. Its visible description was updated; it no longer has a seating endpoint. Removing this shared key would otherwise revoke working QR/service access from existing employees. Existing staff accounts and role identities were preserved.

Retained pages include `/floor`, `/admin/floorplan`, `/kitchen`, POS/checkout, QR ordering, service pickup, stock/waste/adjustments, Reconcile Day, staff/attendance/settings and all other section B modules. Manager kitchen navigation automatically loses the three retired destinations through the existing shared navigation configuration; the Cook interface remains unchanged from its requested Logout addition.

## Database preservation

All **63 existing tenant tables** remain, including compatibility schema and migrations. No database migration was necessary. Historical vendor/order/recipe/booking tables are retained as archived data, not exposed as active modules. Legacy supplier settings and environment configuration were not deleted; secrets retain their existing masking.

Every original row in each of these archived tables was verified byte-for-byte against the before-removal snapshot:

| Archived table | Records retained | Comparison |
|---|---:|---|
| `vendors` | 5 | Unchanged |
| `purchase_orders` | 8 | Unchanged |
| `po_items` | 21 | Unchanged |
| `po_transmissions` | 3 | Unchanged |
| `recipes` | 144 | Unchanged |
| `waitlist_parties` | 0 | Unchanged |
| `reservations` | 0 | Unchanged |
| `guest_alerts` | 0 | Unchanged |

The main database passed integrity and foreign-key checks with **zero negative stock**. All three original payment rows, the existing saved Z Report, all 43 original inventory movements, original waste records and all four previously closed/voided orders remained unchanged. Live stock agrees with its movement ledger. The main app was used during the work: its normal reconciliation draft/manual entry, settings, permission, inventory metadata and authentication activity was preserved. The report does not claim every mutable live table remained identical to the starting snapshot.

Source and SQLite backups and comparison evidence are retained in ignored `.runtime/removal-*` files. Mutating test fixtures and temporary staff PIN/role activation were confined to disposable copies.

## Additional confirmed defects fixed safely

- **Historical menu deletion:** a sold item could reach DELETE despite a closed receipt reference, producing a foreign-key HTTP 500. The transactional guard now returns readable validation and preserves both the item and receipt. An unused item with archived recipe references is likewise protected rather than deleting archive rows.
- **Historical table deletion:** the layout builder checked only live tickets. Historical references could cause foreign-key failures, while some cascading relationships risked deleting customer history. The transaction now rejects deletion of a table with order, visit, service, booking/review or quiz history, retaining its QR references and allowing label/layout edits instead. No customer or archived history was cleared to make deletion succeed.
- **Retired permission counts:** role-management responses now filter inert legacy grants, so old supplier/recipe/host permissions do not remain in visible grant counts.
- **Test database isolation:** parallel tests had shared the default control database, causing real locking failures and hidden dependence on prior schema creation. Each test file now owns a migrated control database and isolated default data paths. Existing fixtures can override those paths. No concurrency check was disabled, and tests no longer rely on the user's default control database.

## Final executed validation

| Check | Result |
|---|---|
| Standard automated suite | **393 passed, 36 files** |
| `npm run typecheck` | Passed |
| Fresh production build and standalone startup | Passed |
| Development startup and retained-page compilation | Passed in a separate workspace using isolated data |
| Loaded React/API role matrix | **216 render checks passed**: 27 client pages × 8 roles; effect-based forms retain the earlier report's limitations |
| Retained production page/API sweep | **240 page requests, 80 API requests and 43 static assets passed** |
| Retained development page/API sweep | **240 page requests, 80 API requests and 35 static assets passed** |
| Retired pages and direct API access | **136 checks passed across 8 roles**, all removed paths returned 404 |
| Dead-link checks | No retired page links/labels in 20 checked production bundles |
| Session/role checks | Eight-role sign-in, sign-out/re-login and expected API restrictions passed; retired grants are absent from role responses |
| Customer order and payment HTTP regression | Passed piece/pack/mixed stock, duplicates, simultaneous orders, failed/unauthorized payments, Cash/change/tips, Bank/Online and cancellation restoration |
| Kitchen/server HTTP regression | Passed incoming SSE, two preparation actions, stale/duplicate clicks, two-screen conflicts, one durable alert, collect/serve, later batches, cancellation and unchanged stock/payment state during kitchen actions |
| Waste HTTP regression | Passed quantities/units, zero-stock filtering, oversell protection, concurrent changes, duplicates, immutable history and permissions |
| Adjustment HTTP regression | Passed reasons/units, stale values, reserved pieces, concurrency, audit history and actual audit-failure rollback |
| Reconcile Day HTTP regression | Passed real payment-derived income, manual cash/bank flows, persisted count drafts, re-login, stale-review rejection, concurrent closing, fault rollback, immutable reports and next-day actual carryover |
| Main historical retention and SQLite checks | Passed as described above |
| Browser interactive/visual/console/network tests | **Not executed: browser access host and native connection remain unavailable** |

The earlier audit's dependency scan reported zero vulnerabilities. Dependencies were not changed during these removals, and the scan was not unnecessarily repeated.

The initial expanded tests exposed shared-control-database locks and missing test-schema setup; both were corrected. A reused HTTP smoke fixture also assumed many preconfigured QR tables, whereas the copied current restaurant has three custom tables and no attached active QR codes. Final workflow tests created sufficient real table/QR fixtures **only in the disposable copy using the retained builder and QR APIs**, then exercised the real application workflows. No main restaurant records were reset or replaced to make tests pass.

## Current configuration and verification limits

The main restaurant's current custom tables still need fresh QR codes attached. Old printed codes were not silently reassigned to different tables. This setup condition predates the removals; the main configuration was preserved. The QR workflow itself passed against properly configured test tables in the isolated copy.

No claim is made that screenshots, responsive layouts, every menu/dialog, physical hardware, external provider integration, all platform-owner CRUD or every browser interaction has been verified. The browser connection was rechecked and remained unavailable. The retained Manager/Cook Kitchen markup and underlying server actions were verified through the checks above.

## Page-by-page post-removal checks

Thirty source page routes remain; framework-generated 404/API handlers are not counted as application pages. HTTP success represents the route shell, not complete browser certification. Settings/users/platform and guest initialization include effect-driven states; full loaded-form interaction remains unverified.

| Retained route | Server check | React/API rendering | Remaining limit |
|---|---|---|---|
| `/admin/attendance` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/daybook` | HTTP checked under 8 roles | Server redirect checked | Browser interaction/visual verification unavailable |
| `/admin/executive` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/floorplan` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/inventory` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/menu` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/pmix` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/qrcodes` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/schedule` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/settings` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/timeclock` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/users` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/waste` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/admin/zreport` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/attendance` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/checkout/[orderId]` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/floor` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/overview` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/pos` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/service` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/cfd` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/expo` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/kds/[station]` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/prep` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/kitchen` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/login` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/` | HTTP checked under 8 roles | Server redirect checked | Browser interaction/visual verification unavailable |
| `/platform` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |
| `/setup` | HTTP checked under 8 roles | Server redirect checked | Browser interaction/visual verification unavailable |
| `/t/[token]` | HTTP checked under 8 roles | 8/8 renders passed | Browser interaction/visual verification unavailable |

## Removed API registrations

37 dedicated registrations were removed. Shared customer orders, checkout, inventory receiving/deduction, waste, adjustments, kitchen and reconciliation registrations were retained.

| Method | Retired path |
|---|---|
| POST | `/api/menu/items/:id/recost` |
| GET | `/api/floor/suggest` |
| POST | `/api/floor/tables/:id/seat` |
| POST | `/api/floor/tables/:id/status` |
| GET | `/api/host` |
| POST | `/api/host/waitlist` |
| GET | `/api/host/waitlist/estimate` |
| POST | `/api/host/waitlist/:id/notify` |
| POST | `/api/host/waitlist/:id/seat` |
| PATCH | `/api/host/waitlist/:id` |
| GET | `/api/host/waitlist/:id` |
| DELETE | `/api/host/waitlist/:id` |
| GET | `/api/host/reservations` |
| POST | `/api/host/reservations` |
| PATCH | `/api/host/reservations/:id` |
| POST | `/api/host/reservations/:id/status` |
| GET | `/api/host/alerts` |
| GET | `/api/recipes` |
| GET | `/api/recipes/:menuItemId` |
| POST | `/api/recipes/:menuItemId/components` |
| DELETE | `/api/recipes/:menuItemId/components/:itemId` |
| GET | `/api/vendors` |
| GET | `/api/vendors/:id` |
| POST | `/api/vendors` |
| PATCH | `/api/vendors/:id` |
| GET | `/api/purchase-orders` |
| POST | `/api/purchase-orders/generate` |
| GET | `/api/purchase-orders/:id` |
| POST | `/api/purchase-orders` |
| PATCH | `/api/purchase-orders/lines/:lineId` |
| DELETE | `/api/purchase-orders/lines/:lineId` |
| POST | `/api/purchase-orders/:id/approve` |
| POST | `/api/purchase-orders/:id/send` |
| POST | `/api/purchase-orders/:id/receive` |
| POST | `/api/purchase-orders/:id/cancel` |
| GET | `/api/purchase-orders/:id/document` |
| POST | `/api/transmissions/:id/retry` |

The current retained route inventory is saved in [CURRENT_ROUTE_INVENTORY.json](CURRENT_ROUTE_INVENTORY.json). Earlier audit/proposal documents are historical pre-removal evidence.

## Modified files

Application/test/configuration files changed relative to the before-removal snapshot:

- `src/app/(staff)/admin/inventory/page.tsx`
- `src/app/(staff)/admin/menu/page.tsx`
- `src/app/(staff)/floor/page.tsx`
- `src/app/(staff)/overview/page.tsx`
- `src/components/settings/IntegrationsSection.tsx`
- `src/db/demo-sellable-stock.ts`
- `src/db/seed-ops.ts`
- `src/db/seed.ts`
- `src/domain/inventory.ts`
- `src/domain/navigation.ts`
- `src/domain/notifications.ts`
- `src/domain/permissions.ts`
- `src/domain/plans.ts`
- `src/server/floor.ts`
- `src/server/inventory.ts`
- `src/server/menu.ts`
- `src/server/routes/floor.ts`
- `src/server/routes/index.ts`
- `src/server/routes/inventory.ts`
- `src/server/routes/menu.ts`
- `src/server/staff.ts`
- `src/server/state.ts`
- `src/types.ts`
- `tests/bootstrap.test.ts`
- `tests/demo-opening.test.ts`
- `tests/domain.test.ts`
- `tests/notifications.test.ts`
- `tests/production-security.test.ts`
- `tests/seed.test.ts`
- `tests/sellable-stock.test.ts`
- `tests/stock-item-creation.test.ts`
- `vite.config.ts`

Added: `tests/retired-modules.test.ts`, `tests/setup.ts`, this report and `docs/CURRENT_ROUTE_INVENTORY.json`. Also updated README, production-readiness documentation and status notes on the original audit/proposal reports. No dependencies, environment files, unrelated pages, backup tools or historical migrations were deleted.

---

# Split-the-check removal — 29 November 2026

Requested by the owner: remove the split-the-check feature completely. The checkout screen had a "Split the check" card (Single check / Split evenly / By seat / By item) backed by a live preview endpoint; the guest QR pay sheet had its own equal 1–4 ways split. Both are gone, and the wording that implied them was rewritten. Paying one check with several tenders is **not** this feature and remains fully supported.

## Removed functionality

- Checkout screen: the "Split the check" card, its four mode buttons, per-guest buckets and the preview request that fed them.
- `GET /api/orders/:id/split`, the `pos.split` permission, and the split strategy engine (`buildSplit`, `allocate`, split modes and bucket types) with its unit tests.
- Guest QR payment: the equal-split selector, per-guest share cards and the "Pay my share / Pay full remaining" choice. A guest now pays the remaining balance on the open check, and a partial payment still leaves the check open for the rest.
- Copy that referred to splitting: checkout guidance and short-by hints, the guest display-name hint, the guest payment flow description, the settings workflow step, the "finish the split" prompt, and the seat-tracking panel icon.

## Retained

- **Multi-tender settlement.** A check can still be closed with any number of cash/bank tenders, each recorded as its own payment row with its own tip. Live check: a Rs 492.00 check closed with Rs 246.00 cash plus Rs 246.00 bank in one request.
- Guest partial payments (instalments) and the staff QR/settlement paths that use them.
- Demo history still generates one- or two-tender checks, now labelled "Tender n of m".

## Permissions and plan

`pos.split` was removed from the permission catalogue, the front-of-house group, the server, cashier and shift-lead templates, and the Starter plan's core service list. Persisted legacy grants are retained but inert because `permissionsFor` filters to the active catalogue; no role gained or lost any other permission. `tests/split-retirement.test.ts` asserts the endpoint is unregistered, the key is gone everywhere, checkout rights survive, and a stored `pos.split` grant has no effect.

## Documentation

The audit findings, page report, production-readiness note and both route-inventory JSON files were updated: the retired route is dropped (190 staff routes) and the checkout service entry no longer lists the preview function.
