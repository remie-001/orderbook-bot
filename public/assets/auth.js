/* ORDERBOOK BOT — shared Supabase Auth helpers, used by every page.
   Sessions are kept by supabase-js (access token + refresh token, refreshed
   automatically). "Remember me" decides where they're kept:
   on  -> localStorage   (stays signed in after the browser closes)
   off -> sessionStorage (signed out when this tab/browser session ends)   */
(function () {
  "use strict";
  var C = window.ORDERBOOK_CONFIG || {};
  var REMEMBER_KEY = "obb_remember";
  var STORAGE_KEY = "obb-auth";

  function ls() { try { return window.localStorage; } catch (e) { return null; } }
  function ss() { try { return window.sessionStorage; } catch (e) { return null; } }
  function remembered() { var l = ls(); try { return !l || l.getItem(REMEMBER_KEY) !== "0"; } catch (e) { return true; } }

  // storage adapter: reads from either store, writes to the one "remember me" picked
  var storage = {
    getItem: function (k) { var v = null; try { v = (ls() && ls().getItem(k)) || (ss() && ss().getItem(k)); } catch (e) {} return v; },
    setItem: function (k, v) {
      try {
        var keep = remembered() ? ls() : ss(), drop = remembered() ? ss() : ls();
        if (drop) drop.removeItem(k);
        if (keep) keep.setItem(k, v);
      } catch (e) {}
    },
    removeItem: function (k) { try { if (ls()) ls().removeItem(k); if (ss()) ss().removeItem(k); } catch (e) {} }
  };

  var configured = /^https:\/\/[^\s/]+/.test(C.SUPABASE_URL || "") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(C.SUPABASE_URL || "");
  configured = configured && !!(C.SUPABASE_ANON_KEY || "").trim() && !!window.supabase;

  var client = configured ? window.supabase.createClient(C.SUPABASE_URL.replace(/\/+$/, ""), C.SUPABASE_ANON_KEY.trim(), {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit", storage: storage, storageKey: STORAGE_KEY }
  }) : null;

  // Only same-site paths are allowed as a post-login destination.
  function safeNext(n) { return typeof n === "string" && /^\/(?!\/)[\w\-\/?=&.%]*$/.test(n) ? n : "/purchase"; }
  function param(name) { try { return new URLSearchParams(location.search).get(name); } catch (e) { return null; } }

  function username(user) {
    if (!user) return C.DISPLAY_NAME || "";
    var m = user.user_metadata || {};
    return (m.username || "").trim() || C.DISPLAY_NAME || (user.email || "").split("@")[0];
  }

  function getSession() {
    if (!client) return Promise.resolve(null);
    return client.auth.getSession().then(function (r) { return (r && r.data && r.data.session) || null; }).catch(function () { return null; });
  }

  // Validates the session with Supabase (catches deleted users / revoked sessions), not just local storage.
  function getUser() {
    if (!client) return Promise.resolve(null);
    return getSession().then(function (s) {
      if (!s) return null;
      return client.auth.getUser().then(function (r) {
        if (r.error || !r.data || !r.data.user) {
          var status = r.error && r.error.status;
          if (status === 401 || status === 403 || (r.error && /session|jwt|token/i.test(r.error.message || ""))) { getUser.expired = true; return client.auth.signOut({ scope: "local" }).then(function () { return null; }); }
          return s.user; // Supabase unreachable: fall back to the stored session; the API re-checks it anyway
        }
        return r.data.user;
      });
    });
  }

  function toLogin(reason) {
    var q = "?next=" + encodeURIComponent(location.pathname + location.search);
    if (reason) q += "&" + reason + "=1";
    location.replace("/login" + q);
  }

  // For protected pages: resolves with the user, or sends the visitor to /login.
  function requireUser() {
    if (!client) { toLogin("setup"); return new Promise(function () {}); }
    return getUser().then(function (u) {
      if (!u) { toLogin(getUser.expired ? "expired" : ""); return new Promise(function () {}); }
      // signed out elsewhere (another tab, logout, refresh token expired) -> back to login
      client.auth.onAuthStateChange(function (event, session) {
        if (window.__obbLoggingOut) return; // signOut() does its own redirect
        if (event === "SIGNED_OUT" || !session) toLogin("expired");
      });
      return u;
    });
  }

  // For login/register pages: signed-in visitors skip straight to the purchase page.
  function redirectIfSignedIn() {
    if (!client) return Promise.resolve();
    return getUser().then(function (u) { if (u) location.replace(safeNext(param("next"))); });
  }

  function signOut() {
    window.__obbLoggingOut = true;
    var done = function () { storage.removeItem(STORAGE_KEY); location.replace("/login?out=1"); };
    if (!client) return done();
    return client.auth.signOut({ scope: "local" }).catch(function () {}).then(done);
  }

  function accessToken() { return getSession().then(function (s) { return s ? s.access_token : null; }); }

  function setRemember(on) { try { if (ls()) ls().setItem(REMEMBER_KEY, on ? "1" : "0"); } catch (e) {} }

  // Supabase error -> plain-language message
  function errorMessage(err) {
    if (!err) return "Something went wrong. Try again.";
    var code = err.code || "", msg = err.message || "";
    var MAP = {
      invalid_credentials: "That email and password don't match. Check them and try again.",
      email_not_confirmed: "This account can't log in yet. Contact support and we'll activate it for you.",
      user_already_exists: "An account with that email already exists. Log in instead.",
      email_exists: "An account with that email already exists. Log in instead.",
      weak_password: "That password is too weak. Use at least 8 characters with a mix of letters and numbers.",
      same_password: "Choose a password that's different from your current one.",
      email_address_invalid: "Enter a valid email address.",
      validation_failed: "Check the details you entered and try again.",
      signup_disabled: "New accounts are switched off right now.",
      email_provider_disabled: "Email sign-in is switched off right now.",
      over_email_send_rate_limit: "Too many emails sent. Wait a few minutes before trying again.",
      over_request_rate_limit: "Too many attempts. Wait a few minutes, then try again.",
      session_expired: "Your session expired. Log in again.",
      session_not_found: "Your session expired. Log in again.",
      user_not_found: "There's no account for that email."
    };
    if (MAP[code]) return MAP[code];
    if (/invalid login credentials/i.test(msg)) return MAP.invalid_credentials;
    if (/already registered|already exists/i.test(msg)) return MAP.user_already_exists;
    if (/email not confirmed/i.test(msg)) return MAP.email_not_confirmed;
    if (/rate limit/i.test(msg)) return MAP.over_request_rate_limit;
    if (err.name === "AuthRetryableFetchError" || /fetch|network|load failed/i.test(msg)) return "Can't reach the sign-in service. Check your connection and try again.";
    return msg || "Something went wrong. Try again.";
  }

  window.OBAuth = {
    configured: configured, client: client, username: username, getUser: getUser, getSession: getSession,
    requireUser: requireUser, redirectIfSignedIn: redirectIfSignedIn, signOut: signOut, accessToken: accessToken,
    setRemember: setRemember, remembered: remembered, errorMessage: errorMessage, safeNext: safeNext, param: param, toLogin: toLogin
  };
})();
