# Deploying RMS with Neon Database & Render

RMS supports **Neon PostgreSQL** natively via `DATABASE_URL` (with automatic schema initialization and per-restaurant schema isolation) and falls back to local `node:sqlite` files when `DATABASE_URL` is unset.

---

## Option A — Render + Neon PostgreSQL (recommended, works on Free or Starter+)

Because all platform and restaurant data lives in Neon PostgreSQL, no Render Persistent Disk is required — your data persists across deploys, restarts, and Render Free tier spin-downs.

### Step 1: Copy your Neon Pooled Connection String
1. Open the [Neon Console](https://console.neon.tech) and create/select your project (pick a region close to your Render service).
2. Click **Connect**, keep **Connection pooling** enabled (`-pooler`), and copy the connection string:
   ```text
   postgresql://<user>:<password>@<endpoint>-pooler.<region>.aws.neon.tech/<dbname>?sslmode=require
   ```

### Step 2: Deploy on Render
1. In the [Render Dashboard](https://dashboard.render.com), click **New + → Blueprint** and select your `RMS` GitHub repository.
2. Render reads `render.yaml` and prompts you for **`DATABASE_URL`**:
   - Paste your **Neon Pooled Connection String** into `DATABASE_URL`.
   - `RMS_SECRET_KEY` and `RMS_SETUP_TOKEN` are generated automatically.
   *(If you already created a Render Web Service earlier, open **Environment → Add Environment Variable**, set Key `DATABASE_URL` to your Neon pooled URL, and click **Save, rebuild, and deploy**.)*
3. Click **Apply** to deploy. On first boot, RMS automatically creates all Neon schemas and tables (`rms_control` for the platform registry and `tenant_<code>` for each restaurant).
4. Once live, open your Render service's **Environment** tab and copy the generated `RMS_SETUP_TOKEN`.
5. Open `https://<your-service>.onrender.com/platform` in your browser, create your **Platform Owner** account using `RMS_SETUP_TOKEN`, and provision your restaurant.
6. Clear or remove `RMS_SETUP_TOKEN` in Render's **Environment** tab after initial setup completes.

---

## Option B — Render with Persistent SQLite Disk (no external database)

If you prefer not to use Neon, leave `DATABASE_URL` unset, use a Render **Starter** (or higher) plan, attach a Persistent Disk mounted at `/var/data`, set `RMS_DATA_DIR=/var/data`, and keep instance count at `1`.

---

## Option C — Quick Demo Mode (`RMS_ENV=demo`)

To auto-seed the sample restaurant `terai-kitchen` (staff PIN `2468`, platform login `owner@rms.local` / `rms-super-admin`, guest QR `/t/t5`):
- Set `RMS_ENV=demo` (works with either Neon `DATABASE_URL` or ephemeral `RMS_DATA_DIR=/tmp/rms-data`).
