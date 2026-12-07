/* ORDERBOOK BOT payment server
   - Serves the site from ./public (login, register, purchase, admin)
   - Stores transaction-ID submissions in Supabase PostgreSQL (table
     public.payment_submissions) using a server-only secret key; falls back
     to ./data/submissions.json for local development only
   - Admin API (bearer token from the ADMIN_TOKEN env var) to check a
     transaction on the blockchain and approve or reject it.
   Submitting a transaction ID never marks a payment as paid. Only an
   administrator's approval does, ideally after the on-chain check.
   - Bot delivery: once an account has an approved payment, POST
     /api/download gives that signed-in customer a 5-minute signed link to
     the .ex5 in the PRIVATE Supabase Storage bucket "bot-downloads".

   Needs Node 20 or newer.  Run:  npm start                               */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { FileStore, SupabaseStore, DuplicateTxError } = require("./lib/store");
const { BotStorage, BUCKET, LINK_SECONDS } = require("./lib/botfile");

loadDotEnv(path.join(__dirname, ".env"));
const CONFIG = require("./public/config.js");

// Render sets RENDER=true and PORT; production must listen on all interfaces.
const IS_PROD = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || (IS_PROD ? "0.0.0.0" : "127.0.0.1");
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || "").trim();
// Behind Render's proxy the visitor's IP is in X-Forwarded-For.
const TRUST_PROXY = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === "1" : process.env.RENDER === "true";
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "submissions.json");
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "").trim();

const METHODS = Object.fromEntries(CONFIG.METHODS.map(m => [m.id, m]));
const TX_RE = { "usdt-trc20": /^[0-9a-f]{64}$/, "usdt-bep20": /^0x[0-9a-f]{64}$/, "btc": /^[0-9a-f]{64}$/ };

/* Supabase Auth: the server only ever uses the PUBLIC anon key, to ask
   Supabase "whose access token is this?". No privileged key is needed. */
const SUPABASE_URL = String(CONFIG.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = String(CONFIG.SUPABASE_ANON_KEY || "").trim();
const AUTH_READY = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
(function refusePrivilegedKey(k) {
  if (!k) return;
  let role = "";
  if (k.split(".").length === 3) { try { role = JSON.parse(Buffer.from(k.split(".")[1], "base64url").toString("utf8")).role || ""; } catch (e) {} }
  if (/^sb_secret_/i.test(k) || role === "service_role") {
    console.error("\nSTOP: SUPABASE_ANON_KEY in public/config.js is a SECRET (service_role) key.\nThat file is sent to every visitor. Replace it with the anon / publishable key and rotate the secret key in Supabase.\n");
    process.exit(1);
  }
})(SUPABASE_ANON_KEY);
let SUPABASE_ORIGIN = "";
try { if (SUPABASE_URL) SUPABASE_ORIGIN = new URL(SUPABASE_URL).origin; } catch (e) { console.error("SUPABASE_URL in public/config.js isn't a valid URL."); }

/* ------------------------------------------------------------------ */
/* storage                                                             */
/* ------------------------------------------------------------------ */
function keyRole(k) {
  if (/^sb_secret_/.test(k)) return "service_role";
  if (/^sb_publishable_/.test(k)) return "anon";
  if (k.split(".").length === 3) { try { return JSON.parse(Buffer.from(k.split(".")[1], "base64url").toString("utf8")).role || ""; } catch (e) {} }
  return "";
}
let store;
if (SERVICE_KEY) {
  if (!SUPABASE_URL) { console.error("SUPABASE_SERVICE_ROLE_KEY is set but SUPABASE_URL in public/config.js is empty."); process.exit(1); }
  if (SERVICE_KEY === SUPABASE_ANON_KEY || keyRole(SERVICE_KEY) !== "service_role") {
    console.error("\nSTOP: SUPABASE_SERVICE_ROLE_KEY must be the SECRET key (sb_secret_... or the legacy service_role key),\nnot the publishable/anon key. Find it in Supabase > Project Settings > API Keys.\n");
    process.exit(1);
  }
  store = new SupabaseStore(SUPABASE_URL, SERVICE_KEY);
} else if (IS_PROD && process.env.ALLOW_FILE_STORAGE !== "1") {
  console.error("\nSTOP: no database configured. On Render the local disk is wiped on every deploy, so payment records\nwould be lost. Set SUPABASE_SERVICE_ROLE_KEY in the Render dashboard (Environment) and redeploy.\n");
  process.exit(1);
} else {
  try { store = new FileStore(DB_FILE); } catch (e) { console.error(e.message); process.exit(1); }
}
// The bot file is delivered from private Supabase Storage, read with the same server-only key.
// Without that key (local development with file storage) downloads are switched off.
const botStorage = store.kind === "supabase" ? new BotStorage(SUPABASE_URL, SERVICE_KEY) : null;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch (e) { /* no .env file: fine */ }
}
const SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self' https://api.coinbase.com https://api.coingecko.com https://api.kraken.com" + (SUPABASE_ORIGIN ? " " + SUPABASE_ORIGIN : ""),
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"
  ].join("; ")
};
// Render serves the site over HTTPS only; tell browsers to never fall back to plain HTTP.
if (IS_PROD) SEC_HEADERS["Strict-Transport-Security"] = "max-age=15552000";
function send(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, SEC_HEADERS, extra || {}));
  res.end(body);
}
function readBody(req, limit = 8 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(Object.assign(new Error("Request too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); } catch (e) { reject(Object.assign(new Error("Invalid JSON"), { status: 400 })); } });
    req.on("error", reject);
  });
}
function clientIp(req) {
  if (TRUST_PROXY) { const f = (req.headers["x-forwarded-for"] || "").split(",")[0].trim(); if (f) return f; }
  return req.socket.remoteAddress || "unknown";
}
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// tiny fixed-window rate limiter
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(); let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  return ++b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60000).unref();

async function getJson(url, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opts.timeout || 20000);
  try {
    const r = await fetch(url, Object.assign({ signal: ctl.signal, headers: { "Accept": "application/json", "User-Agent": "orderbook-bot-payments" } }, opts));
    if (!r.ok) throw new Error(url.split("/")[2] + " answered " + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
let rateCache = { at: 0, rate: null };
async function btcRate() {
  if (rateCache.rate && Date.now() - rateCache.at < 60000) return rateCache.rate;
  const srcs = [
    async () => +(await getJson("https://api.coinbase.com/v2/prices/BTC-USD/spot")).data.amount,
    async () => +(await getJson("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd")).bitcoin.usd,
    async () => { const j = await getJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD"); return +j.result[Object.keys(j.result)[0]].c[0]; }
  ];
  for (const f of srcs) { try { const p = await f(); if (p > 1000 && p < 1e7) { rateCache = { at: Date.now(), rate: p }; return p; } } catch (e) { /* try next */ } }
  return null;
}

/* ------------------------------------------------------------------ */
/* on-chain checks (read-only public APIs, no keys needed)             */
/* ------------------------------------------------------------------ */
const TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const USDT_TRC20_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const USDT_BEP20_CONTRACT = "0x55d398326f99059ff775485246999027b3197955";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function tronToHex20(addr) { // base58check TRON address -> 20-byte hex (without the 0x41 prefix)
  let n = 0n; for (const ch of addr) { const v = B58.indexOf(ch); if (v < 0) throw new Error("Bad TRON address"); n = n * 58n + BigInt(v); }
  let hex = n.toString(16); hex = hex.padStart(50, "0"); // 25 bytes: 41 + 20 + 4 checksum
  const body = Buffer.from(hex.slice(0, 42), "hex"), sum = hex.slice(42);
  const chk = crypto.createHash("sha256").update(crypto.createHash("sha256").update(body).digest()).digest("hex").slice(0, 8);
  if (chk !== sum || hex.slice(0, 2) !== "41") throw new Error("Bad TRON address checksum");
  return hex.slice(2, 42);
}
const units = (hex, dec) => { const v = BigInt("0x" + (hex.replace(/^0x/, "") || "0")); const s = v.toString().padStart(dec + 1, "0"); return +(s.slice(0, -dec) + "." + s.slice(-dec)); };

async function checkTrc20(sub, m) {
  const want = tronToHex20(m.address), contract = tronToHex20(USDT_TRC20_CONTRACT);
  const post = (p) => getJson("https://api.trongrid.io" + p, { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json" }, body: JSON.stringify({ value: sub.txid }) });
  let info = await post("/walletsolidity/gettransactioninfobyid"), final = true;
  if (!info || !info.id) { info = await post("/wallet/gettransactioninfobyid"); final = false; }
  if (!info || !info.id) return { found: false, summary: "Transaction not found on TRON. It may not be broadcast yet, or the ID is wrong." };
  const ok = info.receipt && info.receipt.result === "SUCCESS";
  let received = 0;
  for (const l of info.log || []) {
    if ((l.address || "").toLowerCase() === contract && l.topics && l.topics[0] === TRANSFER_TOPIC && l.topics[2] && l.topics[2].slice(-40).toLowerCase() === want) received += units(l.data, 6);
  }
  return { found: true, success: ok, final, confirmations: final ? "solidified (final)" : "in a block, not final yet", received, unit: "USDT", time: info.blockTimeStamp ? new Date(info.blockTimeStamp).toISOString() : null };
}
async function checkBep20(sub, m) {
  const rpc = async (method, params) => { const j = await getJson("https://bsc-dataseed.bnbchain.org", { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); if (j.error) throw new Error(j.error.message); return j.result; };
  const rc = await rpc("eth_getTransactionReceipt", [sub.txid]);
  if (!rc) return { found: false, summary: "Transaction not found on BNB Smart Chain. It may still be pending, or the hash is wrong." };
  const tip = parseInt(await rpc("eth_blockNumber", []), 16), conf = tip - parseInt(rc.blockNumber, 16) + 1;
  const want = m.address.toLowerCase().replace(/^0x/, "");
  let received = 0;
  for (const l of rc.logs || []) {
    if ((l.address || "").toLowerCase() === USDT_BEP20_CONTRACT && l.topics && l.topics[0] === "0x" + TRANSFER_TOPIC && l.topics[2] && l.topics[2].slice(-40).toLowerCase() === want) received += units(l.data, 18);
  }
  let time = null; try { const b = await rpc("eth_getBlockByNumber", [rc.blockNumber, false]); time = new Date(parseInt(b.timestamp, 16) * 1000).toISOString(); } catch (e) {}
  return { found: true, success: rc.status === "0x1", final: conf >= 15, confirmations: conf, received, unit: "USDT", time };
}
async function checkBtc(sub, m) {
  // Two independent Esplora explorers; the second is used if the first is down or slow.
  const hosts = ["https://mempool.space/api", "https://blockstream.info/api"];
  let lastErr;
  for (const h of hosts) {
    try {
      const r = await fetch(h + "/tx/" + sub.txid, { headers: { "User-Agent": "orderbook-bot-payments" }, signal: AbortSignal.timeout(20000) });
      if (r.status === 404 || r.status === 400) return { found: false, summary: "Transaction not found on the Bitcoin network. It may not be broadcast yet, or the ID is wrong." };
      if (!r.ok) throw new Error(h.split("/")[2] + " answered " + r.status);
      const tx = await r.json();
      let sats = 0; for (const o of tx.vout || []) if (o.scriptpubkey_address === m.address) sats += o.value;
      let conf = 0;
      if (tx.status && tx.status.confirmed) { const tip = +(await (await fetch(h + "/blocks/tip/height", { signal: AbortSignal.timeout(20000) })).text()); conf = tip - tx.status.block_height + 1; }
      return { found: true, success: true, final: conf >= 2, confirmations: conf, received: sats / 1e8, unit: "BTC", time: tx.status && tx.status.block_time ? new Date(tx.status.block_time * 1000).toISOString() : null, source: h.split("/")[2] };
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
async function chainCheck(sub) {
  const m = METHODS[sub.method];
  const fn = { "usdt-trc20": checkTrc20, "usdt-bep20": checkBep20, "btc": checkBtc }[sub.method];
  const r = await fn(sub, m);
  r.checkedAt = new Date().toISOString();
  r.expected = sub.expectedAmount; r.expectedUnit = m.tag;
  if (!r.found) { r.verified = false; return r; }
  const problems = [];
  if (!r.success) problems.push("the transaction failed on-chain");
  if (!(r.received > 0)) problems.push("nothing was sent to our " + m.network + " address in this transaction");
  else if (r.expected != null) {
    const tolerance = m.stable ? 0.01 : r.expected * 0.03; // BTC: allow 3% for price movement
    if (r.received + tolerance < r.expected) problems.push("only " + r.received + " " + r.unit + " arrived, expected " + r.expected + " " + r.unit);
  }
  if (!r.final) problems.push("not enough confirmations yet (" + r.confirmations + ")");
  const dup = await store.findApprovedByTxid(sub.txid, sub.id);
  if (dup) problems.push("this transaction was already approved for submission " + dup.id);
  r.verified = problems.length === 0;
  r.summary = r.verified
    ? "Verified on-chain: " + r.received + " " + r.unit + " received at our " + m.network + " address (" + r.confirmations + (typeof r.confirmations === "number" ? " confirmations" : "") + ")."
    : "Not verified: " + problems.join("; ") + ".";
  return r;
}

/* ------------------------------------------------------------------ */
/* user sessions (Supabase access tokens)                              */
/* ------------------------------------------------------------------ */
const userCache = new Map(); // sha256(token) -> { user, until }
async function authUser(req) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!token || token.length > 4096) return null;
  const k = crypto.createHash("sha256").update(token).digest("hex");
  const hit = userCache.get(k);
  if (hit && hit.until > Date.now()) return hit.user;
  const down = () => Object.assign(new Error("The sign-in service isn't responding. Try again in a moment."), { status: 503 });
  let r;
  try { r = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) }); }
  catch (e) { throw down(); } // network error or timeout
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw down();
  const u = await r.json();
  if (!u || !u.id) return null;
  const user = { id: u.id, email: u.email || "", username: ((u.user_metadata || {}).username || "").slice(0, 40) };
  if (userCache.size > 2000) userCache.clear();
  userCache.set(k, { user, until: Date.now() + 15 * 1000 }); // re-checked with Supabase at most every 15 s per token
  return user;
}
async function requireUser(req, res) {
  if (!AUTH_READY) { send(res, 503, { error: "Sign-in isn't set up on this server yet." }); return null; }
  const u = await authUser(req);
  if (!u) { send(res, 401, { error: "Your session expired. Log in again." }); return null; }
  return u;
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */
const publicView = s => ({ id: s.id, method: s.method, txid: s.txid, status: s.status, createdAt: s.createdAt, updatedAt: s.updatedAt });

async function createSubmission(req, res) {
  const user = await requireUser(req, res); if (!user) return;
  const ip = clientIp(req);
  if (limited("sub:" + ip, 20, 60 * 60 * 1000) || limited("subu:" + user.id, 8, 60 * 60 * 1000)) return send(res, 429, { error: "Too many submissions. Wait a while and try again." });
  const b = await readBody(req);
  const m = METHODS[b.method];
  if (!m) return send(res, 400, { error: "Choose a payment method." });
  let txid = String(b.txid || "").trim().replace(/\s+/g, "");
  if (m.id === "usdt-bep20" && /^[0-9a-f]{64}$/i.test(txid)) txid = "0x" + txid;
  txid = txid.toLowerCase();
  if (!TX_RE[m.id].test(txid)) return send(res, 400, { error: "That transaction ID isn't in the right format for " + m.network + "." });

  const DUP_MSG = "That transaction ID has already been submitted. If it's yours and you need help, contact support.";
  if (await store.findLiveByTxid(txid)) return send(res, 409, { error: DUP_MSG });
  if (await store.countPending() > 5000) return send(res, 503, { error: "We can't take new submissions right now. Try again later." });

  const price = +CONFIG.PAYMENT_PRICE_USD;
  let expectedAmount = null, rate = null;
  if (m.stable) expectedAmount = +price.toFixed(2);
  else { rate = await btcRate(); if (rate) expectedAmount = +(price / rate).toFixed(8); }

  const now = new Date().toISOString();
  const sub = {
    id: "OB-" + crypto.randomBytes(5).toString("hex").toUpperCase(),
    userId: user.id, email: user.email, username: user.username,
    method: m.id, network: m.network, address: m.address,
    txid,
    priceUsd: price, expectedAmount, btcRate: rate,
    quotedAmount: m.stable ? null : (Number.isFinite(+b.quotedAmount) ? +b.quotedAmount : null),
    status: "pending", createdAt: now, updatedAt: now,
    ip: crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16),
    history: [{ at: now, status: "pending", by: "customer" }]
  };
  // One live payment per account: a new transaction ID replaces the user's earlier pending one
  // (done atomically by the store; a duplicate live txid is refused by a unique index).
  let saved;
  try { saved = await store.create(sub); }
  catch (e) { if (e instanceof DuplicateTxError) return send(res, 409, { error: DUP_MSG }); throw e; }
  console.log(`[submission] ${sub.id} ${m.id} ${txid}`);
  send(res, 201, publicView(saved));
}

// The signed-in user's latest submission (ignores ones they replaced), plus their approved
// payment if they have one: that is what shows the download on the purchase page.
async function mySubmission(req, res) {
  const user = await requireUser(req, res); if (!user) return;
  if (limited("me:" + user.id, 120, 60 * 1000)) return send(res, 429, { error: "Too many requests." });
  const [last, approved] = await Promise.all([store.latestForUser(user.id), store.approvedForUser(user.id)]);
  send(res, 200, { submission: last ? publicView(last) : null, approved: approved ? publicView(approved) : null });
}

/* Bot download. Every request is checked here, on the server:
   1. a valid Supabase session (who is asking),
   2. an APPROVED payment whose user_id is that account (pending, rejected,
      replaced or someone else's payment never counts),
   3. then a signed link to the private file, valid for 5 minutes: the bot
      (.ex5), or with {"file":"manual"} its user manual (.pdf).
   The link can't be guessed (it carries a token signed by Supabase), and the
   bucket is private, so the file has no public URL. Approved customers can
   come back for a fresh link any time (e.g. if they lose their copy). */
async function downloadBot(req, res) {
  const ip = clientIp(req);
  if (limited("dlip:" + ip, 60, 15 * 60 * 1000)) return send(res, 429, { error: "Too many download requests. Wait a few minutes and try again." });
  const user = await requireUser(req, res); if (!user) return;
  if (limited("dl:" + user.id, 20, 15 * 60 * 1000)) return send(res, 429, { error: "Too many download requests. Wait a few minutes and try again." });
  const paid = await store.approvedForUser(user.id);
  if (!paid || paid.userId !== user.id || paid.status !== "approved") {
    console.log(`[download] refused, no approved payment: user ${user.id}`);
    return send(res, 403, { error: "Your payment hasn't been confirmed yet. The download unlocks as soon as it is." });
  }
  if (!botStorage) return send(res, 503, { error: "Downloads aren't set up on this server yet. Contact support." });
  const b = await readBody(req).catch(() => ({}));
  const kind = b && b.file === "manual" ? "manual" : "bot"; // the bot (.ex5) or its user manual (.pdf); nothing else can be named
  const file = await botStorage.current(false, kind);
  if (!file) {
    console.error("[download] no " + (kind === "manual" ? ".pdf manual" : ".ex5 file") + " in the " + BUCKET + " bucket. Upload it with: node scripts/upload-bot.js <file>");
    return send(res, 503, { error: "The download isn't available right now. Contact support and we'll sort it out." });
  }
  const url = await botStorage.signedUrl(file.name, LINK_SECONDS);
  console.log(`[download] ${paid.id} ${kind} ${file.name} for user ${user.id}`);
  send(res, 200, { url, fileName: file.name, size: file.size, expiresIn: LINK_SECONDS });
}

function requireAdmin(req, res) {
  if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 24) { send(res, 503, { error: "Admin access isn't configured. Set ADMIN_TOKEN (at least 24 characters) in .env and restart the server." }); return false; }
  const ip = clientIp(req);
  const h = req.headers.authorization || "", tok = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (limited("adminfail:" + ip, 10, 15 * 60 * 1000) && !safeEqual(tok, ADMIN_TOKEN)) { send(res, 429, { error: "Too many attempts. Wait 15 minutes." }); return false; }
  if (!safeEqual(tok, ADMIN_TOKEN)) { send(res, 401, { error: "Wrong admin token." }); return false; }
  buckets.delete("adminfail:" + ip);
  return true;
}
const adminView = s => { const o = Object.assign({}, s); o.explorer = (METHODS[s.method] || {}).explorerTx ? METHODS[s.method].explorerTx + s.txid : null; return o; };

async function adminRoutes(req, res, parts) {
  if (!requireAdmin(req, res)) return;
  if (req.method === "GET" && parts.length === 0) {
    return send(res, 200, { submissions: (await store.list(1000)).map(adminView), price: CONFIG.PAYMENT_PRICE_USD, storage: store.kind });
  }
  if (!/^OB-[0-9A-F]{10}$/.test(parts[0] || "")) return send(res, 404, { error: "Submission not found." });
  const s = await store.get(parts[0]);
  if (!s) return send(res, 404, { error: "Submission not found." });
  if (req.method === "POST" && parts[1] === "verify") {
    let check;
    try { check = await chainCheck(s); }
    catch (e) { check = { verified: false, error: true, summary: "Couldn't reach the blockchain API: " + e.message + ". Try again, or check it on the explorer.", checkedAt: new Date().toISOString() }; }
    const upd = await store.update(s.id, { chainCheck: check, updatedAt: new Date().toISOString() });
    return send(res, 200, adminView(upd));
  }
  if (req.method === "POST" && parts[1] === "status") {
    const b = await readBody(req);
    if (!["approved", "rejected", "pending"].includes(b.status)) return send(res, 400, { error: "Status must be approved, rejected or pending." });
    if (b.status === "approved") {
      const dup = await store.findApprovedByTxid(s.txid, s.id);
      if (dup) return send(res, 409, { error: "This transaction ID is already approved on " + dup.id + "." });
    }
    const now = new Date().toISOString();
    const history = (s.history || []).concat([{ at: now, status: b.status, by: "admin", note: String(b.note || "").slice(0, 300), chainVerified: !!(s.chainCheck && s.chainCheck.verified) }]);
    let upd;
    try { upd = await store.update(s.id, { status: b.status, updatedAt: now, history }); }
    catch (e) { if (e instanceof DuplicateTxError) return send(res, 409, { error: "This transaction ID is already live on another submission." }); throw e; }
    console.log(`[admin] ${s.id} -> ${b.status}`);
    return send(res, 200, adminView(upd));
  }
  send(res, 404, { error: "Not found." });
}

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json" };
const PAGES = { "/purchase": "purchase.html", "/install": "install.html", "/login": "login.html", "/register": "register.html", "/forgot-password": "forgot-password.html", "/reset-password": "reset-password.html", "/admin": "admin.html" };
const VENDOR = { "/vendor/supabase.js": path.join(__dirname, "node_modules", "@supabase", "supabase-js", "dist", "umd", "supabase.js") };
function serveStatic(req, res, pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (clean === "/" || clean === "/index.html" || clean === "/index") { res.writeHead(302, Object.assign({ Location: "/purchase" }, SEC_HEADERS)); return res.end(); }
  if (/\.html$/.test(clean) && PAGES[clean.slice(0, -5)]) { res.writeHead(301, Object.assign({ Location: clean.slice(0, -5) }, SEC_HEADERS)); return res.end(); }
  let file;
  if (PAGES[clean]) file = path.join(PUBLIC_DIR, PAGES[clean]);
  else if (VENDOR[clean]) file = VENDOR[clean];
  if (file) return sendFile(req, res, file);
  try { file = path.join(PUBLIC_DIR, path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "")); } catch (e) { return send(res, 400, { error: "Bad path" }); }
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: "Forbidden" });
  sendFile(req, res, file);
}
function sendFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, Object.assign({ "Content-Type": "text/plain; charset=utf-8" }, SEC_HEADERS)); return res.end("Not found"); }
    const ext = path.extname(file).toLowerCase();
    const lastMod = st.mtime.toUTCString();
    // no-cache + Last-Modified: browsers revalidate each load, so edits to config.js show up immediately
    if (req.headers["if-modified-since"] === lastMod) { res.writeHead(304, Object.assign({ "Cache-Control": "no-cache", "Last-Modified": lastMod }, SEC_HEADERS)); return res.end(); }
    const headers = Object.assign({ "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": st.size, "Cache-Control": "no-cache", "Last-Modified": lastMod }, SEC_HEADERS);
    if (/^(admin|reset-password)\.html$/.test(path.basename(file))) headers["X-Robots-Tag"] = "noindex, nofollow";
    res.writeHead(200, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  try {
    if (p.startsWith("/api/")) {
      const parts = p.slice(5).split("/").filter(Boolean);
      if (req.method === "GET" && parts[0] === "health") return send(res, 200, { ok: true, storage: store.kind, auth: AUTH_READY, downloads: botStorage ? botStorage.known() : false });
      if (parts[0] === "submissions" && parts.length === 1 && req.method === "POST") return await createSubmission(req, res);
      if (parts[0] === "me" && parts[1] === "submission" && parts.length === 2 && req.method === "GET") return await mySubmission(req, res);
      if (parts[0] === "download" && parts.length === 1) return req.method === "POST" ? await downloadBot(req, res) : send(res, 405, { error: "Method not allowed" }, { Allow: "POST" });
      if (parts[0] === "admin" && parts[1] === "submissions") return await adminRoutes(req, res, parts.slice(2));
      return send(res, 404, { error: "Not found." });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });
    serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : "Server error. Try again in a moment." });
  }
});
async function start() {
  // Fail the deploy loudly if the database isn't reachable or the table is missing.
  try { await store.ping(); }
  catch (e) {
    const missing = e.db && (e.db.code === "PGRST205" || e.db.code === "42P01");
    console.error(missing
      ? "\nSTOP: the table public.payment_submissions doesn't exist yet. Run supabase/001_payment_submissions.sql in the Supabase SQL Editor, then redeploy.\n"
      : e.http === 401 || e.http === 403
        ? "\nSTOP: Supabase refused SUPABASE_SERVICE_ROLE_KEY (HTTP " + e.http + "). Check you pasted the secret key for this project.\n"
        : "\nSTOP: can't reach the database: " + e.message + "\n");
    process.exit(1);
  }
  // Bot delivery: make sure the private bucket exists (and is still private). A storage problem
  // is logged but doesn't stop payments from working; downloads just answer "not available".
  if (botStorage) {
    botStorage.ensureBucket()
      .then(r => {
        if (r.created) console.log("Bot downloads: created the private Storage bucket \"" + BUCKET + "\"");
        if (r.madePrivate) console.log("Bot downloads: the \"" + BUCKET + "\" bucket was public; it has been made private again");
        return botStorage.current(true);
      })
      .then(f => {
        const man = botStorage.cache.manual && botStorage.cache.manual.file;
        console.log(f ? "Bot downloads: private bucket \"" + BUCKET + "\" serves " + f.name + (man ? " and " + man.name : " (no .pdf manual yet)") : "Bot downloads: the \"" + BUCKET + "\" bucket has no .ex5 file yet. Upload it with: node scripts/upload-bot.js <file.ex5>");
      })
      .catch(e => console.error("Bot downloads: can't check the \"" + BUCKET + "\" Storage bucket: " + e.message));
  } else console.log("Bot downloads: off (they need SUPABASE_SERVICE_ROLE_KEY and Supabase Storage)");
  server.listen(PORT, HOST, () => {
    const shown = HOST === "0.0.0.0" ? "localhost" : HOST;
    console.log(`ORDERBOOK BOT payments listening on http://${HOST}:${PORT}` + (IS_PROD ? " (production)" : ` — open http://${shown}:${PORT}`));
    console.log("Storage: " + (store.kind === "supabase" ? "Supabase PostgreSQL (payment_submissions)" : "local file " + DB_FILE + " (development only)"));
    console.log(AUTH_READY ? "Sign-in: Supabase at " + SUPABASE_URL : "Sign-in: NOT CONFIGURED (set SUPABASE_URL and SUPABASE_ANON_KEY in public/config.js)");
    console.log("Admin panel: /admin" + (ADMIN_TOKEN.length >= 24 ? "" : "  (disabled: set ADMIN_TOKEN)"));
  });
}
// Render sends SIGTERM before replacing an instance: finish in-flight requests, then exit.
function shutdown(sig) {
  console.log(sig + " received, shutting down");
  server.close(() => store.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 10000).unref();
}
if (require.main === module) {
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  start();
}

// exported for tests only
module.exports = { checkTrc20, checkBep20, checkBtc, tronToHex20 };
