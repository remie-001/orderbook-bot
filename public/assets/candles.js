/* ORDERBOOK BOT sign-in page: five-candle onboarding chart.
   The candles grow one after another ONCE when the page opens, then the chart
   stays still. Nothing replays it (no loop, no restart on tab switch or focus).
   Without this script, or with "reduce motion" on, the chart is shown complete. */
(function () {
  "use strict";
  var chart = document.querySelector("[data-candles]");
  if (!chart || !window.matchMedia) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  var GROW = 850; // ms per candle (matches --g in styles.css)
  var done = false;

  function play() {
    if (done) return;
    done = true;
    chart.classList.add("anim");          // hidden starting state
    void chart.offsetWidth;
    requestAnimationFrame(function () {
      chart.classList.add("play");        // candles grow in sequence
      // after the last candle and its label settle, drop the animation classes:
      // the chart is left in its plain, static, complete state for good
      setTimeout(function () { chart.classList.remove("anim", "play"); }, chart.children.length * GROW + 900);
    });
  }

  // account.js keeps the page hidden while it checks for an existing session; start once it's shown.
  var app = document.getElementById("app");
  if (!app || !app.classList.contains("boot")) return play();
  chart.classList.add("anim"); // keep candles hidden until the page is revealed
  var mo = new MutationObserver(function () {
    if (!app.classList.contains("boot")) { mo.disconnect(); play(); }
  });
  mo.observe(app, { attributes: true, attributeFilter: ["class"] });
})();
