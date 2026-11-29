# Manual Stock Adjustment

Open **Inventory → Manual Stock Adjustment**, or select an item and choose **Manual Stock Adjustment** in its details.

The form shows an item selector, current available quantity, new total, selling unit and required written reason. A preview displays the previous total, new total and signed difference before **Save Adjustment**. The existing `admin.inventory` permission controls both the interface and backend operations. Standard non-admin staff cannot read the history or submit adjustments.

## Quantity and audit rules

- The entered number is the new **available** balance. Existing reservations remain accounted for: on-hand stock becomes the requested available pieces plus the pieces reserved by open orders. Both figures are recorded and displayed where reservations exist.
- Piece Only accepts whole pieces; Packed Only accepts whole packs; Both supports either unit. Packs convert through the configured pieces per pack. Conversion and resulting totals must remain valid whole numbers. Zero is allowed; negative, fractional, empty, overflowing and unchanged totals are rejected.
- Zero-stock and inactive sellable items can be corrected. Correcting an inactive item does not reactivate it. Cooking ingredients remain outside the sellable inventory interface.
- A reason must contain written content. Whitespace-only and invisible-only submissions are rejected; surrounding whitespace is trimmed. Reasons support up to 1,000 characters.
- The backend compares the submitted previous on-hand and available balances with fresh values inside a write transaction. A changed balance or pack conversion is rejected for review rather than silently overwritten.
- The stock update, negative or positive ledger movement, complete audit record, detailed history record and retry record share one database transaction. Any write failure rolls them back together. Duplicate submissions reuse the original result.

History captures item ID, original name and SKU, previous/new available pieces, signed difference, unit, entered quantity, conversion, previous/new on-hand stock, reservations, reason, administrator ID/name and timestamp. Records retain these snapshots after subsequent corrections, item edits and deactivation. History is newest first; expand a row for its details or load older records. There are no history edit/delete endpoints or controls.

## Database changes

The existing idempotent schema migration creates `inventory_adjustments` and its timestamp index. Existing tables, quantities and records are preserved. The new table links each correction to the existing audit log, while the existing `inventory_transactions` table receives the signed `adjustment` movement. No stock item is duplicated and no selling configuration is changed by a correction.

The existing manual `/api/inventory/items/:id/adjust` endpoint now uses the same protected correction service as `/api/inventory/adjustments`. Its request must provide a new total, unit, written reason and previous balances; delta-only requests are rejected. The regular `/receive` endpoint and its internal stock movement helper are unchanged.

## Files changed

| File | Change |
| --- | --- |
| `src/app/(staff)/admin/inventory/page.tsx` | Manual Stock Adjustment action and panel; replace the former preset-reason/delta form in item details. |
| `src/components/StockAdjustmentPanel.tsx` | Minimal shared form, preview, validation, success feedback and expandable history. |
| `src/domain/stock-adjustment.ts` | Unit conversion, quantity/reason validation and protection against older polling responses. |
| `src/types/stock-adjustment.ts` | Adjustment inputs, immutable history snapshots and API responses. |
| `src/server/stock-adjustments.ts` | Permission enforcement, transactional corrections, complete audit/ledger records, retries and history. |
| `src/server/routes/stock-adjustments.ts` | Protected history and mutation routes, including the previous manual endpoint. |
| `src/server/routes/inventory.ts` | Remove the old preset-reason/delta route implementation. |
| `src/server/routes/index.ts` | Register the adjustment routes. |
| `src/db/schema.sql` | Add the correction history table and index safely. |
| `tests/manual-stock-adjustments.test.ts` | Backend, permissions, conversion, concurrency, rollback, history, migration and persistence tests. |
| `tests/stock-adjustment-page.test.ts` | Actual form/history rendering, unit controls, permissions and stale-poll protection. |
| `docs/MANUAL_STOCK_ADJUSTMENTS.md` | Implementation and verification report. |

## Tests and consistency checks

- **328 tests passed across 31 files**, including 34 new adjustment tests and existing stock, order, waste, Kitchen, payment and reconciliation regressions.
- TypeScript checking and a clean production build passed.
- Production HTTP checks used an isolated database and two independent sessions. They covered authorization and CSRF, mandatory reasons, increases/decreases/zero, piece/pack conversion, stale balances and conversion, duplicate retries, simultaneous corrections, immutable history, inactive items and paginated history.
- A real database trigger deliberately rejected audit creation through the production API. Stock, history and retry storage remained unchanged; retrying after removing that test trigger succeeded.
- Reservation tests confirmed that a manual available-stock correction preserved the reserved pieces and that the existing order confirmation still deducted them correctly.
- Main-app read-only checks passed for sign-in, bootstrap, 24 pages and 14 APIs. Original-record fingerprints in **61 existing tables** were unchanged after deployment. SQLite integrity and foreign-key checks passed. No sample corrections were added to the working restaurant database; a database backup was saved before deployment.
- Source comparisons confirmed that the existing stock services, receiving, waste implementation, physical counts, reconciliation and item forms were preserved. Customer ordering, checkout, payment and Kitchen files were not modified.

Commands included `npm.cmd run typecheck`, `npm.cmd run build` and `npm.cmd test -- --config .runtime/vitest-daytime.config.mts`. The existing daytime test helper avoids the legacy demo-fixture collision around the overnight business-date cutoff; application time handling was unchanged.

Interactive browser clicking and visual inspection were not performed. Actual React rendering, production HTTP requests and database persistence were tested. Complete before/after correction history begins with this feature; older movements retain their original existing ledger and audit records because their missing historical balances cannot be reconstructed accurately.
