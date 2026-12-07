/* ORDERBOOK BOT purchase page. All settings come from config.js.
   Only signed-in users can see it: auth.js sends everyone else to /login. */
(function () {
  "use strict";
  var C = window.ORDERBOOK_CONFIG;
  var A = window.OBAuth;
  var METHODS = C.METHODS;
  var API = "/api";
  var $ = function (id) { return document.getElementById(id); };

  var USD_PRICE = +C.PAYMENT_PRICE_USD > 0 ? +C.PAYMENT_PRICE_USD : null;
  var BTC_RATE = null;      // number once loaded, false if every source failed and none loaded before
  var BTC_AT = null;        // when the rate was last loaded
  var sel = 0;
  var pollTimer = null;

  /* ---------- helpers ---------- */
  var toast = function (m) { var t = $("toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(function () { t.classList.remove("on"); }, 2200); };
  var copy = function (txt) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(txt).catch(fallback);
    return Promise.resolve(fallback());
    function fallback() { var t = document.createElement("textarea"); t.value = txt; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } finally { t.remove(); } }
  };
  var flashBtn = function (b, txt) { var o = b.dataset.o || (b.dataset.o = b.textContent); b.textContent = txt; clearTimeout(b._h); b._h = setTimeout(function () { b.textContent = o; }, 1800); };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var fmtUsd = function (n) { return "$" + (n % 1 ? n.toFixed(2) : String(n)); };
  var fmtTime = function (d) { return new Date(d).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); };
  var methodLabel = function (m) { return m.tag + " on " + m.network; };
  var byId = function (id) { for (var i = 0; i < METHODS.length; i++) if (METHODS[i].id === id) return METHODS[i]; return null; };

  /* ---------- brand + support link ---------- */
  document.title = "Purchase | " + C.BRAND_NAME;
  $("brandName").textContent = C.BRAND_NAME;
  $("who").textContent = "";
  var TG = (C.TELEGRAM_SUPPORT_URL || "").trim();
  var hasTg = /^https:\/\/\S+$/i.test(TG);
  if (hasTg) {
    document.querySelectorAll("[data-tg]").forEach(function (a) { a.href = TG; a.classList.remove("hidden"); });
    $("helpSoon").classList.add("hidden");
  } else {
    document.querySelectorAll(".tg-or").forEach(function (s) { s.classList.add("hidden"); });
  }
  if (USD_PRICE) $("lede").textContent = "One time payment of " + fmtUsd(USD_PRICE) + ", sent in crypto. Once it's sent, paste the transaction ID below.";

  /* ---------- coin tabs ---------- */
  $("coins").innerHTML = METHODS.map(function (m, i) {
    return '<button type="button" class="coin" role="tab" id="tab-' + esc(m.id) + '" data-coin="' + i + '" aria-controls="tk" aria-selected="' + (i === 0) + '" tabindex="' + (i === 0 ? 0 : -1) + '" aria-label="' + esc(m.tag + " on " + m.network) + '">' +
      '<i style="background:' + esc(m.color) + '"></i><span class="ct"><span>' + esc(m.tag) + '</span><small>' + esc(m.short) + '</small></span></button>';
  }).join("");
  $("coins").addEventListener("click", function (e) { var b = e.target.closest("[data-coin]"); if (b) pick(+b.dataset.coin); });
  $("coins").addEventListener("keydown", function (e) {
    var n;
    if (e.key === "ArrowRight") n = (sel + 1) % METHODS.length;
    else if (e.key === "ArrowLeft") n = (sel + METHODS.length - 1) % METHODS.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = METHODS.length - 1;
    else return;
    e.preventDefault(); pick(n); document.querySelector('[data-coin="' + n + '"]').focus();
  });
  function pick(i) {
    sel = i;
    document.querySelectorAll("[data-coin]").forEach(function (b) { var on = +b.dataset.coin === i; b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; });
    $("tk").setAttribute("aria-labelledby", "tab-" + METHODS[i].id);
    renderTicket();
  }

  /* ---------- ticket ---------- */
  function amountFor(m) {
    if (!USD_PRICE) return null;
    var rate = m.stable ? 1 : BTC_RATE;
    return rate ? (USD_PRICE / rate).toFixed(m.decimals) : null;
  }
  function qrSvg(text) {
    var mod = window.OBQR(text), n = mod.length, q = 3, d = "";
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (mod[r][c]) d += "M" + (c + q) + " " + (r + q) + "h1v1h-1z";
    return '<svg viewBox="0 0 ' + (n + q * 2) + " " + (n + q * 2) + '" shape-rendering="crispEdges" role="img" aria-label="QR code of the ' + esc(METHODS[sel].tag + " " + METHODS[sel].short) + ' wallet address"><path fill="#0a0a0a" d="' + d + '"/></svg>';
  }
  function renderTicket() {
    var m = METHODS[sel], a = amountFor(m);
    if (a) $("amt").innerHTML = esc(a) + '<span class="u">' + esc(m.tag) + "</span>";
    else if (!USD_PRICE) $("amt").innerHTML = '<span class="na">Price not set</span>';
    else if (!m.stable && BTC_RATE === false) $("amt").innerHTML = '<span class="na">Rate unavailable</span>';
    else $("amt").textContent = "…";
    $("copyAmt").disabled = !a;

    var note = "";
    if (!m.stable && USD_PRICE) {
      if (a) note = "Worked out from the live BTC price ($" + Math.round(BTC_RATE).toLocaleString("en-US") + " per BTC" + (BTC_AT ? ", updated " + BTC_AT.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "") + "). Refreshes every minute.";
      else if (BTC_RATE === false) note = "We couldn't load the live BTC price, so we can't show a BTC amount right now. Pay with USDT, or try again in a minute.";
      else note = "Loading the live BTC price…";
    }
    $("amtNote").textContent = note;

    $("net").textContent = m.network;

    var el = $("addr"), qr = $("qr");
    if (m.address) {
      el.textContent = m.address; el.classList.remove("empty");
      qr.className = "qr-tile";
      try { qr.innerHTML = qrSvg(m.address); } catch (e) { qr.className = "qr-tile off"; qr.textContent = "QR code unavailable"; }
    } else {
      el.textContent = "This address isn't set up yet." + (hasTg ? " Message us on Telegram to pay with " + m.tag + "." : "");
      el.classList.add("empty"); qr.className = "qr-tile off"; qr.textContent = "No address yet";
    }
    $("copyAddr").disabled = !m.address;
  }

  $("copyAmt").addEventListener("click", function (e) {
    var m = METHODS[sel], a = amountFor(m), b = e.currentTarget; if (!a) return;
    copy(a).then(function () { flashBtn(b, "Copied"); toast("Amount copied: " + a + " " + m.tag); });
  });
  $("copyAddr").addEventListener("click", function (e) {
    var m = METHODS[sel], b = e.currentTarget; if (!m.address) return;
    copy(m.address).then(function () { flashBtn(b, "Copied"); toast((m.stable ? m.tag + " " + m.short : m.tag) + " address copied. Send on " + m.network + " only."); });
  });
  if (navigator.clipboard && navigator.clipboard.readText) {
    $("pasteTx").classList.remove("hidden");
    $("pasteTx").addEventListener("click", function () {
      navigator.clipboard.readText().then(function (t) { t = (t || "").trim(); if (t) { $("txid").value = t; clearField($("txid")); } $("txid").focus(); })
        .catch(function () { $("txid").focus(); toast("Paste blocked by your browser. Long-press the box to paste instead."); });
    });
  }
  pick(0);

  /* ---------- live BTC price ---------- */
  function getJson(url) {
    var ctl = "AbortController" in window ? new AbortController() : null;
    var t = ctl && setTimeout(function () { ctl.abort(); }, 8000);
    return fetch(url, { signal: ctl ? ctl.signal : undefined, cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .finally(function () { clearTimeout(t); });
  }
  var BTC_SOURCES = [
    function () { return getJson("https://api.coinbase.com/v2/prices/BTC-USD/spot").then(function (j) { return +j.data.amount; }); },
    function () { return getJson("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd").then(function (j) { return +j.bitcoin.usd; }); },
    function () { return getJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD").then(function (j) { var k = Object.keys(j.result)[0]; return +j.result[k].c[0]; }); }
  ];
  function loadBtc() {
    var i = 0;
    (function next() {
      if (i >= BTC_SOURCES.length) { if (!BTC_RATE) BTC_RATE = false; renderTicket(); return; }
      BTC_SOURCES[i++]().then(function (p) {
        if (p > 1000 && p < 10000000) { BTC_RATE = p; BTC_AT = new Date(); renderTicket(); } else next();
      }).catch(next);
    })();
  }
  loadBtc(); setInterval(loadBtc, 60000);

  /* ---------- transaction ID form ---------- */
  var TX_RULES = {
    "usdt-trc20": { re: /^[0-9a-f]{64}$/i, msg: "That doesn't look like a TRON transaction ID. It should be 64 characters, using only the numbers 0–9 and letters a–f." },
    "usdt-bep20": { re: /^0x[0-9a-f]{64}$/i, msg: "That doesn't look like a BNB Smart Chain transaction hash. It should start with 0x followed by 64 characters (0–9, a–f)." },
    "btc": { re: /^[0-9a-f]{64}$/i, msg: "That doesn't look like a Bitcoin transaction ID. It should be 64 characters, using only the numbers 0–9 and letters a–f." }
  };
  function normaliseTx(id, tx) {
    tx = tx.replace(/\s+/g, "");
    var m = tx.match(/(?:tx|transaction)\/(?:#\/)?((?:0x)?[0-9a-fA-F]{64})/); // pasted an explorer link
    if (m) tx = m[1];
    if (id === "usdt-bep20" && /^[0-9a-f]{64}$/i.test(tx)) tx = "0x" + tx;
    return tx;
  }
  var setLoading = function (btn, on) { btn.disabled = on; btn.classList.toggle("loading", on); };
  var showAlert = function (msg, ok) { var a = $("alert"); a.textContent = msg; a.className = "alert " + (ok ? "alert-ok" : "alert-err"); };
  var clearAlert = function () { $("alert").className = "hidden"; $("alert").textContent = ""; };
  var markField = function (el) { el.setAttribute("aria-invalid", "true"); el.focus(); };
  var clearField = function (el) { el.removeAttribute("aria-invalid"); };
  $("txid").addEventListener("input", function () { clearField($("txid")); });

  // fetch with the user's Supabase access token; a 401 means the session is gone
  function api(path, opts) {
    opts = opts || {};
    return A.accessToken().then(function (tok) {
      if (!tok) { A.toLogin("expired"); throw new Error("Your session expired. Log in again."); }
      opts.headers = Object.assign({ "Authorization": "Bearer " + tok }, opts.body ? { "Content-Type": "application/json" } : {});
      opts.cache = "no-store";
      return fetch(API + path, opts);
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) { A.client.auth.signOut({ scope: "local" }).finally(function () { A.toLogin("expired"); }); throw new Error("Your session expired. Log in again."); }
        return { ok: r.ok, status: r.status, j: j };
      });
    });
  }

  $("form").addEventListener("submit", function (e) {
    e.preventDefault();
    clearAlert();
    var m = METHODS[sel];
    var txid = normaliseTx(m.id, $("txid").value.trim());
    if (!txid) { markField($("txid")); return showAlert("Paste the transaction ID from your wallet or exchange history."); }
    if (!TX_RULES[m.id].re.test(txid)) {
      markField($("txid"));
      if (m.id !== "usdt-bep20" && /^0x[0-9a-f]{64}$/i.test(txid)) return showAlert("That looks like a BNB Smart Chain transaction (it starts with 0x). If you paid with USDT on BEP-20, choose the USDT BEP-20 tab above and submit again.");
      return showAlert(TX_RULES[m.id].msg);
    }
    $("txid").value = txid;
    var btn = $("btn"); setLoading(btn, true);
    var body = { method: m.id, txid: txid };
    if (!m.stable && amountFor(m)) { body.quotedAmount = amountFor(m); body.quotedRate = BTC_RATE; }
    api("/submissions", { method: "POST", body: JSON.stringify(body) })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j.error || "The server couldn't save your transaction ID (error " + res.status + "). Try again in a moment.");
        $("rejNote").classList.add("hidden");
        showReceipt(res.j);
        $("form").reset(); $("done").focus();
        toast("Sent for confirmation");
        startPolling();
      })
      .catch(function (err) {
        var msg = err && err.message;
        if (!msg || /Failed to fetch|NetworkError|Load failed/i.test(msg)) msg = "Can't reach the payment server. Check your connection and try again" + (hasTg ? ", or message us on Telegram." : ".");
        showAlert("Couldn't send your transaction ID. " + msg);
      })
      .finally(function () { setLoading(btn, false); });
  });

  /* ---------- receipt ---------- */
  function showReceipt(s) {
    var m = byId(s.method);
    $("doneTx").textContent = s.txid;
    $("doneCoin").textContent = m ? methodLabel(m) : s.method;
    $("doneTime").textContent = fmtTime(s.createdAt);
    $("doneRef").textContent = s.id;
    if (s.status === "approved") return showReady(s);
    $("doneStatus").innerHTML = '<span class="wait">Waiting for confirmation</span>';
    $("doneTitle").textContent = "Payment sent for confirmation";
    $("doneMsg").textContent = "We'll check it on the blockchain and confirm your purchase. This page updates by itself once it's confirmed, so you can leave it open or log in again later.";
    $("again").classList.remove("hidden");
    $("form").classList.add("hidden"); $("done").classList.remove("hidden");
  }
  function showForm() { $("done").classList.add("hidden"); $("form").classList.remove("hidden"); clearAlert(); }

  /* ---------- approved: the bot is ready to download ---------- */
  var readyShown = false;
  function showReady(s, first) {
    stopPolling();
    $("readyRef").textContent = s.id;
    $("readyTx").textContent = s.txid;
    $("readyTime").textContent = fmtTime(s.updatedAt || s.createdAt);
    if (readyShown) return;
    readyShown = true;
    document.title = "Your bot is ready | " + C.BRAND_NAME;
    $("payFlow").classList.add("hidden");
    $("ready").classList.remove("hidden");
    if (!first) { toast("Payment confirmed. Your bot is ready to download."); $("readyTitle").focus(); } // it was approved while this page was open
  }
  var dlAlert = function (msg) { var a = $("dlAlert"); a.textContent = msg; a.className = msg ? "alert alert-err" : "hidden"; };
  // The server checks the session and the approved payment, then hands back a 5-minute signed link.
  // kind: "bot" (the .ex5) or "manual" (the PDF user manual).
  function download(kind, btn) {
    dlAlert(""); setLoading(btn, true);
    api("/download", { method: "POST", body: JSON.stringify({ file: kind }) })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j.error || "The download couldn't start (error " + res.status + "). Try again in a moment.");
        if (!/^https:\/\//.test(res.j.url || "") && !/^http:\/\/127\.0\.0\.1[:/]/.test(res.j.url || "")) throw new Error("The download link wasn't valid. Try again, or contact support.");
        if (kind === "bot" && res.j.fileName) $("fileName").textContent = res.j.fileName;
        toast(kind === "manual" ? "The user manual is downloading" : "Your download is starting");
        window.location.assign(res.j.url); // the file is sent as an attachment, so this page stays open
      })
      .catch(function (err) {
        var msg = err && err.message;
        if (!msg || /Failed to fetch|NetworkError|Load failed/i.test(msg)) msg = "Can't reach the server. Check your connection and try again.";
        dlAlert(msg + " Need help? Message @orderbook_admin on Telegram.");
      })
      .finally(function () { setLoading(btn, false); });
  }
  $("dlBtn").addEventListener("click", function () { download("bot", $("dlBtn")); });
  $("manualBtn").addEventListener("click", function () { download("manual", $("manualBtn")); });

  // The latest submission on this account, so returning users see where it stands.
  function refreshStatus(first) {
    return api("/me/submission").then(function (res) {
      if (!res.ok) return;
      if (res.j.approved) return showReady(res.j.approved, first); // an approved payment unlocks the download
      var d = res.j.submission;
      if (!d) { stopPolling(); return; }
      if (d.status === "rejected") { stopPolling(); if (first || !$("done").classList.contains("hidden")) { showForm(); $("rejNote").classList.remove("hidden"); } return; }
      showReceipt(d);
      if (d.status === "pending" && !pollTimer) startPolling();
    }).catch(function () {});
  }
  function startPolling() { stopPolling(); pollTimer = setInterval(function () { if (!document.hidden) refreshStatus(); }, 20000); }
  function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && pollTimer) refreshStatus(); });

  $("again").addEventListener("click", function () { stopPolling(); showForm(); $("txid").focus(); });
  $("out").addEventListener("click", function () { $("out").disabled = true; A.signOut(); });

  /* ---------- session gate ---------- */
  A.requireUser().then(function (user) {
    $("who").textContent = A.username(user);
    $("who").title = user.email || "";
    $("app").classList.remove("boot");
    if (/#$/.test(location.href) || /access_token=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search); // tidy the URL after an email link
    refreshStatus(true);
  });
})();
