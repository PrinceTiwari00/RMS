# RMS — Restaurant Management System

RMS is a restaurant operations system built with Next.js, React and SQLite. It
combines front-of-house service, kitchen displays, back-office reporting, and
customer self-service in one Node.js application.

Inventory tracks **sellable goods by whole pieces**: sealed water bottles, cans, packaged snacks and similar items. Cooking ingredients stay outside active inventory. Recipe costing, supplier purchase orders and host-only reservations/waitlist/seating have been retired; historical database records remain preserved.

- In **Inventory**, use **Add Item** for its name. The SKU / item code is generated from the name (`MINERAL-001`, then `MINERAL-002`) and stays editable, so an existing code can simply be typed over it. The API generates one too when a request omits it. New items start at zero stock. **Add Stock** configures Piece Only, Packed Only or Both and records the pack conversion.
- Open an item to **Receive stock** as full packets plus loose pieces. Ten packets of 12 add 120 pieces.
- Under **Menu selling options**, link an existing menu entry as one piece or one packet. Create separate entries in **Menu** to set independent piece and packet prices. Both entries use the same stock balance.
- Open tickets reserve pieces; settlement deducts them once. Removing a line or cancelling an unpaid ticket releases its reservation. Out-of-stock selling sizes become unavailable automatically.
- For example, selling one packet of 12 and two individual pieces leaves 106 of 120 pieces, equivalent to eight full packets plus ten loose pieces. This is a quantity equivalent; sealed packaging is not counted separately.
- Water requests have a **Serve water** action: complimentary water records service without a charge; bottled water adds the selected menu item to the bill, marks it served and uses linked bottle stock.

The existing local demo can receive the packaged-stock examples without resetting tickets or staff: set `RMS_ENV=demo`, then run `npm run demo:stock`. The script verifies a SQLite backup before applying its additive setup.

Staff screens include a **notification bell** and live popups for table-visit approvals, guest orders, kitchen tickets, ready dishes, service requests and completed payments. Alerts are filtered by the employee's permissions and open the relevant work screen. The bell keeps the latest 50 alerts from the past seven days, with read status saved separately for each employee. Dismissing a popup keeps it in the inbox. Sound is optional: open the bell and turn **Sound on**. Notifications work while the app is open, using live events with a ten-second polling fallback; they do not send browser push alerts after the app closes. Guest ordering and the customer-facing display do not show staff notifications.

It runs two levels of administration on one deployment:

- a **platform super admin** at `/platform` who creates restaurant accounts,
  suspends them, and resets a restaurant's administrator PIN;
- a **restaurant admin** (the `manager` role) plus staff at `/login` who run
  everything inside their own store.

Each restaurant owns a separate SQLite database, so isolation is physical rather
than a `WHERE tenant_id = ?` convention. See
**[docs/MULTI_TENANT.md](docs/MULTI_TENANT.md)** for the architecture, API and
operations.

All money is stored as integer paisa. Menu prices and modifier prices are
snapshotted onto each order line, and the same domain pricing engine is used by
the POS, guest cart, checkout, and reports. Screens send **rupees**; the API
applies the ×100 exactly once (`paisa()` in `src/server/coerce.ts`).

A dish has no cost of its own. `menu_items.cost` is only meaningful once the
dish is linked to a sellable stock item in **Inventory → Menu selling options**,
which copies that item's per-piece purchase cost onto the dish. Unlinked dishes
store a zero cost, and the Menu screen reports them as **cost not set** instead
of printing a 100% margin — an unknown cost is not a free dish.

## Run locally

Requirements: **Node.js 22.22.3 or newer** and npm (the app uses the built-in
`node:sqlite` driver, which only works without a flag from Node 22.13; the
`prebuild` hook `scripts/check-node.mjs` fails fast with instructions on a
too-old Node). On AWS Amplify Hosting the version is pinned by the
`nvm install` / `nvm use` lines in `amplify.yml` — Amplify ignores
`.node-version`, `.nvmrc` and `package.json` engines, so do not remove those
lines. Amplify's compute entry also loads the standalone server with `require()`,
so `package.json` must not declare `"type": "module"`: Next.js would then write
an ES module `server.js` that Node refuses to require, the deployment would
still succeed, and every request would return 502.
`scripts/prepare-standalone.mjs` fails the build if that ever comes back.

For a clean client/production workspace (no sample staff, sales or menu):

```bash
npm ci
cp .env.example .env
# Set RMS_SECRET_KEY and RMS_SETUP_TOKEN to independently generated random values.
openssl rand -base64 48   # RMS_SECRET_KEY
openssl rand -base64 48   # RMS_SETUP_TOKEN (a different value)
npm run build
npm start
```

Those two values are **required**. `RMS_ENV=production` is the template default,
and a production start refuses to run while `RMS_SECRET_KEY` is blank, still the
public development fallback, or shorter than 32 characters. It exits non-zero
with the specific problem and the command to fix it, rather than serving pages
that fail one by one. See
[DEPLOYMENT.md § 5a](docs/DEPLOYMENT.md#5a-troubleshooting-rms_secret_key--startup-refusal).

Open `/platform`, create the platform owner using the setup token, then create a
**blank** restaurant and its manager PIN. Remove `RMS_SETUP_TOKEN` after setup.
The old `/setup` page redirects to this tenant-aware provisioning flow.
For local development, `npm run dev` starts without automatically adding demo data.

On Windows PowerShell, use `npm.cmd` if the execution policy blocks `npm.ps1`.
For an explicit, isolated local demonstration:

```powershell
npm.cmd ci
npm.cmd run dev:demo
```

Open `http://localhost:3000/login`, use restaurant `terai-kitchen` and PIN `2468`.
Managers land on `/overview`. The demo launcher uses `data-demo/` and does not
inherit the normal production database paths. `npm run dev` and the production
`npm start` wrapper work on Windows and Linux; Bash is not required.

To prepare the existing demo at the beginning of a day, stop its server and run:

```powershell
$env:RMS_ENV = "demo"
$env:RMS_ALLOW_RESET = "1"
npm.cmd run demo:opening
Remove-Item Env:RMS_ALLOW_RESET
npm.cmd run dev:demo
```

This verifies and backs up the named demo restaurant under `data-demo/backups/`
before clearing its customer/service activity and sales history. Menu, modifiers,
staff accounts/PINs, tables, settings, stock, schedules and archived supplier/recipe/
purchase-order records remain preserved. Tables become available, attendance is cleared,
and today's business day opens with the configured cash float. Existing stock is
recorded as opening balances. This operation is refused in production and on a
database without the demo seed marker; restarting does not re-add sample orders.

### Daily service workflow

The **Service overview** brings together live tickets, guest requests, QR order
approvals, kitchen workload, seating, staff attendance and setup checks. Managers
and shift leads start here; servers and kitchen staff start in their workspaces.
The screen refreshes from restaurant records and shows failed updates explicitly.

1. Configure the menu, prices, taxes, tables and staff; open the business day.
2. Seat guests and open a dine-in ticket, or create a takeaway/manual delivery
   ticket. POS seating and ticket creation commit together; a table cannot acquire
   a second active staff ticket. Oversized parties are rejected.
3. Select the exact ticket from the ticket rail or open it from the floor/overview.
   Enter dishes and modifiers, then send to the kitchen. Review QR orders before
   approving them. Additions to an already-sent staff ticket route immediately.
4. Follow kitchen progress, serve ready tickets and resolve guest requests.
   When a cook marks a dish **Ready**, servers see a pickup banner and the dish
   appears in **Food pickup** (`/service`). Check the table/ticket and physically
   collect the plates, tap **Collect**, then tap **Mark served at table** after
   handing them to the guest. Individual dishes can be collected while other
   courses are still cooking. The recorded collector prevents double pickup;
   only that server or a manager can complete or return the handoff. Serving
   leaves the ticket open for payment. Bottled water, soft drinks and other items
   with **Requires Kitchen Preparation** switched off appear for pickup immediately
   after confirmation; mixed orders retain one bill.
5. Collect payment using cash or the restaurant's external payment provider,
   verify receipt of funds, then record the tender and close the check. Only
   authorized shift managers can override kitchen readiness, with an audited reason.
6. Clean/reset tables and reconcile the business day. Enter every cash denomination
   count (including zeros), confirm the actual Bank / Online balance, review any
   variance and confirm closing. Close earlier open dates first. Closing is final
   for that business date; actual balances carry forward to the next day.

On small screens the POS switches between **Menu** and **Ticket** panels. Setup
checks show configuration only; they do not certify taxes, payments or equipment.
Production payment QR generation remains disabled until a real merchant
integration exists. Wallet/card tenders are records of externally collected funds.

### Mistaken tickets

In POS, select the ticket and choose **Cancel ticket**, enter a reason and confirm.
An unsent ticket releases its table immediately. A sent ticket needs manager
approval according to the void-approval policy; its kitchen work is voided and its
table needs a physical check/clean before being reset. Cancellation records remain
in the audit trail and create no payment. Tickets with payments cannot be cancelled;
handle refunds with the payment provider and manager separately. Already prepared
food should be recorded through the restaurant's waste workflow as appropriate.

### Permanent table QR and visit approval

Print a table sticker once from `/admin/qrcodes`. The QR remains unchanged
between parties; only the explicit **Replace QR** action invalidates it.
Use a stable, customer-accessible HTTPS hostname before printing permanent
stickers (`localhost` on a sticker points at the customer's own phone).

Scanning opens a visit request screen and does not occupy the table or reveal
the current party's bill. The first guest enters a name and party size; staff
confirm physical seating with **Approve & seat** in **Table visit requests** on
`/overview` or `/floor`. Other browsers request to join the seated party and
need their own approval. A join shares that visit's orders and bill; it does
not increase the already-confirmed party size.

Each browser receives a private HttpOnly, SameSite cookie. The server stores
only its hash and checks its approved visit on every guest data/action request
and live stream. A printed QR or a submitted guest/order ID alone grants no
access. Pending requests expire after 15 minutes; browser approvals expire
after 12 hours. QR order approval remains a separate kitchen-send control.

Full settlement closes the visit and marks the table dirty. Staff clean/reset
the table before approving the next party. Old browsers may read their own
completed bill but cannot order, join, call staff, or access a later party's
bill. Open tickets must be settled or cancelled before a manual reset/release.

### Guest page after payment

Counter checkout broadcasts the payment to the table page and closes its guest
session once the table has no remaining active checks. The page clears its cart
and dialogs and switches to **Payment complete**, with zero due and no ordering
controls. A partial payment keeps the visit open. The guest page stays bound to
its original check, so resetting and reusing the table does not attach that old
page to the next party. Staff still clean/reset the table before a fresh visit.

Demo fixtures remain available **only for explicit development/testing use**:

```bash
RMS_ENV=demo npm run db:seed
RMS_ENV=demo npm run dev
# Destructive reset of a disposable demo volume only:
RMS_ENV=demo RMS_ALLOW_RESET=1 npm run db:reset
```

Never reuse a demo volume for clients. Production refuses to boot a volume with
known demo identities or seed markers. Existing real restaurant data is never
automatically deleted. See [production readiness](docs/PRODUCTION_READINESS.md)
for the verification results, limitations and handover checklist.

## Employee attendance and ZKTeco sync

Employees can open **My attendance** (`/attendance`) to clock in/out, start/end
breaks, and see their own monthly record. The login checkbox records attendance
using the same time-entry ledger. Unlocking/signing out of a shared terminal
does not end an employee's shift.

Managers open **Employee attendance** (`/admin/attendance`) for daily status,
monthly totals, CSV export, arrival grace settings, the original punch ledger,
and **Device & sync**. Expected workdays come from each employee's **published**
shifts. Drafts, unscheduled days, and future shifts are not counted as absences.
Overnight shifts are supported. Attendance business dates roll over at 04:00
Asia/Kathmandu time. Existing timesheet corrections remain at `/admin/timeclock`
and require a reason; raw punches are retained.

For a ZKTeco TCP terminal, enter its private IP, port (usually 4370), and matching
communication key. In production, the operator must include that exact IP in
`RMS_HARDWARE_ALLOWED_IPS`. The key is encrypted using the stable `RMS_SECRET_KEY`
and is never returned to the browser. **Connect & fetch users**, link each
device user ID to its existing RMS employee, then **Sync punches**. Optionally
enable background syncing (30–3600 second intervals). The worker runs inside
the single RMS Node process and starts after database boot; no browser needs
to remain open. No sync occurs until a device is explicitly configured/enabled.

Device downloads are deduplicated, unmapped punches remain available for later
linking, and the terminal log is never cleared. Devices without punch direction
use first/last records: a current shift remains open until an explicit out punch
or its scheduled end; a lone punch remains open for review. PIN records and
manager corrections take precedence over imported summaries, avoiding a second
payroll entry. Conflicts are reported for review; they are not silently overwritten.

The RMS host must reach the terminal on the restaurant LAN. This implementation
uses direct TCP; it does not provide the reference project's separate cloud/LAN
bridge or Windows installer. Biometric enrollment stays on the terminal and
fingerprint templates are not downloaded. Physical-device compatibility must be
verified with the restaurant's terminal; automated tests use protocol doubles.

## System guide

The archived [8-page system and workflow guide (PDF)](docs/RMS-System-Guide.pdf)
describes an earlier feature map and staff/guest journeys. See
[the current end-to-end audit](docs/END_TO_END_AUDIT.md) for current routes, verified
workflows and limitations. To regenerate it, install `reportlab==4.4.9` in a Python
virtual environment and run `python scripts/generate-system-guide.py`.

## Main workspaces

- `/platform` — super admin console: create restaurants, hand over the admin PIN,
  suspend/reactivate, change plan and contacts, reset a restaurant admin PIN,
  manage platform operators, and read the platform audit log
- `/login` — staff PIN pad bound to a restaurant code
- `/pos` — tickets, menu modifiers, send/fire, and checkout
- `/floor` — live table/QR visit status, service calls and cleanup
- `/kitchen` — one-screen preparation board, Manager navigation and corner Logout
- `/admin/*` — menu, inventory, waste, floor-plan editing,
  product mix, executive reporting, and Z-reports
- `/admin/users` — the restaurant admin's staff, PIN and permission management
- `/admin/settings` — six-section configuration portal for store identity,
  hours, service periods, taxes, gratuity, service-style presets, hardware,
  RBAC, digital receipts, and delivery-provider credentials
- `/cfd` — read-only customer-facing display with a live ticket and payment QR;
  use `/cfd?terminal=term-pos-2` for the second register and
  `/cfd?tenant=<restaurant-code>` on a multi-restaurant deployment
- `/t/[token]` — public QR table ordering, live kitchen status, and guest
  checkout. A seeded example is `/t/t01-m1`.

The guest token grants access only to its assigned table's active QR ticket.
The CFD and QR pages use relative API URLs, so they work behind a reverse proxy
without hardcoding a browser-facing backend origin.

### Configuration portal

Settings are validated and saved atomically with an audit entry. Full-service,
quick-service, and bar/nightclub presets change only workflow controls, never
menu or financial history. KDS category routes are snapshotted onto new order
lines, and offline payments are blocked outside demo mode until gateway capture exists.
Role-matrix changes take effect on the next authenticated API request.

In explicit demo mode, printer discovery is a manager-initiated, bounded scan of
one IPv4 `/24`. Outside demo mode discovery is disabled and device checks require
an exact literal IP in `RMS_HARDWARE_ALLOWED_IPS`. Checks establish TCP only; they do
not claim ESC/POS compatibility or EMV settlement. Live marketplace ingestion,
SMS/email delivery, SFTP, and certified card processing still require the
relevant provider onboarding and connector runtime.

Integration secrets are masked in API responses and omitted from audit details.
Non-empty deployment variables such as `RMS_TWILIO_AUTH_TOKEN` and
`RMS_SENDGRID_API_KEY` override stored credentials without writing them to
SQLite. Protect `.env`, the SQLite file, and backups, and use HTTPS.

## Platform administration

`/platform` is a separate authority: email + password, its own cookie and CSRF
token, and no restaurant permission. Creating a restaurant there provisions an
isolated database, the role matrix, station list, store identity and a `manager`
employee, then shows the restaurant code, sign-in link and PIN once.

Production first-run is one of:

- `/platform` with `RMS_SETUP_TOKEN` (recommended), or
- `RMS_PLATFORM_EMAIL` / `RMS_PLATFORM_PASSWORD` supplied at boot, or
- `/setup` now redirects to `/platform` so new stores are registered correctly.

Suspending a restaurant blocks its staff sign-in and API calls immediately without
touching its data. `RMS_TENANT_DIRECTORY=0` hides restaurant names on the PIN pad.

Each restaurant carries a plan (`free` / `standard` / `pro`) that caps modules and
active staff. Effective permissions are the role matrix intersected with the
plan, re-evaluated per request, and seat limits block adding or reactivating
staff. Both the platform console and `/admin/users` show seat usage. Sign-in on
the PIN pad and the platform console is rate limited (five failures → 15 minute
block). See **[docs/MULTI_TENANT.md](docs/MULTI_TENANT.md)**.

## Hosting on Render

See **[docs/RENDER_DEPLOYMENT.md](docs/RENDER_DEPLOYMENT.md)** and `render.yaml` for
one-click Blueprint deployment (Node `22.22.3`, `/var/data` persistent disk,
auto-generated secrets, and `/api/health` check) as well as a Free-tier demo setup.

## Single-instance AWS deployment

The repository includes a non-root production Dockerfile, single-container
Compose configuration, Nginx/Certbot configuration, environment template, and
consistent SQLite backup automation. Follow **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**
for the complete EC2, HTTPS, first-run setup, update, and restore procedure.

Use a fresh production data directory. Production startup migrates the control
plane and every restaurant database but never seeds demo accounts or orders, and
requires a stable random `RMS_SECRET_KEY`.
An empty workspace is initialized once at `/setup` with `RMS_SETUP_TOKEN`, a
restaurant profile, and a new hashed manager PIN. Blank the setup token after
initialization and recreate the container.

For a direct standalone run, set secrets in the process environment (hosting
platforms inject them there — the app never reads `.env` on its own), or point
`RMS_ENV_FILE` at a file: `RMS_ENV_FILE=/secure/path/rms.env npm run start`.
Standalone assets (`.next/static` and the runtime SQL schemas) are staged at
**build time** by the `postbuild` hook with plain copies — no symlinks are ever
created, and the start step only verifies the staged output, so it works on
read-only filesystems such as AWS Amplify Hosting compute. The postbuild
cleanup removes any traced `data`, `backups`, or `.env*` files from standalone
output. The backup wrapper accepts the same `RMS_ENV_FILE` variable.

This baseline is one EC2 instance with local persistent storage and one SQLite
writer. It does not provide certified card settlement, automatic restaurant-LAN
access, high availability, or horizontal scaling. Migrate to PostgreSQL and
redesign shared state before running multiple application instances.

## Day Book

Open **Reports → Day Book** to record other income and paid expenses by business
date, category, payment method, description, party, and receipt reference. POS
collections appear automatically: captured tenders include tips and exclude
cash change, complimentary tenders, and redeemed gift cards. Pending card
payments appear once captured. Do not manually re-enter POS collections.

Daily totals, payment-method totals, searchable voucher history, and a CSV export
are available to staff with Z-report permission. Cash entries adjust the
Z-report's expected drawer balance; bank, card, and wallet entries do not.
Opening float is separate from income. Net movement is receipts less payments,
not accounting profit or a bank balance. Purchases, wages, and other expenses
must be recorded when paid; stock movements do not automatically post expenses.

Records retain the creating staff member and timestamp. Correct mistakes by
voiding with a reason and recording a replacement; voided entries remain in
history and exports but are excluded from totals. Closed business days are locked.
Record corrections on an open date and reference the original Z Report.

## Verify

```bash
npm run typecheck
npm test
npm run build
RMS_ENV=demo npm run start   # explicit local demo mode
```

The test suite covers domain arithmetic, state machines, permissions, seed
integrity, signed sessions, the mandatory CSRF-header regression, and
multi-restaurant isolation (provisioning, physical data separation, suspension,
PIN reset and platform-staff token scoping), plan entitlements and sign-in
throttling. The production build compiles every
App Router page and API route.

## Security and deployment boundary

- Staff authentication uses an HMAC-signed, HTTP-only session cookie.
- Authenticated mutations require the readable CSRF cookie **and** an explicit
  matching `x-csrf-token` header. The server never substitutes the Cookie header
  for that proof.
- Permissions are re-read from the database on every request, then capped by the
  restaurant's plan.
- PIN and password sign-in are rate limited per client + restaurant/email; a
  success clears the counter.
- Set `RMS_ENV=production` and a stable, random `RMS_SECRET_KEY` of at least 32
  characters outside Git. Production cookies are Secure and SameSite=Lax.
- SQLite is instance-local. `control.db` and the per-restaurant databases must be
  backed up and restored together; `npm run db:backup` produces one consistent
  snapshot directory with a manifest. Use durable storage and a tested restore.
- Platform (super admin) accounts and restaurant staff sessions are separate
  cookies with separate scopes; neither can be used as the other.
- A restaurant is isolated by its own database file. There is no cross-tenant
  query path in the service layer.
- Guest card/wallet checkout records a tender; it does **not** integrate with or
  independently verify a payment gateway. Demo mode labels this explicitly.
  Do not treat it as real payment settlement.
- This remains an MVP, not a certified fiscal POS. Multi-restaurant hosting is a
  single-instance SQLite architecture: migrate to PostgreSQL and redesign shared
  state before running more than one application instance.

## Project layout

| Path | Responsibility |
| --- | --- |
| `src/domain` | Framework-free money, pricing, KDS, table, inventory, labour, and checkout rules |
| `src/db` | Per-restaurant SQLite schema, control-plane schema, connection scoping, migrations, and demo seed |
| `src/server` | Authenticated services, tenant registry/provisioning, platform accounts, and the pattern-based API route registry |
| `src/app/api/[...path]` | Single HTTP entrypoint for authentication, CSRF, validation, and dispatch |
| `src/app` | Platform console, staff, kitchen, customer-display, login, and QR guest screens |
| `src/components` | Shared POS/guest controls and local SVG/chart primitives |
| `tests` | Vitest domain, seed-integrity, and session-security tests |
