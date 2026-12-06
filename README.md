# ORDERBOOK BOT — crypto checkout

Customers create an account, log in, and pay $130 in crypto: USDT on TRC-20, USDT on BEP-20, or BTC. They then submit their transaction ID. You check each payment on the blockchain from an admin panel and approve or reject it.

- **Sign-in:** Supabase Auth handles registration, login, password reset and sessions.
- **Payments:** a small Node server stores the submissions in Supabase PostgreSQL and runs the admin panel.

**Deploying to Render:** see [DEPLOY.md](DEPLOY.md).

**Submitting a transaction ID never marks a payment as paid.** The customer sees "Waiting for confirmation" until you approve the payment in the admin panel.

## Pages

| URL | What it is | Who can open it |
|---|---|---|
| `/purchase` | Checkout page (`/` redirects here) | Signed-in users only. Others are sent to `/login`. |
| `/login` | Log in. Includes show/hide password, Remember me and Forgot password. | Anyone. Signed-in users are sent on to `/purchase`. |
| `/register` | Create an account: username, email, password, confirm password | Anyone. Signed-in users are sent on to `/purchase`. |
| `/forgot-password` | Asks Supabase to email a reset link | Anyone |
| `/reset-password` | Where the emailed reset link lands; sets a new password | Visitors who arrive from a valid reset link |
| `/admin` | Review and approve payments | Needs your `ADMIN_TOKEN` |

## Setup

### 1. Install and run

You need Node.js 20 or newer (Render uses 24.x, from `package.json`).

```powershell
npm install
```

```powershell
npm start
```

The site runs at http://localhost:3000.

Locally, payment records go to `data/submissions.json` unless you add `SUPABASE_SERVICE_ROLE_KEY` to `.env`. In production they must go to Supabase: run `supabase/001_payment_submissions.sql` once in the Supabase SQL Editor, then set the key on the host (see [DEPLOY.md](DEPLOY.md)).

### 2. Create the Supabase project (sign-in)

1. Create a free project at https://supabase.com.
2. In **Project Settings → API**, copy two values:
   - the **Project URL**
   - the **anon public** key (newer projects call it the **publishable** key)
3. Paste both into `public/config.js`:
   ```js
   SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
   SUPABASE_ANON_KEY: "eyJ...",   // anon / publishable key ONLY
   ```
   **Never use the `service_role` / secret key.** The site doesn't need it, and `config.js` is sent to every visitor. If a secret key is pasted by mistake, the server refuses to start and tells you to replace it.
4. In **Authentication → URL Configuration**:
   - Set **Site URL** to your website address, for example `https://pay.yourdomain.com`. Use `http://localhost:3000` while testing.
   - Under **Redirect URLs**, add `https://pay.yourdomain.com/purchase` and `https://pay.yourdomain.com/reset-password`. While testing locally, add the same two paths on `http://localhost:3000` too.
5. In **Authentication → Providers → Email**:
   - Make sure Email is **enabled**.
   - **Confirm email:** on (recommended). New users must click the link in their inbox, which logs them in and opens `/purchase`. If you switch it off, new users go straight to `/purchase` after registering.
   - Set the **minimum password length** to 8 or more, to match the page's own checks.
6. Restart the server.

**Emails:** Supabase's built-in email sender is limited to a few emails per hour and is meant for testing. Before launch, add your own SMTP provider (Resend, Postmark, Brevo, etc.) under **Authentication → Emails → SMTP Settings**. You can restyle the confirmation and reset emails under **Authentication → Emails → Templates**.

### 3. Admin token

`.env` holds a randomly generated `ADMIN_TOKEN`. Open the file to read it, and paste it into `/admin` to unlock the panel. To make a new one:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Configuration (`public/config.js`)

| Setting | Value |
|---|---|
| `BRAND_NAME` | `ORDERBOOK BOT` |
| `DISPLAY_NAME` | `oderbookbot`. Shown in the header only if an account has no username. Registered users see their own username. |
| `PAYMENT_PRICE_USD` | `130` |
| `TELEGRAM_SUPPORT_URL` | `""`. While empty, the support box says "Support link coming soon". Paste an `https://t.me/...` link to switch the Telegram buttons on. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | From your Supabase project (see above) |
| USDT TRC-20 address | `TLwZgwxViBpK5PgFm3pnTDjvz4vkRVQWHp` |
| USDT BEP-20 address | `0x71cfdcfd987c461c8b54f8f9909dc958528e05c6` |
| BTC address | `1Br3ss5AyWydNgXRXvAbrXpBFE8zJ8bPpJ` |

Restart the server after editing the file. The server reads it too.

## How sign-in works

- **Passwords** are sent to Supabase only, and stored there hashed (bcrypt). This site never stores or sees them.
- **Sessions:** Supabase issues a short-lived access token and a refresh token. The client refreshes the access token automatically, so users stay logged in across page reloads.
  - **Remember me** on keeps the session after the browser closes.
  - **Remember me** off ends it when the browser session ends.
- **Expired or revoked sessions** (for example a password reset or a "sign out everywhere") send the user to `/login` with "Your session expired. Log in again."
- **Logout** ends the session in Supabase and clears it from the browser. `/purchase` is then unreachable until the user logs in again.
- **The payment API is protected on the server.** Every request must carry a valid Supabase access token. The server checks it with Supabase, at most once every 15 seconds per token, using only the public anon key. Each submission is linked to the account that sent it.
- **Duplicate emails** are refused at registration.
- **Password reset** always shows the same message, whether or not the email has an account, so nobody can use the form to find out who's registered. After a reset, every existing session for that account is signed out.

## How a payment works

1. A signed-in customer picks a method and sends the exact amount to the address shown, or scans the QR code.
2. They paste their transaction ID and press **Send for confirmation**.
3. The server saves it as `pending` in the Supabase table `payment_submissions` (or `data/submissions.json` during local development), with the account's username and email. For BTC it also records the live BTC price and the amount expected. A new transaction ID from the same account replaces their earlier pending one.
4. The customer's receipt shows status, coin, transaction ID, time sent and a reference. It refreshes by itself, and it's there again whenever they log back in.
5. In `/admin`, **Check on blockchain** confirms the transaction succeeded, paid your address on the right network, the amount received, and the confirmations:
   - USDT TRC-20: TronGrid. Must be solidified (final).
   - USDT BEP-20: BSC public RPC, for the official BSC-USD contract. Needs at least 15 confirmations.
   - BTC: mempool.space, falling back to blockstream.info. Needs at least 2 confirmations.
6. **Approve** changes the customer's receipt to "Payment confirmed". **Reject** asks them to check the ID and submit again.

## Deploying

Full steps for Render are in [DEPLOY.md](DEPLOY.md). In short:

- **HTTPS is required.** Sign-in, clipboard buttons and customer trust all depend on it. Render provides it.
- **Host environment variables:** set `NODE_ENV=production`, `ADMIN_TOKEN` and `SUPABASE_SERVICE_ROLE_KEY` on the host. Don't upload `.env`.
- **Port and interface:** in production the server listens on `0.0.0.0` and the `PORT` the host gives it.
- **Storage:** payment records live in Supabase PostgreSQL, so restarts and redeploys don't lose them. Without the secret key, the server refuses to start in production.
- **Supabase redirects:** update **Site URL** and **Redirect URLs** in Supabase to your real domain.

## Files

```
server.js                    Node server: pages, submission API (Supabase-protected), admin API, on-chain checks
lib/store.js                 payment storage: Supabase PostgreSQL (production) or data/submissions.json (local dev)
supabase/001_payment_submissions.sql   run once in the Supabase SQL Editor: table + security
scripts/import-json-to-supabase.js     npm run import-json: copy data/submissions.json into Supabase
render.yaml                  Render Blueprint
DEPLOY.md                    Render deployment steps
public/config.js             ← edit this: brand, price, addresses, Telegram, Supabase URL + anon key
public/purchase.html         checkout page
public/login.html            log in
public/register.html         create account
public/forgot-password.html  request a reset email
public/reset-password.html   choose a new password (from the email link)
public/admin.html            payment review panel
public/assets/auth.js        shared Supabase session logic (remember me, route protection, logout)
public/assets/account.js     login / register / reset page logic
public/assets/app.js         checkout logic
node_modules/@supabase/...   official Supabase client, served at /vendor/supabase.js (pinned to 2.119.2)
data/submissions.json        local development only (not used when the Supabase key is set)
.env                         ADMIN_TOKEN, optional SUPABASE_SERVICE_ROLE_KEY, local settings (never commit or upload)
```
