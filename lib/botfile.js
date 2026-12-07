/* ORDERBOOK BOT file delivery: the compiled Expert Advisor (.ex5) lives in a
   PRIVATE Supabase Storage bucket. Only the server can read it (with the
   server-only secret key), and customers only ever get a short-lived signed
   link, created after the server has checked their payment was approved.

   - The bucket is created private if it doesn't exist, and switched back to
     private if anyone ever made it public.
   - Two kinds of file are delivered: the bot (the newest .ex5 in the bucket)
     and its user manual (the newest .pdf). A new version is released by
     uploading it (scripts/upload-bot.js); no code change needed.
   - The files are never in ./public and never in Git.                       */
"use strict";

const BUCKET = "bot-downloads";
const LINK_SECONDS = 300;             // signed links work for 5 minutes
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const KINDS = { bot: /\.ex5$/i, manual: /\.pdf$/i };   // what customers can download
const kindOf = name => Object.keys(KINDS).find(k => KINDS[k].test(name || "")) || null;

class BotStorage {
  constructor(url, serviceKey, bucket = BUCKET) {
    this.base = url.replace(/\/+$/, "") + "/storage/v1";
    this.key = serviceKey;
    this.bucket = bucket;
    this.cache = {};   // kind -> { at, file }
  }
  headers(extra) {
    const h = Object.assign({ apikey: this.key }, extra || {});
    // Same rule as the database: legacy JWT keys also go in Authorization, new sb_secret_ keys only in apikey.
    if (!/^sb_secret_/.test(this.key)) h.Authorization = "Bearer " + this.key;
    return h;
  }
  async req(method, p, { body, raw, headers, timeout } = {}) {
    let r;
    try {
      r = await fetch(this.base + p, {
        method,
        headers: this.headers(Object.assign(body !== undefined ? { "Content-Type": "application/json" } : {}, headers || {})),
        body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout || 15000)
      });
    } catch (e) { throw Object.assign(new Error("Can't reach file storage right now. Try again in a moment."), { status: 503, cause: e }); }
    const text = await r.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (e) {}
    if (!r.ok) {
      const err = new Error("Storage error " + r.status + (json && (json.message || json.error) ? ": " + (json.message || json.error) : ""));
      err.status = 503; err.http = r.status; err.body = json;
      throw err;
    }
    return json;
  }
  objectPath(name) { return encodeURIComponent(this.bucket) + "/" + name.split("/").map(encodeURIComponent).join("/"); }

  // Bucket exists and is private. Creates it (private) when missing.
  async ensureBucket() {
    let b = null;
    try { b = await this.req("GET", "/bucket/" + encodeURIComponent(this.bucket)); }
    catch (e) {
      const notFound = e.http === 404 || (e.http === 400 && /not.?found/i.test(JSON.stringify(e.body || "")));
      if (!notFound) throw e;
    }
    if (!b) {
      await this.req("POST", "/bucket", { body: { id: this.bucket, name: this.bucket, public: false, file_size_limit: MAX_FILE_BYTES } });
      return { created: true, madePrivate: false };
    }
    if (b.public) {
      await this.req("PUT", "/bucket/" + encodeURIComponent(this.bucket), { body: { id: this.bucket, name: this.bucket, public: false, file_size_limit: b.file_size_limit || MAX_FILE_BYTES } });
      return { created: false, madePrivate: true };
    }
    return { created: false, madePrivate: false };
  }
  async bucketInfo() { return this.req("GET", "/bucket/" + encodeURIComponent(this.bucket)); }

  // The deliverable files in the bucket (.ex5 and .pdf), newest first: [{ name, kind, size, updatedAt }]
  async list() {
    const rows = await this.req("POST", "/object/list/" + encodeURIComponent(this.bucket), { body: { prefix: "", limit: 100, offset: 0, sortBy: { column: "updated_at", order: "desc" } } });
    return (rows || [])
      .filter(o => o && o.id && kindOf(o.name))
      .map(o => ({ name: o.name, kind: kindOf(o.name), size: o.metadata && +o.metadata.size || null, updatedAt: o.updated_at || o.created_at || null }));
  }
  // The file customers get. Cached for a minute once found; "no file yet" is always re-checked,
  // so a freshly uploaded file is served straight away.
  async current(fresh, kind = "bot") {
    const c = this.cache[kind];
    if (!fresh && c && c.file && Date.now() - c.at < 60000) return c.file;
    const all = await this.list(), now = Date.now();
    for (const k of Object.keys(KINDS)) this.cache[k] = { at: now, file: all.find(f => f.kind === k) || null };
    return this.cache[kind].file;
  }
  // Last known state without waiting (for /api/health); refreshes in the background when stale.
  known(kind = "bot") {
    const c = this.cache[kind];
    if (!c || !c.file || Date.now() - c.at > 60000) {
      if (!this.refreshing) this.refreshing = this.current(true).catch(() => {}).finally(() => { this.refreshing = null; });
    }
    return c ? !!c.file : null;
  }
  // A one-off link to download `name`, valid for `seconds`. The browser saves it as `name`.
  async signedUrl(name, seconds = LINK_SECONDS) {
    const j = await this.req("POST", "/object/sign/" + this.objectPath(name), { body: { expiresIn: seconds } });
    const rel = j && (j.signedURL || j.signedUrl);
    if (!rel || !/[?&]token=/.test(rel)) throw Object.assign(new Error("Storage didn't return a signed link."), { status: 503 });
    // Supabase returns the path unencoded (a name like "ORDERBOOK V1.0.ex5" has a space); normalise it either way.
    let path = rel; try { path = decodeURI(rel); } catch (e) {}
    return this.base + encodeURI((path.startsWith("/") ? "" : "/") + path) + "&download=" + encodeURIComponent(name.split("/").pop());
  }
  async upload(name, bytes) {
    if (!kindOf(name)) throw new Error("Only the bot (.ex5) and its manual (.pdf) can be uploaded.");
    if (bytes.length > MAX_FILE_BYTES) throw new Error("The file is larger than " + (MAX_FILE_BYTES / 1048576) + " MB.");
    const type = kindOf(name) === "manual" ? "application/pdf" : "application/octet-stream";
    const r = await this.req("POST", "/object/" + this.objectPath(name), { raw: bytes, headers: { "Content-Type": type, "x-upsert": "true" }, timeout: 120000 });
    this.cache = {};
    return r;
  }
}

module.exports = { BotStorage, BUCKET, LINK_SECONDS, MAX_FILE_BYTES, KINDS, kindOf };
