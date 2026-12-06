/* ORDERBOOK BOT payments admin. The token is kept only for this browser tab (sessionStorage). */
(function () {
  "use strict";
  var C = window.ORDERBOOK_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = "obb_admin";
  var token = null, rows = [], filter = "pending";
  try { token = sessionStorage.getItem(TOKEN_KEY); } catch (e) {}

  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var toast = function (m) { var t = $("toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(function () { t.classList.remove("on"); }, 2400); };
  var when = function (d) { return d ? new Date(d).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—"; };
  var method = function (id) { for (var i = 0; i < C.METHODS.length; i++) if (C.METHODS[i].id === id) return C.METHODS[i]; return { tag: id, network: "" }; };
  var LABEL = { pending: "Waiting", approved: "Approved", rejected: "Rejected", superseded: "Replaced" };

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Authorization": "Bearer " + token }, opts.body ? { "Content-Type": "application/json" } : {});
    return fetch("api/admin/submissions" + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) lock();
        if (!r.ok) throw new Error(j.error || "Error " + r.status);
        return j;
      });
    });
  }
  function lock() { token = null; try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} $("panel").classList.add("hidden"); $("out").classList.add("hidden"); $("login").classList.remove("hidden"); }

  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var t = $("token").value.trim(); if (!t) return;
    var b = $("loginBtn"); b.disabled = true; b.classList.add("loading");
    token = t;
    load().then(function () { try { sessionStorage.setItem(TOKEN_KEY, t); } catch (err) {} $("token").value = ""; $("loginAlert").className = "hidden"; })
      .catch(function (err) { token = null; var a = $("loginAlert"); a.textContent = err.message; a.className = "alert alert-err"; })
      .finally(function () { b.disabled = false; b.classList.remove("loading"); });
  });
  $("out").addEventListener("click", lock);
  $("reload").addEventListener("click", function (e) { var b = e.currentTarget; b.classList.add("loading"); load().catch(function (err) { toast(err.message); }).finally(function () { b.classList.remove("loading"); }); });
  document.querySelector(".adm-filter").addEventListener("click", function (e) {
    var b = e.target.closest("[data-f]"); if (!b) return;
    filter = b.dataset.f;
    document.querySelectorAll("[data-f]").forEach(function (x) { x.setAttribute("aria-selected", x === b); });
    render();
  });

  function load() {
    return api("").then(function (j) {
      rows = j.submissions;
      $("login").classList.add("hidden"); $("panel").classList.remove("hidden"); $("out").classList.remove("hidden");
      render();
    });
  }
  function render() {
    var n = { pending: 0, approved: 0, rejected: 0 };
    rows.forEach(function (s) { if (n[s.status] != null) n[s.status]++; });
    $("counts").textContent = n.pending + " waiting · " + n.approved + " approved · " + n.rejected + " rejected. Price $" + C.PAYMENT_PRICE_USD + ".";
    var list = rows.filter(function (s) { return filter === "all" || s.status === filter; });
    if (!list.length) { $("list").innerHTML = '<div class="surface adm-empty">Nothing here.</div>'; return; }
    $("list").innerHTML = list.map(card).join("");
  }
  function card(s) {
    var m = method(s.method), ck = s.chainCheck;
    var exp = s.expectedAmount != null ? s.expectedAmount + " " + m.tag + (s.btcRate ? " (BTC at $" + Math.round(s.btcRate).toLocaleString("en-US") + ")" : "") : "Unknown (no BTC rate at submission)";
    var chk = ck ? '<div class="chk alert ' + (ck.verified ? "alert-ok" : "alert-err") + '">' + esc(ck.summary) + (ck.time ? " Sent " + esc(when(ck.time)) + "." : "") + ' <span class="faint">Checked ' + esc(when(ck.checkedAt)) + ".</span></div>" : "";
    var actions = s.status === "superseded" ? "" :
      '<div class="sub-act">' +
      '<button type="button" class="btn btn-line btn-sm" data-act="verify" data-id="' + esc(s.id) + '"><span class="spin"></span><span>Check on blockchain</span></button>' +
      (s.explorer ? '<a class="btn btn-line btn-sm" href="' + esc(s.explorer) + '" target="_blank" rel="noopener noreferrer">Open in explorer</a>' : "") +
      (s.status !== "approved" ? '<button type="button" class="btn btn-go btn-sm" data-act="approved" data-id="' + esc(s.id) + '">Approve</button>' : "") +
      (s.status !== "rejected" ? '<button type="button" class="btn btn-stop btn-sm" data-act="rejected" data-id="' + esc(s.id) + '">Reject</button>' : "") +
      (s.status !== "pending" ? '<button type="button" class="btn btn-line btn-sm" data-act="pending" data-id="' + esc(s.id) + '">Back to waiting</button>' : "") +
      "</div>";
    return '<article class="surface sub">' +
      '<div class="sub-top"><b class="mono">' + esc(s.id) + '</b><span class="chip ' + esc(s.status) + '">' + esc(LABEL[s.status] || s.status) + "</span></div>" +
      "<dl>" +
      "<dt>Method</dt><dd>" + esc(m.tag + " · " + (s.network || m.network)) + "</dd>" +
      "<dt>Expected</dt><dd>" + esc(exp) + "</dd>" +
      '<dt>Transaction</dt><dd class="mono">' + esc(s.txid) + "</dd>" +
      '<dt>Paid to</dt><dd class="mono">' + esc(s.address) + "</dd>" +
      "<dt>Customer</dt><dd>" + esc((s.username ? s.username + " · " : "") + (s.email || s.contact || "")) + "</dd>" +
      "<dt>Submitted</dt><dd>" + esc(when(s.createdAt)) + "</dd>" +
      "</dl>" + chk + actions + "</article>";
  }

  $("list").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]"); if (!b) return;
    var id = b.dataset.id, act = b.dataset.act, s = rows.filter(function (x) { return x.id === id; })[0];
    if (act === "approved") {
      var ok = s.chainCheck && s.chainCheck.verified;
      if (!confirm(ok ? "Approve " + id + "? The customer will see “Payment confirmed”." : "The on-chain check hasn't verified " + id + ". Approve anyway? Only do this if you've confirmed the payment yourself.")) return;
    }
    if (act === "rejected" && !confirm("Reject " + id + "? The customer will be asked to check their transaction ID.")) return;
    b.disabled = true; b.classList.add("loading");
    var req = act === "verify" ? api("/" + encodeURIComponent(id) + "/verify", { method: "POST" })
      : api("/" + encodeURIComponent(id) + "/status", { method: "POST", body: JSON.stringify({ status: act }) });
    req.then(function (upd) {
      rows = rows.map(function (x) { return x.id === upd.id ? upd : x; });
      render();
      toast(act === "verify" ? (upd.chainCheck.verified ? "Verified on-chain" : "Not verified, see details") : id + " marked " + (LABEL[act] || act).toLowerCase());
    }).catch(function (err) { toast(err.message); b.disabled = false; b.classList.remove("loading"); });
  });

  if (token) load().catch(function () { lock(); });
})();
