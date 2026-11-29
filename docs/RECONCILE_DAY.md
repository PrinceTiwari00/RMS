# Reconcile Day / Z Report

Open `/admin/zreport`, now labelled **Reconcile Day / Z Report**. It contains Cash, Bank / Online and Final Reconciliation in one screen. The former standalone Day Book page redirects to this screen and preserves a bookmarked business date. No dashboard, Product Mix, supplier, purchasing or costing module was added.

## Daily workflow

1. Select a business date. Confirm the first opening Cash and Bank / Online balances once. Carried opening balances are displayed automatically on subsequent days.
2. Captured customer payments appear automatically, separated into Cash and Bank / Online. Add additional income or expenses directly in the relevant section using description, amount and payment method.
3. Enter the actual number of each note and coin. Counts start blank; the software does not pre-fill a theoretical cash breakdown as a physical count. Enter zero for denominations absent from the drawer. The requested notes are Rs 1,000, 500, 100, 50, 20, 10 and 5; coins are Rs 2 and 1. Each row shows its subtotal, and the physical total updates immediately.
4. Enter the actual closing Bank / Online balance. Count progress, bank balance and optional closing note save to the database automatically. A revision check prevents another counter's saved work from being silently overwritten.
5. Review the final summary. Confirm the figures and Bank / Online balance, explicitly acknowledge any variance, then choose **Close Day / Generate Z Report**.
6. The actual cash counted and actual confirmed bank balance become the next day's opening balances. A saved closing report remains available by business date.

Open-day manual-entry mistakes can be voided with a reason; the original entry and audit remain. Corrections can also be entered as income or expenses on an open business date, with a reference to the original report in the note.

### Reopening a day closed by mistake

A closed day shows **Reopen business day** under its closing summary. The owner enters a reason and the date returns to open, so the missed count, payment or manual entry can be corrected before closing again.

The replaced closing is not deleted: it is marked superseded, keeps its full JSON payload, and appears under **Replaced closings** on the screen with who closed it, who reopened it, when, and the reason. The day is then closed normally, and the new close becomes the single active report.

Reopening is limited to the most recent closed date and only while the following business day has not started, because that day's opening balances were carried forward from this close. When the reopen happens before the next day starts, those automatic opening balances are withdrawn (`carried_from_report_id` records the report they came from) and must be reconfirmed.

A review prepared before a reopen is rejected, so the day cannot be re-closed from stale figures. The count taken at closing is carried into the draft as the starting point, labelled with when it was taken. Reopen, close and carryover actions are audited; each reopen keeps its own request ID, so retries are safe.

## Calculations and payment integration

For each payment category independently:

`Expected balance = Opening balance + Captured customer receipts + Additional income − Expenses`

`Cash variance = Physical denomination total − Expected cash`

`Bank variance = Confirmed actual bank balance − Expected bank balance`

`Next-day opening = Actual confirmed closing balance`

Receipts come from existing payment records, using their recorded payment category. Known legacy electronic methods are grouped under Bank / Online. Each payment ID appears once. Failed, pending, stored, refunded and cancelled receipts do not count as captured income. Cash change is excluded and tips are counted once. Automatic receipts remain read-only and are never copied into manual income storage.

Manual income and expenses use positive decimal rupee amounts, stored as integer paisa. Descriptions are required. Amounts, denominations, aggregate totals and variances are validated on the backend. Decimal-to-paisa conversion and bank draft serialization preserve every paisa without floating-point multiplication or division. Empty, negative, fractional and overflowing denomination counts are rejected.

Transactions retain their business dates. The shared server clock now reads each active restaurant's existing timezone and business-day rollover settings. The same helpers timestamp orders, payments, manual entries and reconciliation. The existing defaults remain Asia/Kathmandu and 04:00. Tenant-specific settings do not leak between restaurants.

## Closing integrity and history

- Closing uses the existing SQLite `BEGIN IMMEDIATE` transaction. Totals, denomination rows, actual balances, variances, closing employee ID/name, timestamp, immutable Z snapshot, carryover and audits commit together.
- The final review includes a token derived from the actual transaction and balance snapshot. New income, expenses or saved counts invalidate an older review and require another review.
- Closing is blocked while tickets or pending/stored payments remain unresolved, or an earlier active business day still needs closing. Empty carried days can be skipped without requiring balance re-entry.
- Successful retries reuse their saved result; a different closing request cannot create another Z Report or add the carryover again. Opening balances are assigned once, never added to an existing balance as income.
- The existing next-day row is updated only while open. A closed next day is protected from changes to its opening balances.
- Historical reports return their stored JSON snapshot. They do not recompute income or expenses from current transactions, current menu prices or changed settings. A superseded report keeps its own frozen snapshot too, so a reopen never rewrites history.
- A seeded or older snapshot that stored only tender totals and expected/counted cash is read without recomputation.
- Unknown legacy payment categories are flagged for review before closing rather than silently classified. Original legacy reports lacking bank balances or detailed receipts retain their saved cash figures and explicitly show that missing bank information was not recorded.

## Database changes

No new table or destructive migration was needed. Existing tables are reused:

| Table | Purpose |
| --- | --- |
| `business_days` | Opening/closing balances, cash and bank variances, closing identity and saved count draft/revision. |
| `day_book_entries` | Permanent manual income and expenses, request IDs, business date, descriptions and employee identity. |
| `payments` / `orders` | Existing captured receipt source; payment capture code was not changed. |
| `cash_counts` | All nine closing denomination counts. |
| `z_reports` | Frozen closing JSON containing the complete reconciliation and transaction snapshot; reopened closings are retained with `superseded_at`, `superseded_by` and `superseded_reason`. |
| `audit_log` | Opening confirmation, saved count revisions, manual-entry changes, day close and carryover. |
| `order_requests` | Reusable retry storage, with a reconciliation-specific closing scope. |

Nine additive `business_days` columns were introduced: `opening_bank`, `opening_confirmed`, `opening_source_report_id`, `expected_bank`, `actual_bank`, `bank_variance`, `closed_by_id`, `reconcile_draft` and `reconcile_revision`. The reopen feature adds `carried_from_report_id`, `reopened_at` and `reopened_by` to `business_days`, and `superseded_at`, `superseded_by` and `superseded_reason` to `z_reports`; all are additive and created on the next start.

A Z Report date index and five integrity triggers prevent a second *active* report for a date, manual entry insertion/update on closed days, and new or late captured payments against the active saved Z Report. Superseded reports do not re-lock a reopened day. Existing report rows and payloads were preserved; no historical reports were removed to install a uniqueness constraint.

## Files changed

| File | Change |
| --- | --- |
| `src/app/(staff)/admin/zreport/page.tsx` | Use the combined screen. |
| `src/app/(staff)/admin/daybook/page.tsx` | Redirect old bookmarks to reconciliation. |
| `src/components/ReconcileDay.tsx` | Cash/Bank sections, manual entry, denomination count, progress persistence, review, close and historical display. |
| `src/components/AppShell.tsx` | Combined navigation entry; remove the separate Day Book navigation item. |
| `src/types/reconciliation.ts` | Reconciliation, draft, count, balance and closing types. |
| `src/domain/reconciliation.ts` | Denominations, exact currency conversion, safe totals and count validation. |
| `src/domain/time.ts` | Read configured timezone and rollover consistently. |
| `src/db/client.ts` | Additive migrations and active-tenant clock settings reader. |
| `src/db/schema.sql` | Opening/closing/draft columns and database integrity triggers. |
| `src/server/business-days.ts` | Shared opening and previous-closing balance rules. |
| `src/server/reconciliation.ts` | Read-only preview, draft persistence, manual entries, review, atomic close and carryover. |
| `src/server/daybook.ts` | Use the recorded receipt category, retain manual actor IDs and explain preserved closed reports. |
| `src/server/reports.ts` | Delegate closing to the transactional workflow; preserve existing report projections; refuse destructive reopening. |
| `src/server/routes/reconcile.ts` | Permission-checked reconciliation endpoints. |
| `src/server/routes/reports.ts` | Harden existing close/count endpoints and retain compatibility. |
| `src/server/routes/index.ts` | Register reconciliation endpoints. |
| `src/types.ts` | Frozen reconciliation and manual actor ID fields. |
| `tests/reconciliation.test.ts` | Financial, concurrency, audit, carryover, timezone, persistence and exact-currency tests. |
| `tests/reconciliation-page.test.ts` | Render the actual open/closed screen, counts, entries, variances and permission restrictions. |
| `tests/daybook.test.ts` | Use reviewed closing inputs and verify that reopening preserves the original report. |
| `docs/RECONCILE_DAY.md` | Implementation and verification report. |

## Verification

The full suite includes **380 tests across 33 files**, including **52 new reconciliation tests**. Checks cover automatic Cash/Bank receipts, all four manual entry combinations, denomination subtotals, both expected balances and variances, zero/negative/invalid counts, unsafe totals, duplicate income/expenses, concurrent closing, stale review rejection, rollback, immutable history, carryover after cash shortage/overage, negative actual bank balances, timezone boundaries, tenant isolation, reload and re-login. Older stock, waste, Kitchen, checkout and payment regressions remain included.

Production HTTP verification used a separate database copy and independent staff sessions. It exercised an actual Cash checkout with change and a tip, an actual QR customer Bank / Online payment, failed-payment exclusion, duplicate online payment/entry retries, all four manual flows, count persistence through logout/login, conflicting counter revisions, final variance acknowledgement and stale reviews. A database trigger deliberately rejected the closing audit: the day, cash counts, closing snapshot, next-day row and retry record rolled back. Concurrent successful retries created one report and one carryover.

In that isolated production test, expected Cash was Rs 16,051; counted Cash was Rs 16,046; the recorded cash variance was −Rs 5. Expected Bank / Online was Rs 224; actual Bank / Online was Rs 215; its variance was −Rs 9. The next day's openings were Rs 16,046 and Rs 215, proving carryover uses actual closing balances. These figures are test-copy data, not a closing of the working restaurant's day.

The production build and TypeScript checks passed. Main-app read-only smoke checks cover sign-in, bootstrap, 24 page paths (including the former Day Book redirect), 15 APIs and the notification UI. Original-record fingerprints cover **62 existing tables**, including saved Z Report payloads. SQLite integrity and foreign-key checks passed. A database backup was saved before deployment; no sample financial entries or closings were added to the working restaurant database.

Source comparisons verify that order processing, checkout/payment capture, customer ordering, inventory, manual stock adjustment, Kitchen and unrelated analytics implementations remain unchanged. Shared clock configuration was updated specifically to keep all financial business dates consistent.

Commands include `npm.cmd run typecheck`, `npm.cmd run build` and `npm.cmd test -- --config .runtime/vitest-daytime.config.mts`. The existing daytime test helper avoids the legacy overnight demo-seed fixture collision; production time is not frozen.

Interactive browser clicking and visual inspection were unavailable: Computer Use reported a missing native pipe and the browser access host was unavailable. Actual React rendering and production HTTP/database checks were completed. Legacy reports cannot acquire bank balances or receipt details that were never recorded; those missing fields are shown explicitly instead of being reconstructed from current data.
