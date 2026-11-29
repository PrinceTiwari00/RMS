# Current page and service inventory — 28 November 2026

Every listed route was checked by development and production HTTP requests across eight roles. A successful page-shell response does not establish permission to its APIs. Twenty-four client components also completed loaded server-render checks across eight roles (192 checks). Browser hydration, clicks and visual layout remain unverified. All active pages therefore require additional browser testing; this table does not certify every interaction.

| Route | Purpose | Access/action policy | Primary data and dependencies | Evidence/classification |
| --- | --- | --- | --- | --- |
| `/` | Role landing | Signed staff identity | session, permissions, tenant | HTTP checked; redirect/server/initial shell checked; browser testing required. |
| `/admin/attendance` | Attendance reporting | admin.timeclock | employees, time_entries, attendance/device records | HTTP checked; loaded render checked; browser testing required. |
| `/admin/daybook` | Redirect into Reconcile Day | Destination requires reports.zreport | No separate page data; destination owns entries | HTTP checked; redirect/server/initial shell checked; browser testing required. |
| `/admin/executive` | Existing management reporting | reports.executive | orders, payments, stock, labour | HTTP checked; loaded render checked; browser testing required. |
| `/admin/floorplan` | Section and table editing | admin.floorplan | sections, tables; order/history deletion guards | HTTP checked; loaded render checked; browser testing required. |
| `/admin/inventory` | Items, receipts, links and adjustments | admin.inventory; restricted administrative adjustment | inventory_items, inventory_transactions, inventory_adjustments, stock links, audit_log | HTTP checked; loaded render checked; browser testing required. |
| `/admin/menu` | Menu and modifiers; preparation toggle | admin.menu | categories, menu_items, modifier_groups, modifier_options, stock links | HTTP checked; loaded render checked; browser testing required. |
| `/admin/pmix` | Existing product report | reports.pmix | orders, order_items, menu_items | HTTP checked; loaded render checked; browser testing required. |
| `/admin/qrcodes` | Generate/print table QR codes | admin.settings | qr_tokens, tables | HTTP checked; loaded render checked; browser testing required. |
| `/admin/schedule` | Existing scheduling | admin.schedule | shifts, employees, availability, swaps | HTTP checked; loaded render checked; browser testing required. |
| `/admin/settings` | Restaurant configuration | admin.settings; section/action restrictions retained | settings, stations, roles and integration configuration | HTTP checked; loaded render checked; browser testing required. |
| `/admin/timeclock` | Timesheet corrections | admin.timeclock | time_entries, employees, audit_log | HTTP checked; loaded render checked; browser testing required. |
| `/admin/users` | Staff and permissions | admin.users | employees, roles, role_permissions | HTTP checked; loaded render checked; browser testing required. |
| `/admin/waste` | Waste and count | admin.waste; stock adjustment remains restricted | inventory_items, waste_log, count records, stock movement/audit records | HTTP checked; loaded render checked; browser testing required. |
| `/admin/zreport` | Income, expenses, counting and final closing | reports.zreport | business_days, z_reports, captured payments, daybook entries, cash counts, audit records | HTTP checked; loaded render checked; browser testing required. |
| `/attendance` | Personal attendance | Signed employee; scoped ownership | time_entries, employees | HTTP checked; loaded render checked; browser testing required. |
| `/cfd` | Customer display | Existing display/read policy; management settings protected | selected terminal/order, payments, settings | HTTP checked; loaded render checked; browser testing required. |
| `/checkout/[orderId]` | Checkout and receipts | pos.checkout | orders, payments, order_requests, business_days | HTTP checked; loaded render checked; browser testing required. |
| `/floor` | Tables, visit approval and cleanup | host.seat for operational actions | sections, tables, visits, service requests, orders | HTTP checked; loaded render checked; browser testing required. |
| `/kitchen` | Two-action preparation | kds.view; kds.ready for changes | kitchen_preparations, kitchen_preparation_items, order_items, staff_notifications | HTTP checked; loaded render checked; browser testing required. |
| `/login` | Restaurant/PIN sign-in | Public; restaurant staff authentication | employees, roles, tenant/control registry | HTTP checked; loaded render checked; browser testing required. |
| `/overview` | Service coordination | Signed staff; capability-filtered actions | orders, tables, service requests, payments, attendance | HTTP checked; loaded render checked; browser testing required. |
| `/platform` | Restaurant/platform administration | Separate platform administrator session | platform control database | HTTP checked; loaded render checked; browser testing required. |
| `/pos` | Tickets and order entry | pos.open; each action checks its permission | orders, order_items, modifiers, inventory reservations, tables | HTTP checked; loaded render checked; browser testing required. |
| `/service` | Pickup and delivery | pos.serve | order_items, orders, employees, audit_log | HTTP checked; loaded render checked; browser testing required. |
| `/setup` | Setup redirect | Separate platform setup policy | control administrators, tenant registry | HTTP checked; redirect/server/initial shell checked; browser testing required. |
| `/t/[token]` | QR customer visit and ordering | Visit cookie/token ownership; no staff account | qr_tokens, visits, sessions, orders, stock, payments | HTTP checked; loaded render checked; browser testing required. |

The inventory JSON lists each page’s exact frontend file, imports and request/permission calls, all 44 server service files with exports/imports/direct SQL references, 191 staff/public API registrations, 16 platform registrations, and all 63 database tables/columns/foreign-key relationships. Some settings/users/platform/guest initialization uses effects; SSR does not execute those effects.

Removed exclusive pages: `/kds/[station]`, `/expo`, `/prep`. Earlier removed host/vendor/recipe pages remain removed. The Kitchen, front-of-house, stock, labour and management pages remain. Historical page/removal reports describe earlier versions and are not current certification.
