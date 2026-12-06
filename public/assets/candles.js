/* ORDERBOOK BOT sign-in page: five-candle onboarding chart.
   The candles grow one after another ONCE when the page opens, then the chart
   stays still. Nothing replays it: no loop, no restart on tab switch, focus,
   resize or rotation. The chart's size comes from CSS alone, so rotating the
   device re-lays it out without touching the animation.
   Works the same in portrait and landscape: nothing here depends on screen
   size, orientation or scroll position.
   Without this script, or with "reduce motion" on, the chart is shown complete. */
(function () {
  "use strict";
  var chart = document.querySelector("[data-candles]");
  if (!chart) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  var GROW = 850;                                 // ms per candle (matches --g in styles.css)
  var TOTAL = chart.children.length * GROW + 900; // last candle grown and its label settled
  var started = false;

  // Leave the chart in its plain, complete state for good.
  function finish() { chart.classList.remove("anim", "play"); }

  function go() {
    if (chart.classList.contains("play")) return;
    chart.classList.add("play"); // candles grow in sequence
    setTimeout(finish, TOTAL);
  }

  function play() {
    if (started) return;
    started = true;
    chart.classList.add("anim");  // hidden starting state
    void chart.offsetWidth;       // commit it so the change to "play" transitions
    if (document.hidden) {
      // opened in a background tab: play when the visitor actually looks at it
      var onShow = function () {
        if (document.hidden) return;
        document.removeEventListener("visibilitychange", onShow);
        go();
      };
      document.addEventListener("visibilitychange", onShow);
      return;
    }
    // next frame normally; the timer covers browsers or webviews that hold back frames
    if (window.requestAnimationFrame) requestAnimationFrame(go);
    setTimeout(go, 60);
  }

  // account.js keeps the page hidden while it checks for an existing session; start once it's shown.
  var app = document.getElementById("app");
  if (!app || !app.classList.contains("boot") || !window.MutationObserver) return play();
  chart.classList.add("anim"); // keep candles hidden until the page is revealed
  var mo = new MutationObserver(function () {
    if (!app.classList.contains("boot")) { mo.disconnect(); play(); }
  });
  mo.observe(app, { attributes: true, attributeFilter: ["class"] });
})();
