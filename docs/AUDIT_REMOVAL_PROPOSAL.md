# Removal proposal — historical approval record

The user subsequently approved A1, A2 and A3 in response to the explicit three-item question. These have been applied; see [APPROVED_REMOVALS.md](APPROVED_REMOVALS.md). The separately scoped floor-plan builder and section B modules remain. The original proposal below records the approval boundaries.

Audit date: 28 November 2026. **No page, module, API, database table, or historical record has been removed.** This document is a proposal, not authorization. Approval of one section does not approve the others.

## A. Definitely within the unwanted functionality

### A1. Recipe costing

- **URL:** `/admin/recipes`.
- **Current function:** bill of materials, ingredient/component editing, theoretical food cost, stored-cost drift and recosting.
- **Reason proposed:** explicitly identified as unwanted; piece/pack sales use `menu_stock_links` instead of ingredient recipes.
- **Frontend:** `src/app/(staff)/admin/recipes/page.tsx`; its entry in `src/domain/navigation.ts`; recipe-related views/types in `src/types.ts`; ingredient-cost controls in menu and inventory need a separate usage review.
- **Backend/API:** recipe functions within `src/server/inventory.ts`; recipe endpoints within `src/server/routes/inventory.ts` (`GET /api/recipes`, `GET /api/recipes/:menuItemId`, component POST/DELETE); `POST /api/menu/items/:id/recost` in `src/server/routes/menu.ts`; recipe branch of `refreshItemCost` in `src/server/menu.ts`. Inventory/domain helpers also contain shared quantity/stock functions, so those files cannot be deleted wholesale.
- **Database:** `recipes` joins `menu_items`, `inventory_items`, and optional `modifiers`; `menu_items.cost` and `inventory_items.unit_cost` are used outside the recipe editor. Existing schema and migration code must remain compatible with installed databases.
- **Dependents:** menu deletion cleans recipe rows; `refreshItemCost` also handles sellable-stock links; inventory reads count recipe references. Reports and saved order/menu costs use monetary fields. Demo seeding and tests create recipes.
- **Impact:** removes ingredient editing and recipe-only calculations. Deleting the shared cost helper or inventory service would break retained functionality.
- **Safety:** conditionally safe to retire the editor, dedicated endpoints, permission, and recipe-only calculation branch after approval and dependent-call cleanup. Preserve sellable cost calculations, historical cost snapshots, and database rows initially. No table drop is proposed.

### A2. Vendors and supplier purchase orders

- **URL:** `/admin/vendors`, with vendor and supplier-order tabs.
- **Current function:** vendor details, supplier order drafting/approval/transmission/receiving, purchase history and suggested replenishment.
- **Reason proposed:** explicitly unwanted; regular Add Stock already works independently of a supplier purchase order.
- **Frontend:** `src/app/(staff)/admin/vendors/page.tsx`; navigation entry; supplier links/fields embedded in inventory; purchasing summaries in overview/bootstrap-dependent displays.
- **Backend/API:** `src/server/purchasing.ts`, `src/server/routes/purchasing.ts`, supplier document helpers `src/domain/edi.ts`; `/api/vendors*`, `/api/purchase-orders*`, line, approve, send, receive, cancel, transmission/retry and document handlers. Registry import in `src/server/routes/index.ts`; purchasing-related capability `admin.purchasing`.
- **Database:** `vendors`, `purchase_orders`, `po_items`, `po_transmissions`; `inventory_items.vendor_id` references vendors. Supplier receipts have related stock ledger records. Settings include transmission credentials/configuration.
- **Dependents:** `src/server/state.ts` calls `purchasingSummary`; inventory queries join vendors; inventory reorder suggestions use lead-time/pack fields. Demo seeds, reset tools, purchasing tests and some integration settings reference the module.
- **Impact:** removes supplier management and PO automation. A naive deletion would break bootstrap and inventory even if the vendor page disappeared successfully.
- **Safety:** conditionally safe after removing dedicated callers and decoupling inventory/bootstrap. Preserve `receiveStock`, inventory history, shared conversion/stock helpers, all customer `/api/orders*`, checkout and payments. Retain supplier/PO historical database rows and migrations initially; no automatic record purge or table drop.

### A3. Host stand, reservations and seating controls

- **URLs:** `/host`; seating/assignment controls inside `/floor`; layout/assignment configuration at `/admin/floorplan`.
- **Current function:** waitlist, reservations, wait estimates, notifications, seating and server assignment; graphical table status/layout editing.
- **Reason proposed:** explicitly unwanted host/seating/reservation workflow. The entire floor and table infrastructure cannot be treated as host-only.
- **Frontend:** `src/app/(staff)/host/page.tsx`; host controls in `src/app/(staff)/floor/page.tsx`; `src/app/(staff)/admin/floorplan/page.tsx`; corresponding navigation and host shortcuts in overview/POS where present.
- **Backend/API:** `src/server/hosting.ts`, `src/server/routes/host.ts`; `/api/host*` waitlist/reservation/alerts/estimate handlers. Host-specific branches in `src/server/floor.ts` and `src/server/routes/floor.ts` include suggest/seat/release/status/layout operations. `hostSummary` is called by `src/server/state.ts`; `host.waitlist` and `host.seat` also gate existing cross-module work.
- **Database:** dedicated candidates `waitlist_parties`, `reservations`, `guest_alerts`. Shared tables `tables`, `sections`, `qr_tokens`, `table_sessions`, `table_guests`, `table_visit_requests`, `orders.table_id`, `orders.session_id`, and `service_requests` must be preserved. Foreign keys, tokens, seating destinations and historical references link them.
- **Dependents:** QR visit approval, customer table orders, POS dine-in tickets, service calls/water fulfilment, server pickup destinations, table cleanup after payment, QR code generation, notifications, bootstrap, and reporting.
- **Impact:** safe retirement of waitlist/reservation features is distinct from deleting `/floor` or the table model. Removing floor/table APIs wholesale would break required customer workflows.
- **Safety:** recommend approving host-only retirement while retaining the operational floor/QR/service controls and table data. The floor-plan builder can be retired independently if you no longer need to configure table labels/layout. Retiring the complete `/floor` page needs an approved replacement location for its retained operations first. Historical host records and schema should initially remain.

## B. Other potential removals — separate confirmation needed

| Candidate | Current purpose and files/APIs | Data/dependencies and impact | Safety assessment |
|---|---|---|---|
| `/admin/daybook` | Existing redirect in `src/app/(staff)/admin/daybook/page.tsx` sends bookmarks, including date, to Reconcile Day. | No independent form or database; manual entries live in Reconcile Day and `day_book_entries`. | Retain the redirect: removing it adds broken bookmarks and removes almost no code. Never remove the shared daybook service/API as part of redirect cleanup. |
| `/kds/[station]` | Advanced per-station/combined board, `station-board.tsx`, `/api/kds*`, `src/server/kitchen.ts`, `src/domain/kds.ts`. | Shares order items, readiness, courses, station configuration and expo with `/kitchen` and customer/server workflow. | Possible UI simplification if `/kitchen` is sufficient, but not a duplicate backend. Preserve shared readiness functions and server handoff. |
| `/expo` | Assembly/bump/recall display in `src/app/(theatre)/expo/page.tsx`, `/api/kds-expo/board` and `/api/kds/orders/*`. | Shared order/KDS readiness and service pickup. | Requires confirmation and a decision about retaining bump/recall; do not delete kitchen services wholesale. |
| `/prep` | Prep/plating instructions in `src/app/(theatre)/prep/page.tsx`, `/api/prep*`, `prep_sheets`, kitchen/menu services. | Menu-item references and historical demo content; shares kitchen routes. | Candidate if instructions are unnecessary; retain menu and kitchen order APIs. No table drop proposed. |
| `/admin/executive` and `/overview` | Financial analytics versus operational QR/service queue; report/state services and `/api/reports/executive`, `/api/overview`. | Shared metrics and overview supply approvals, service calls and navigation badges. | Confirm separately. The operational page has required actions, so removing it without relocating those actions is unsafe. |
| `/admin/pmix` | Product Mix analytics in its page, `/api/reports/pmix`, report service, `src/domain/pmix.ts`. | Reads menu and historical orders/costs; no independent transaction table. | A plausible analytics-only removal after approval and dependency checks. Preserve shared reports, orders and historical rows. |
| `/admin/timeclock`, `/admin/attendance`, `/attendance` | Timesheet corrections, team/device attendance, and personal clock-in respectively. Labour/attendance services and endpoints; `time_entries`, punches, shifts and devices. | These overlap visually but perform different operations; payroll/reporting and device sync depend on their records. | Not demonstrated to be redundant. Recommend retaining unless you explicitly want to retire attendance. |
| `/cfd` | Customer-facing register display, `cfd-display.tsx`, `/api/cfd` handlers in customer routes. | Reads live order/menu/terminal information. | Optional only if no customer display is used; preserve QR guest ordering and shared customer service. |
| `/platform`, `/setup` | Platform ownership/provisioning and setup redirect. Platform console, platform/tenant/bootstrap/session services, control database. | Restaurant registry, account provisioning, tenant lookup and login depend on infrastructure. | Retain. Hidden from ordinary staff navigation does not mean unused. |

## C. Shared functionality that must remain

- Customer orders/history, line snapshots/modifiers, QR ordering and visit authorization, guest credentials, cancellation rules and stock restoration.
- Checkout, Cash and Bank/Online payment records, immutable captured receipts and historical financial records.
- Inventory items, piece/pack conversion, Add Stock, stock links, reservations/deduction, ledger, Waste & Count and manual adjustment audit trail.
- `/kitchen`, preparation/status history, notifications, server pickup/served records and relevant station readiness helpers.
- Reconcile Day/Z Report, integrated income/expense entry, denomination drafts, closing/carryover, saved historical reports and financial audits.
- Existing authentication, tenant isolation, permissions, CSRF protection, shared components/styles, database installation/migration compatibility, and backup tooling.

## Approval choices

Reply with the IDs you approve: **A1 recipe costing**, **A2 vendors/supplier POs**, **A3 host-only reservations/waitlist/seating controls**. State separately whether the **floor-plan builder** or **complete floor page** should be retired. Any item in section B needs its own explicit approval. Database record deletion is not included in these proposed retirements.

Until that reply, all modules and their navigation remain available under existing permissions.
