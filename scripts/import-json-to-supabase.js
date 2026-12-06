/* One-off: copy payment records from data/submissions.json into Supabase.
   Safe to run more than once: records already in Supabase (same id) are skipped.

   Usage (PowerShell), from the project folder:
     $env:SUPABASE_SERVICE_ROLE_KEY = "sb_secret_..."; npm run import-json
   or put SUPABASE_SERVICE_ROLE_KEY in .env and run:  npm run import-json
   Optional: a different file path as the first argument.                    */
"use strict";
const fs = require("fs");
const path = require("path");
const { SupabaseStore, DuplicateTxError } = require("../lib/store");

// same .env loader as the server
try {
  for (const line of fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch (e) {}

const CONFIG = require("../public/config.js");
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "").trim();
const file = path.resolve(process.argv[2] || path.join(__dirname, "..", "data", "submissions.json"));

(async () => {
  if (!key) { console.error("Set SUPABASE_SERVICE_ROLE_KEY first (the secret key, server-side only)."); process.exit(1); }
  if (!fs.existsSync(file)) { console.log("Nothing to import: " + file + " doesn't exist."); return; }
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const rows = Array.isArray(data.submissions) ? data.submissions : [];
  if (!rows.length) { console.log("Nothing to import: no submissions in " + file + "."); return; }

  const store = new SupabaseStore(CONFIG.SUPABASE_URL, key);
  await store.ping();
  let added = 0, skipped = 0, failed = 0;
  for (const s of rows) {
    // records from before accounts existed kept the customer's contact in "contact"
    const rec = Object.assign({}, s, { email: s.email || s.contact || null, history: Array.isArray(s.history) ? s.history : [] });
    try {
      let r;
      try { r = await store.upsertRaw(rec); }
      catch (e) {
        if (e.db && e.db.code === "23503") { rec.userId = null; r = await store.upsertRaw(rec); } // account no longer exists in Supabase Auth
        else throw e;
      }
      if (Array.isArray(r) && r.length) added++; else skipped++;
    } catch (e) {
      failed++;
      console.error("  " + s.id + ": " + (e instanceof DuplicateTxError ? "transaction ID already live on another record" : e.message));
    }
  }
  console.log(`Imported ${added}, already there ${skipped}, failed ${failed} (of ${rows.length}).`);
  if (!failed) console.log("Done. Keep " + path.basename(file) + " as a backup until you've checked the records in /admin.");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.message); process.exit(1); });
