#!/usr/bin/env node
/* Upload the compiled ORDERBOOK BOT Expert Advisor (.ex5), and optionally its
   user manual (.pdf), to the PRIVATE Supabase Storage bucket "bot-downloads",
   then prove the setup is safe:

     node scripts/upload-bot.js "C:\path\to\ORDERBOOK V1.0.ex5" "C:\path\to\manual.pdf"

   Needs SUPABASE_SERVICE_ROLE_KEY (the server-only secret key) in .env or the
   environment, and SUPABASE_URL in public/config.js. The key is only sent to
   Supabase and never printed.

   After uploading, it checks that:
     - the bucket is private,
     - the file has no public URL and can't be read without the secret key,
     - a signed link downloads a byte-for-byte identical file (SHA-256),
     - a signed link stops working once it expires.
   To release a new version later, run it again with the new file: customers
   always get the newest .ex5 in the bucket.                                   */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { BotStorage, BUCKET, MAX_FILE_BYTES, kindOf } = require("../lib/botfile");

const ROOT = path.join(__dirname, "..");
(function loadDotEnv(file) {
  try {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch (e) { /* no .env */ }
})(path.join(ROOT, ".env"));

const CONFIG = require("../public/config.js");
const URL_ = String(CONFIG.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const ANON = String(CONFIG.SUPABASE_ANON_KEY || "").trim();
const KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "").trim();
const sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const die = m => { console.error("\nSTOP: " + m + "\n"); process.exit(1); };

// Supabase Storage only accepts plain characters in object names (no emoji), so tidy the name.
const storedName = n => n.replace(/[^\w\s!\-.*'()&$@=;:+,]/g, "").replace(/\s+/g, " ").trim();

(async () => {
  const args = process.argv.slice(2);
  const skipExpiry = args.includes("--skip-expiry-check");
  const files = args.filter(a => !a.startsWith("--"));
  if (!files.length) die('Give the file(s) to upload:  node scripts/upload-bot.js "C:\path\to\ORDERBOOK V1.0.ex5" ["C:\path\to\manual.pdf"]');
  if (!URL_) die("SUPABASE_URL is empty in public/config.js.");
  if (!KEY) die("SUPABASE_SERVICE_ROLE_KEY isn't set (in .env or the environment). It's the server-only secret key from Supabase > Project Settings > API Keys.");
  if (KEY === ANON || /^sb_publishable_/.test(KEY)) die("SUPABASE_SERVICE_ROLE_KEY is the public publishable key. Use the SECRET key.");

  const items = files.map(file => {
    const abs = path.resolve(file);
    const kind = kindOf(abs);
    if (!kind) die("That isn't the bot (.ex5) or its manual (.pdf): " + abs);
    if (abs.startsWith(path.join(ROOT, "public") + path.sep)) die("Paid files must never be inside the public folder.");
    let bytes;
    try { bytes = fs.readFileSync(abs); } catch (e) { die("Can't read " + abs + ": " + e.message); }
    if (!bytes.length) die("The file is empty: " + abs);
    if (bytes.length > MAX_FILE_BYTES) die("The file is larger than " + MAX_FILE_BYTES / 1048576 + " MB: " + abs);
    if (kind === "bot" && bytes.subarray(0, 3).toString("latin1") !== "EX5") die("That doesn't look like a compiled MT5 Expert Advisor (no EX5 header): " + abs);
    if (kind === "manual" && bytes.subarray(0, 5).toString("latin1") !== "%PDF-") die("That doesn't look like a PDF: " + abs);
    const name = storedName(path.basename(abs));
    if (!kindOf(name) || name.length < 5) die("Can't make a valid storage name from " + path.basename(abs));
    return { abs, kind, bytes, name, hash: sha256(bytes) };
  });
  if (new Set(items.map(i => i.kind)).size !== items.length) die("Give at most one .ex5 and one .pdf.");

  const st = new BotStorage(URL_, KEY);
  const results = [];
  const check = (label, pass, detail) => { results.push(pass); console.log((pass ? "  PASS  " : "  FAIL  ") + label + (detail ? "  (" + detail + ")" : "")); };

  console.log("Bucket \"" + BUCKET + "\"");
  const b = await st.ensureBucket();
  console.log("  " + (b.created ? "created (private)" : b.madePrivate ? "was public, made private" : "already exists"));
  const info = await st.bucketInfo();
  check("bucket is private", info && info.public === false, "public=" + (info && info.public));

  for (const it of items) {
    const { name, bytes, hash, kind } = it;
    console.log("\n" + (kind === "bot" ? "Bot" : "Manual") + ": " + it.abs);
    console.log("  stored as " + name + ", " + bytes.length.toLocaleString("en-US") + " bytes, SHA-256 " + hash);
    await st.upload(name, bytes);
    const listed = (await st.list()).find(f => f.name === name);
    check("file is in the bucket", !!listed, listed ? listed.size + " bytes" : "not listed");
    check("stored size matches", listed && listed.size === bytes.length);
    const current = await st.current(true, kind);
    check("it's the " + (kind === "bot" ? "bot" : "manual") + " customers will get (newest " + (kind === "bot" ? ".ex5" : ".pdf") + ")", current && current.name === name, current && current.name);

    const objPath = st.objectPath(name);
    let r = await fetch(URL_ + "/storage/v1/object/public/" + objPath);
    check("no public URL (public link refused)", !r.ok, "HTTP " + r.status);
    r = await fetch(URL_ + "/storage/v1/object/" + objPath);
    check("can't download without a key", !r.ok, "HTTP " + r.status);
    if (ANON) {
      r = await fetch(URL_ + "/storage/v1/object/authenticated/" + objPath, { headers: { apikey: ANON } });
      check("the public (publishable) key can't read it", !r.ok, "HTTP " + r.status);
    }
    const link = await st.signedUrl(name, 60);
    check("signed link carries an unguessable token", /[?&]token=[\w-]+\.[\w-]+\.[\w-]+/.test(link));
    r = await fetch(link);
    const got = Buffer.from(await r.arrayBuffer());
    check("signed link downloads the file", r.ok, "HTTP " + r.status + ", " + got.length + " bytes");
    check("downloaded file is identical (SHA-256)", sha256(got) === hash, sha256(got));
    check("browser saves it as a download", /attachment/i.test(r.headers.get("content-disposition") || ""), r.headers.get("content-disposition") || "no Content-Disposition");
    const tampered = link.replace(/token=([\w-]+\.[\w-]+\.)([\w-]+)/, (m, a, sig) => "token=" + a + (sig[0] === "A" ? "B" : "A") + sig.slice(1));
    r = await fetch(tampered);
    check("a tampered token is refused", !r.ok, "HTTP " + r.status);
  }

  if (!skipExpiry) {
    console.log("\nExpiry");
    const short = await st.signedUrl(items[0].name, 2);
    let r = await fetch(short);
    check("a fresh 2-second link works", r.ok, "HTTP " + r.status);
    await sleep(5000);
    r = await fetch(short);
    check("signed link stops working after it expires", !r.ok, "HTTP " + r.status);
  }

  const failed = results.filter(x => !x).length;
  console.log("\n" + (failed ? failed + " CHECK(S) FAILED" : "ALL CHECKS PASSED: " + items.map(i => i.name).join(" and ") + " stored privately in \"" + BUCKET + "\", delivered only through signed links."));
  process.exit(failed ? 1 : 0);
})().catch(e => die(e.message));
