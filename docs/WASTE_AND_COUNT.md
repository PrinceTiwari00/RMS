# Waste & Count

Open **Inventory → Waste & Count**. The button opens the section directly within the existing inventory page. The existing Waste page also uses the same entry form; its physical count and reconciliation panels remain intact.

The form contains an in-stock item selector, quantity, unit where applicable, an optional damage note and **Save Waste**. It shows the current available pieces, calculated deduction and remaining available quantity. A successful save updates the section immediately and refreshes the existing inventory list.

## Business and storage rules

- Only active sellable items with available stock greater than zero are selectable. Available stock excludes existing order reservations. The backend independently rechecks eligibility, reservations, sale mode, conversion and quantity inside the write transaction.
- Piece Only accepts whole pieces; Packed Only accepts whole packs; Both accepts either unit. Packs use the stored conversion. A stale conversion submitted by an already-open form is rejected for review.
- Deductions use whole base pieces, preserve loose remainders and cannot remove more than the available balance. Conditional SQL updates run inside the existing SQLite write transaction.
- Waste, its negative stock-ledger movement, the audit record and the retry record commit together. Failure rolls them back together. The form prevents double-clicks and reuses a request key for retries, so an uncertain network response can be retried without another deduction.
- Recording requires the existing `admin.waste` permission. There are no ordinary update or delete endpoints for waste history.
- The log shows the original item name and SKU, entered quantity and unit, equivalent base quantity, conversion used, note, timestamp and employee. Item edits do not change those recorded snapshots. History is newest first, with cursor-based loading of older entries.

The existing `waste_log.quantity` remains the base-unit quantity used by existing reports. Seven nullable columns were added safely to `waste_log`: `item_name_snapshot`, `sku_snapshot`, `unit_snapshot`, `entered_quantity`, `sale_unit`, `pack_size_snapshot`, and `logged_by_id`. An index supports timestamp ordering. Existing rows and stock quantities were preserved.

For legacy entries, the migration preserves their recorded base quantity and snapshots the item details available at migration time. It leaves their original pack conversion unknown rather than inventing one. Successful retry results use the existing request-storage table under a waste-specific scope; no new database table was needed.

## Files changed

| File | Change |
| --- | --- |
| `src/app/(staff)/admin/inventory/page.tsx` | Waste & Count button and inline section; refresh stock after saving. |
| `src/components/WasteAndCount.tsx` | Minimal shared form, current/remaining quantity, validation, duplicate-submit guard and permanent history. |
| `src/domain/waste.ts` | Keep confirmed deductions visible when an older poll arrives. |
| `src/types/waste.ts` | Waste section, stock item, cursor and response types. |
| `src/app/(staff)/admin/waste/page.tsx` | Reuse the unit-aware form in the existing waste modal. |
| `src/server/inventory.ts` | Atomic unit-aware waste deductions, snapshots, validation, audit, idempotency and history queries. |
| `src/server/routes/inventory.ts` | Permission-checked inventory waste endpoints and compatible existing waste endpoint. |
| `src/types.ts` | Extend waste records with original units, item snapshots and employee ID. |
| `src/db/schema.sql` | Additive waste snapshot columns and history index. |
| `src/db/client.ts` | Safe migration for existing databases and legacy waste snapshots. |
| `tests/waste-stock.test.ts` | Backend, migration, persistence, concurrency, permissions, history and regression coverage. |
| `tests/waste-page.test.ts` | Rendered form/history, stock filtering, permission and stale-poll tests. |
| `docs/WASTE_AND_COUNT.md` | Implementation and verification record. |

## Verification

- **294 tests passed across 29 files**, including 27 new waste tests. Coverage includes zero stock, pieces, packs, shared remainders, negative/fractional/overflow quantities, unavailable reservations, simultaneous waste and stock addition, competing deductions, duplicate retries, transaction rollback, snapshots, pagination, legacy migration, permissions, tenant isolation and persistence after reconnect.
- TypeScript checking and a clean production build passed.
- Production HTTP checks used two independent sessions and an isolated database copy. They verified the served inventory UI bundle, actual waste endpoints, stock reservations and subsequent order confirmation, shared units, concurrent requests, retry safety, history, permissions and CSRF enforcement. No test waste was entered in the working restaurant database.
- Main-app read-only checks passed for sign-in, bootstrap, 24 pages, 13 APIs and existing notification UI.
- Original-column fingerprints confirmed existing records in **61 tables** were preserved after deployment. SQLite integrity and foreign-key checks passed. A database backup was saved before deployment.
- Source comparisons confirmed existing item creation, stock addition, manual adjustment, recipe services, physical counts and reconciliation implementations were unchanged. Customer ordering, checkout, Kitchen and payment files were not modified.

Commands included `npm.cmd run typecheck`, `npm.cmd run build` and `npm.cmd test -- --config .runtime/vitest-daytime.config.mts`. The existing daytime test helper avoids the legacy demo-fixture collision around the overnight business-date cutoff; production time handling was unchanged.

Interactive browser clicking and visual inspection were not performed. The actual React form/history rendering, production HTTP requests and database persistence were tested. The damage note retains the existing 280-character limit. Original pre-migration pack units cannot be reconstructed where they were never recorded.
