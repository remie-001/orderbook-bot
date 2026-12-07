/* Payment submission storage.
   - SupabaseStore: Supabase PostgreSQL through its REST API, using the
     SERVER-ONLY secret / service_role key. Used whenever
     SUPABASE_SERVICE_ROLE_KEY is set. This is what production uses.
   - FileStore: data/submissions.json. Local development only; on Render the
     disk is wiped on every deploy, so the server refuses it in production.

   Both expose the same async methods and the same record shape (camelCase):
   { id, userId, email, username, method, network, address, txid, priceUsd,
     expectedAmount, btcRate, quotedAmount, status, ip, chainCheck, history,
     createdAt, updatedAt }                                                  */
"use strict";
const fs = require("fs");
const path = require("path");

class DuplicateTxError extends Error { constructor() { super("duplicate txid"); this.code = "DUPLICATE_TX"; } }

/* ---------------------------------------------------------------- file */
class FileStore {
  constructor(file) {
    this.kind = "file";
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = { submissions: [] };
    try { this.db = JSON.parse(fs.readFileSync(file, "utf8")); if (!Array.isArray(this.db.submissions)) this.db.submissions = []; }
    catch (e) { if (e.code !== "ENOENT") throw new Error("Can't read " + file + ": " + e.message); }
    this.writing = Promise.resolve();
  }
  save() {
    const snapshot = JSON.stringify(this.db, null, 2), file = this.file;
    this.writing = this.writing.then(() => new Promise((res, rej) => {
      const tmp = file + ".tmp";
      fs.writeFile(tmp, snapshot, { mode: 0o600 }, err => err ? rej(err) : fs.rename(tmp, file, e => e ? rej(e) : res()));
    }));
    return this.writing;
  }
  async ping() { return true; }
  async findLiveByTxid(txid) { return this.db.submissions.find(s => s.txid === txid && (s.status === "pending" || s.status === "approved")) || null; }
  async findApprovedByTxid(txid, exceptId) { return this.db.submissions.find(s => s.id !== exceptId && s.txid === txid && s.status === "approved") || null; }
  async countPending() { return this.db.submissions.filter(s => s.status === "pending").length; }
  async create(sub) {
    if (await this.findLiveByTxid(sub.txid)) throw new DuplicateTxError();
    const now = sub.createdAt;
    for (const old of this.db.submissions) {
      if (old.userId === sub.userId && old.status === "pending") { old.status = "superseded"; old.updatedAt = now; old.history.push({ at: now, status: "superseded", by: "customer", note: "replaced by " + sub.id }); }
    }
    this.db.submissions.push(sub);
    await this.save();
    return sub;
  }
  async latestForUser(userId) {
    const mine = this.db.submissions.filter(s => s.userId === userId && s.status !== "superseded");
    return mine[mine.length - 1] || null;
  }
  // The account's approved payment, if any (this is what unlocks the bot download).
  async approvedForUser(userId) {
    const mine = this.db.submissions.filter(s => s.userId === userId && s.status === "approved");
    return mine[mine.length - 1] || null;
  }
  async list(limit = 1000) { return this.db.submissions.slice(-limit).reverse(); }
  async get(id) { return this.db.submissions.find(s => s.id === id) || null; }
  async update(id, patch) {
    const s = await this.get(id); if (!s) return null;
    Object.assign(s, patch);
    await this.save();
    return s;
  }
  async close() { await this.writing; }
}

/* ------------------------------------------------------------ supabase */
const COLS = {
  id: "id", userId: "user_id", email: "email", username: "username", method: "method", network: "network",
  address: "address", txid: "txid", priceUsd: "price_usd", expectedAmount: "expected_amount", btcRate: "btc_rate",
  quotedAmount: "quoted_amount", status: "status", ip: "ip_hash", chainCheck: "chain_check", history: "history",
  createdAt: "created_at", updatedAt: "updated_at"
};
const NUMERIC = new Set(["priceUsd", "expectedAmount", "btcRate", "quotedAmount"]);
function fromRow(r) {
  if (!r) return null;
  const o = {};
  for (const [k, c] of Object.entries(COLS)) {
    let v = r[c];
    if (NUMERIC.has(k) && v != null) v = Number(v);
    if (k === "history" && !Array.isArray(v)) v = [];
    o[k] = v === undefined ? null : v;
  }
  return o;
}
function toRow(o) { const r = {}; for (const [k, v] of Object.entries(o)) if (COLS[k]) r[COLS[k]] = v; return r; }

class SupabaseStore {
  constructor(url, serviceKey) {
    this.kind = "supabase";
    this.base = url.replace(/\/+$/, "") + "/rest/v1";
    this.key = serviceKey;
  }
  async req(method, pathAndQuery, body, extraHeaders) {
    const headers = Object.assign({ apikey: this.key, Accept: "application/json" }, extraHeaders || {});
    // Legacy JWT service_role keys go in Authorization too; new sb_secret_ keys only in apikey.
    if (!/^sb_secret_/.test(this.key)) headers.Authorization = "Bearer " + this.key;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let r;
    try {
      r = await fetch(this.base + pathAndQuery, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    } catch (e) { throw Object.assign(new Error("Can't reach the database right now. Try again in a moment."), { status: 503, cause: e }); }
    const text = await r.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) {}
    if (!r.ok) {
      if (json && json.code === "23505") throw new DuplicateTxError();
      const err = new Error("Database error " + r.status + (json && json.message ? ": " + json.message : ""));
      err.status = 503; err.db = json; err.http = r.status;
      throw err;
    }
    return json;
  }
  q(s) { return encodeURIComponent(s); }
  async ping() { await this.req("GET", "/payment_submissions?select=id&limit=1"); return true; }
  async findLiveByTxid(txid) {
    const rows = await this.req("GET", "/payment_submissions?select=*&txid=eq." + this.q(txid) + "&status=in.(pending,approved)&limit=1");
    return fromRow(rows[0]);
  }
  async findApprovedByTxid(txid, exceptId) {
    const rows = await this.req("GET", "/payment_submissions?select=*&txid=eq." + this.q(txid) + "&status=eq.approved&id=neq." + this.q(exceptId) + "&limit=1");
    return fromRow(rows[0]);
  }
  async countPending() {
    const rows = await this.req("GET", "/payment_submissions?select=id&status=eq.pending&limit=5001");
    return rows.length;
  }
  async create(sub) {
    const row = toRow(sub);
    const r = await this.req("POST", "/rpc/create_payment_submission", { p: row });
    return fromRow(Array.isArray(r) ? r[0] : r);
  }
  async latestForUser(userId) {
    const rows = await this.req("GET", "/payment_submissions?select=*&user_id=eq." + this.q(userId) + "&status=neq.superseded&order=created_at.desc&limit=1");
    return fromRow(rows[0]);
  }
  // The account's approved payment, if any (this is what unlocks the bot download).
  async approvedForUser(userId) {
    const rows = await this.req("GET", "/payment_submissions?select=*&user_id=eq." + this.q(userId) + "&status=eq.approved&order=updated_at.desc&limit=1");
    return fromRow(rows[0]);
  }
  async list(limit = 1000) {
    const rows = await this.req("GET", "/payment_submissions?select=*&order=created_at.desc&limit=" + (limit | 0));
    return rows.map(fromRow);
  }
  async get(id) {
    const rows = await this.req("GET", "/payment_submissions?select=*&id=eq." + this.q(id) + "&limit=1");
    return fromRow(rows[0]);
  }
  async update(id, patch) {
    const row = toRow(patch);
    delete row.id;
    const rows = await this.req("PATCH", "/payment_submissions?id=eq." + this.q(id), row, { Prefer: "return=representation" });
    return fromRow(rows[0]);
  }
  // used by the one-off JSON import
  async upsertRaw(sub) {
    return this.req("POST", "/payment_submissions?on_conflict=id", toRow(sub), { Prefer: "resolution=ignore-duplicates,return=representation" });
  }
  async close() {}
}

module.exports = { FileStore, SupabaseStore, DuplicateTxError, toRow, fromRow };
