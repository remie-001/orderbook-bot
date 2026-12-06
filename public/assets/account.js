/* ORDERBOOK BOT — login, registration, forgot-password and reset-password pages */
(function () {
  "use strict";
  var C = window.ORDERBOOK_CONFIG || {}, A = window.OBAuth;
  var page = document.body.getAttribute("data-page");
  var $ = function (id) { return document.getElementById(id); };
  var app = $("app");
  var reveal = function () { app.classList.remove("boot"); };

  /* ---------- shared bits ---------- */
  document.querySelectorAll(".brandName").forEach(function (el) { el.textContent = C.BRAND_NAME || "ORDERBOOK BOT"; });
  var TG = (C.TELEGRAM_SUPPORT_URL || "").trim();
  if (/^https:\/\/\S+$/i.test(TG)) document.querySelectorAll("[data-tg]").forEach(function (a) { a.href = TG; a.classList.remove("hidden"); });

  var toast = function (m) { var t = $("toast"); t.textContent = m; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(function () { t.classList.remove("on"); }, 2400); };
  var showAlert = function (msg, ok) { var a = $("alert"); a.textContent = msg; a.className = "alert " + (ok ? "alert-ok" : "alert-err"); };
  var clearAlert = function () { var a = $("alert"); a.className = "hidden"; a.textContent = ""; };
  var setLoading = function (on) { var b = $("btn"); b.disabled = on; b.classList.toggle("loading", on); };
  var bad = function (id, msg) { var el = $(id); el.setAttribute("aria-invalid", "true"); el.focus(); showAlert(msg); return false; };
  document.querySelectorAll(".inp").forEach(function (el) { el.addEventListener("input", function () { el.removeAttribute("aria-invalid"); }); });

  // show / hide password
  document.querySelectorAll("[data-toggle]").forEach(function (b) {
    b.addEventListener("click", function () {
      var inp = $(b.getAttribute("data-toggle")), show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.textContent = show ? "Hide" : "Show";
      b.setAttribute("aria-pressed", show);
      b.setAttribute("aria-label", (show ? "Hide" : "Show") + " password");
    });
    b.setAttribute("aria-label", "Show password");
  });

  // keep ?next= when moving between login and register
  var next = A.param("next");
  if (next) document.querySelectorAll('a[href="/register"], a[href="/login"]').forEach(function (a) { a.href = a.getAttribute("href") + "?next=" + encodeURIComponent(A.safeNext(next)); });

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var USER_RE = /^[A-Za-z0-9_]{3,24}$/;
  function passwordProblem(p) {
    if (p.length < 8) return "Use a password with at least 8 characters.";
    if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) return "Use both letters and numbers in your password.";
    if (p.length > 72) return "Use a password of 72 characters or fewer.";
    return "";
  }

  if (!A.configured) {
    reveal();
    showAlert("Sign-in isn't set up yet. Add your Supabase project URL and anon key to public/config.js (see README), then reload this page.");
    $("btn").disabled = true;
    return;
  }

  /* ---------- login ---------- */
  if (page === "login") {
    A.redirectIfSignedIn().then(reveal);
    $("remember").checked = A.remembered();
    if (A.param("out")) showAlert("You've been logged out.", true);
    else if (A.param("expired")) showAlert("Your session expired. Log in again to continue.");
    else if (A.param("reset")) showAlert("Your password has been changed. Log in with your new password.", true);
    if (A.param("email")) $("email").value = A.param("email");

    $("form").addEventListener("submit", function (e) {
      e.preventDefault(); clearAlert();
      var email = $("email").value.trim(), password = $("password").value;
      if (!EMAIL_RE.test(email)) return bad("email", "Enter a valid email address.");
      if (!password) return bad("password", "Enter your password.");
      A.setRemember($("remember").checked);
      setLoading(true);
      A.client.auth.signInWithPassword({ email: email, password: password }).then(function (r) {
        if (r.error) { setLoading(false); $("password").value = ""; return bad("password", A.errorMessage(r.error)); }
        showAlert("Logged in. Taking you to the purchase page…", true);
        location.replace(A.safeNext(next));
      }).catch(function (err) { setLoading(false); showAlert(A.errorMessage(err)); });
    });
    return;
  }

  /* ---------- register ---------- */
  if (page === "register") {
    A.redirectIfSignedIn().then(reveal);
    $("form").addEventListener("submit", function (e) {
      e.preventDefault(); clearAlert();
      var username = $("username").value.trim(), email = $("email").value.trim(), password = $("password").value, confirm = $("confirm").value;
      if (!USER_RE.test(username)) return bad("username", "Choose a username of 3 to 24 characters, using letters, numbers and underscores.");
      if (!EMAIL_RE.test(email)) return bad("email", "Enter a valid email address.");
      var pp = passwordProblem(password); if (pp) return bad("password", pp);
      if (password !== confirm) return bad("confirm", "The passwords don't match.");
      A.setRemember(true);
      setLoading(true);
      // No email confirmation step: Supabase returns a session straight away and the customer is logged in.
      A.client.auth.signUp({ email: email, password: password, options: { data: { username: username } } }).then(function (r) {
        if (r.error) { setLoading(false); return bad(/password/i.test(r.error.code || "") ? "password" : "email", A.errorMessage(r.error)); }
        var u = r.data && r.data.user;
        // Supabase signals an email that's already registered either with an error (handled above) or a user with no identities.
        if (u && Array.isArray(u.identities) && u.identities.length === 0) { setLoading(false); return bad("email", "An account with that email already exists. Log in instead, or reset your password."); }
        // No session means "Confirm email" is still switched on in Supabase; try logging in so the customer isn't left waiting for an email.
        return (r.data.session ? Promise.resolve(r) : A.client.auth.signInWithPassword({ email: email, password: password })).then(function (s) {
          if (s.error || !s.data || !s.data.session) { setLoading(false); return showAlert(s.error ? A.errorMessage(s.error) : "Your account was created, but we couldn't log you in. Try logging in."); }
          showAlert("Account created. Taking you to the purchase page…", true);
          location.replace(A.safeNext(next));
        });
      }).catch(function (err) { setLoading(false); showAlert(A.errorMessage(err)); });
    });
    return;
  }

  /* ---------- forgot password ---------- */
  if (page === "forgot-password") {
    reveal();
    if (A.param("email")) $("email").value = A.param("email");
    if (A.param("invalid")) showAlert("That reset link is invalid or has expired. Request a new one below.");
    $("form").addEventListener("submit", function (e) {
      e.preventDefault(); clearAlert();
      var email = $("email").value.trim();
      if (!EMAIL_RE.test(email)) return bad("email", "Enter a valid email address.");
      setLoading(true);
      A.client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + "/reset-password" }).then(function (r) {
        setLoading(false);
        if (r.error && !/user_not_found/.test(r.error.code || "")) return showAlert(A.errorMessage(r.error));
        // Same message whether or not the account exists, so the form can't be used to discover accounts.
        showAlert("If there's an account for " + email + ", a reset link is on its way. It can take a minute; check your spam folder too.", true);
      }).catch(function (err) { setLoading(false); showAlert(A.errorMessage(err)); });
    });
    return;
  }

  /* ---------- reset password (landing page of the emailed link) ---------- */
  if (page === "reset-password") {
    var hash = location.hash || "";
    var recovering = /type=recovery/.test(hash);
    var ready = false;
    A.client.auth.onAuthStateChange(function (event, session) {
      if (event === "PASSWORD_RECOVERY" || (session && recovering)) { ready = true; reveal(); }
    });
    setTimeout(function () {
      A.getSession().then(function (s) {
        if (s && (ready || recovering)) { ready = true; reveal(); return; }
        if (s) { ready = true; reveal(); return; } // a signed-in user can also change their password here
        location.replace("/forgot-password?invalid=1");
      });
    }, 600);

    $("form").addEventListener("submit", function (e) {
      e.preventDefault(); clearAlert();
      if (!ready) return showAlert("This reset link isn't valid any more. Request a new one.");
      var password = $("password").value, confirm = $("confirm").value;
      var pp = passwordProblem(password); if (pp) return bad("password", pp);
      if (password !== confirm) return bad("confirm", "The passwords don't match.");
      setLoading(true);
      A.client.auth.updateUser({ password: password }).then(function (r) {
        if (r.error) { setLoading(false); return bad("password", A.errorMessage(r.error)); }
        showAlert("Password changed.", true);
        // sign out everywhere so the old password's sessions stop working, then log in fresh
        return A.client.auth.signOut({ scope: "global" }).catch(function () {}).then(function () { location.replace("/login?reset=1"); });
      }).catch(function (err) { setLoading(false); showAlert(A.errorMessage(err)); });
    });
  }
})();
