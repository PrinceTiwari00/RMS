# Current routing — 28 November 2026

Menu items have a **Requires Kitchen Preparation** toggle. The backend snapshots it onto order lines: prepared food uses Order Received → Start Cooking → Order Ready; direct-serve products appear in Food pickup immediately after confirmation. Mixed orders keep one bill and one stock deduction. Existing sealed-water and soft-drink names are classified automatically once; managers should review uncertain products in Menu. Existing order-line snapshots do not change when a menu item is edited.

Station Boards, Expo and Prep pages and their exclusive APIs were removed. Shared operational counters and all archived records remain. See [END_TO_END_AUDIT.md](END_TO_END_AUDIT.md) for the current test results and limits.

---

The following is the historical implementation record; its original test counts and verification limits are retained.

# Kitchen Display implementation

Open `/kitchen` or choose **Kitchen Display** in the existing navigation. Cooks now land here after signing in. It is the only Back of House operational page. Station, Expo and Prep pages have been retired.

Confirmed, unserved items appear oldest first. Each active card has one action: **START COOKING**, then **ORDER READY**. Ready cards move to a separate area and remain until the existing server delivery workflow completes. Both areas scroll independently on desktop; every order is rendered without pagination or a hidden ticket limit. The layout adapts to smaller displays.

Existing item names, quantities, variations, item notes and order notes are displayed directly on the cards. No typing, dropdowns, order-detail navigation or extra preparation stages are required.

Items confirmed after cooking has started receive a separate preparation round. Pending guest additions do not hide already-confirmed kitchen work. Starting a preparation releases its confirmed held courses; unapproved items remain excluded.

## Files changed

| File | Change |
| --- | --- |
| `src/app/kitchen/page.tsx` | Dedicated screen, large cards, two actions, live connection status, polling and revision-aware updates. |
| `src/types/kitchen-display.ts` | Kitchen preparation and response types. |
| `src/domain/kitchen-display.ts` | Prevent an older polling response from undoing a successful action response. |
| `src/server/kitchen-display.ts` | Confirmed item synchronization, persisted preparation batches, transactional transitions, audit history and server alerts. |
| `src/server/routes/kitchen-display.ts` | Permission-checked board, Start Cooking and Order Ready endpoints. |
| `src/server/routes/index.ts` | Register the new kitchen routes. |
| `src/db/schema.sql` | Add preparation and item-association tables safely. |
| `src/components/AppShell.tsx` | Kitchen Display navigation; no exclusive station/expo/prep shortcuts. |
| `src/app/(theatre)/layout.tsx` | Point the existing Kitchen link to the dedicated screen. |
| `src/domain/permissions.ts` | Cook landing route uses `/kitchen`; existing permissions retained. |
| `src/domain/notifications.ts` | Incoming kitchen alerts link to the dedicated screen. |
| `tests/kitchen-display.test.ts` | Database, route, permissions, duplicate action, history, notification and handoff tests. |
| `tests/kitchen-display-page.test.ts` | Render the actual loaded screen; verify overflow, permissions and stale-response handling. |
| `tests/operations.test.ts` | Update the expected cook landing route. |
| `docs/KITCHEN_DISPLAY.md` | Implementation and verification record. |

## Database and business rules

The existing idempotent schema migration adds `kitchen_preparations` and `kitchen_preparation_items`, with foreign keys and a unique order/batch constraint. No existing records or stock quantities are reset. Preparation status, revision, received time, cooking start time and completion time are persistent. Transitions also write to the existing audit log.

Updates use the existing SQLite `BEGIN IMMEDIATE` transactions and conditional revision checks. Repeated requests for the same completed transition return the current card without another audit or notification. Conflicting stale transitions return HTTP 409. Failed transactions roll back native item readiness, preparation state, audit records and durable alerts together.

Order Ready updates the existing item readiness fields, making those dishes available through the existing Server pickup screen. One durable `dish_ready` notification identifies the order and destination for each valid completion. Its unique event key prevents duplicate alerts. Existing notification popups and permission filtering deliver it to servers; no new notification system was added.

The screen reuses tenant-scoped SSE events and polls every two seconds while visible as a fallback. Viewing requires `kds.view`; status updates require both `kds.view` and `kds.ready`. Existing role grants remain authoritative.

Customer ordering, checkout, inventory calculations, payment processing and reconciliation code were not modified. Financial order status remains separate from preparation status.

## Verification

- **267 tests passed across 27 files**, including 16 new kitchen tests and the existing regression suite.
- TypeScript checking and a clean production build passed.
- Actual Kitchen page rendering tested with received, cooking and ready cards, variations, notes, 40 overflow orders, large buttons and view-only access.
- Production HTTP checks used a separate database copy and two independent kitchen sessions. They covered incoming SSE events, simultaneous duplicate clicks, stale revisions, CSRF, permissions, one server alert for a multi-line order, follow-up batches, server pickup/delivery, cancellation and preserved history.
- Local read-only smoke checks passed for sign-in, bootstrap, 24 pages, 12 APIs and the existing notification UI.
- Fingerprints confirmed all records in 15 existing business tables were unchanged after local deployment. SQLite integrity and foreign-key checks passed. A restaurant database backup was saved before deployment.

The full regression command was `npm.cmd test -- --config .runtime/vitest-daytime.config.mts`. The existing test helper fixes Date to daytime because legacy demo-history fixtures otherwise collide with the active business date between midnight and 04:00. Application time handling was unchanged.

No interactive browser click or visual inspection was performed. Verification used the actual React screen rendering, production HTTP/SSE requests and database checks. SSE retains the existing single-process architecture; polling provides synchronization when an SSE connection is interrupted.
