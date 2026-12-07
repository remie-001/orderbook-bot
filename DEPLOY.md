# Deploying ORDERBOOK BOT on Render

The site runs as one Render **Web Service**:

- Sign-in uses Supabase Auth.
- Payment submissions are stored in your Supabase PostgreSQL database, so they survive restarts and redeploys. Render's own disk is wiped on every deploy.
- Nothing in `public/config.js` changes for production: the wallet addresses, networks and the $130 price stay as they are.

## 1. Create the table in Supabase (once)

1. Open your Supabase project, then **SQL Editor**, then **New query**.
2. Paste the whole of `supabase/001_payment_submissions.sql` and press **Run**. It's safe to run again later.

This creates the table `public.payment_submissions` and locks it down:

- Row Level Security is on, with no policies.
- All access is revoked from the `anon` and `authenticated` roles.

So the public key in `config.js` can't read, insert or change payment records. Only the server can, using the secret key.

## 2. Get the secret key

In Supabase, open **Project Settings → API Keys** and copy a **Secret key** (`sb_secret_...`). On older projects, use the **service_role** key from the **Legacy API keys** tab instead.

- This key bypasses every security rule. Keep it in Render's environment settings only.
- Never put it in `public/config.js`, in Git, or in a chat. The server refuses to start if it finds a secret key in `config.js`.

## 3. Create the Render service

Push the project to a GitHub or GitLab repository. `.gitignore` keeps `.env`, `data/` and `node_modules/` out.

Then do one of these:

- **Blueprint:** in Render, choose **New → Blueprint** and pick the repository. Render reads `render.yaml`.
- **By hand:** choose **New → Web Service** and use these settings:

| Setting | Value |
|---|---|
| Runtime | Node (the version comes from `engines` in `package.json`: 24.x) |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| Health check path | `/api/health` |

### Environment variables

Set these in Render under **Environment**:

| Name | Value |
|---|---|
| `NODE_ENV` | `production` |
| `ADMIN_TOKEN` | A long random secret, 24 characters or more, for `/admin`. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `SUPABASE_SERVICE_ROLE_KEY` | The secret key from step 2 |

Don't set `PORT` or `HOST`. Render provides `PORT`, and in production the server listens on `0.0.0.0` by itself. `TRUST_PROXY` also switches on automatically on Render.

### Start-up checks

The server checks its setup and **refuses to start** with a clear message in the Render logs if:

- `SUPABASE_SERVICE_ROLE_KEY` is missing. Without it, records would be written to the wiped disk.
- The key is the publishable key, or Supabase rejects it.
- The table doesn't exist yet (you skipped step 1).

## 4. Point Supabase Auth at the Render address

In Supabase, open **Authentication → URL Configuration**:

- **Site URL:** `https://YOUR-SERVICE.onrender.com`, or your custom domain.
- **Redirect URLs:** add `https://YOUR-SERVICE.onrender.com/reset-password`.

Keep the `http://localhost:3000` entries if you still test locally. Without this step, password-reset emails link to the wrong site.

## 5. Before taking real customers

- **Email:** add your own SMTP provider under **Authentication → Emails → SMTP Settings**. Supabase's built-in sender only sends a few emails per hour.
- **Plan:** a Free Render instance sleeps after 15 minutes without visitors, and the next visit can take up to a minute to load. `render.yaml` asks for the paid Starter plan, which doesn't sleep. Change `plan:` to `free` if you only want to try it.
- **Domain (optional):** add a custom domain under **Settings → Custom Domains**. Render issues the HTTPS certificate. Then update the URLs from step 4.
- **Test once:** after the first deploy:
  1. Open `/api/health`. It should show `"storage":"supabase"`.
  2. Register, submit a test transaction ID, and approve or reject it in `/admin`.
  3. After approving, the purchase page shows the **Download ORDERBOOK BOT** button (see "Bot delivery" below).
  4. Redeploy and check the record is still there.

## Bot delivery (the .ex5 download)

Customers download ORDERBOOK BOT from the purchase page as soon as you approve their payment in `/admin`. There's no separate dashboard: the same page switches to "Your ORDERBOOK BOT is ready!" by itself.

**Where the file lives:** a **private** Supabase Storage bucket called `bot-downloads`. The server creates it on start-up if it's missing, and makes it private again if anyone switches it to public. The file is never in `public/` and never in Git (`.gitignore` blocks `*.ex5`).

**How a download is allowed:** `POST /api/download` checks, on the server, every time:

1. The customer's Supabase session is valid.
2. That account has an **approved** payment in `payment_submissions` (its `user_id` is the signed-in account). Pending, rejected, replaced or someone else's payments never count.
3. Then it creates a signed link to the file that works for **5 minutes**. The link has a token signed by Supabase, so it can't be guessed, and the bucket has no public URL.

Approved customers can come back for a fresh link at any time, for example if they lose their copy. Requests are rate-limited per account and per IP. If you later reject a payment, that account's download locks again.

The page also offers the **user manual (PDF)** through the same check and the same kind of 5-minute link.

**Upload or replace the files.** Run this on your computer, from the project folder, with `SUPABASE_SERVICE_ROLE_KEY` in `.env`. The manual is optional:

```
node scripts/upload-bot.js "C:\path\to\ORDERBOOK V1.0.ex5" "C:\path\to\USER MANUAL.pdf"
```

The script uploads each file, then checks:

- the bucket is private;
- the file has no public URL and can't be read without the secret key;
- a signed link returns a byte-for-byte identical copy (SHA-256);
- an expired link stops working.

Customers always get the **newest** `.ex5` (and the newest `.pdf` as the manual) in the bucket, so to release a new version, run the script with the new file. No code change or redeploy is needed; the server picks it up within a minute. The download is saved under the file's own name. Characters Supabase can't store in a file name, such as emoji, are dropped.

`/api/health` shows `"downloads": true` once a file is in the bucket.

## Moving existing local records (optional)

If `data/submissions.json` has records from local testing, copy them into Supabase. Run this from the project folder on your computer:

```powershell
$env:SUPABASE_SERVICE_ROLE_KEY = "sb_secret_..."; npm run import-json
```

- It's safe to run more than once: records that are already in Supabase are skipped.
- If a record's account no longer exists, the record is kept with no account linked.

## Running locally

Nothing changes: `npm start`.

- With no `SUPABASE_SERVICE_ROLE_KEY` in `.env`, records go to `data/submissions.json`, which is for development only.
- Add the key to `.env` to use the Supabase table locally too.
