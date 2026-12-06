/* ORDERBOOK BOT sign-in page: five-candle onboarding chart.
   Candles grow one after another, hold, fade gently and replay after a pause.
   Purely decorative timing: without this script, or with "reduce motion"
   switched on, the chart is shown complete and still.                    */
(function () {
  "use strict";
  var chart = document.querySelector("[data-candles]");
  if (!chart || !window.matchMedia) return;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var N = chart.children.length;
  var GROW = 900;   // ms per candle (matches --g in styles.css)
  var HOLD = 6500;  // fully built chart stays on screen
  var FADE = 900;   // gentle fade-out
  var GAP = 900;    // empty pause before replaying
  var timer = null, running = false;

  function later(fn, ms) { clearTimeout(timer); timer = setTimeout(fn, ms); }
  function cycle() {
    chart.classList.remove("play", "out");
    void chart.offsetWidth;            // restart from the empty state
    chart.classList.add("play");
    later(function () {
      chart.classList.add("out");
      later(cycle, FADE + GAP);
    }, N * GROW + HOLD);
  }
  function start() {
    if (running || reduce.matches) return;
    running = true;
    chart.classList.add("anim");
    later(cycle, 250);
  }
  function stop(showStatic) {
    running = false; clearTimeout(timer);
    chart.classList.remove("out");
    if (showStatic) chart.classList.remove("anim", "play");
  }

  // Wait until the page is revealed (account.js keeps it hidden while it checks for an existing session).
  var app = document.getElementById("app");
  function whenVisible(fn) {
    if (!app || !app.classList.contains("boot")) return fn();
    var mo = new MutationObserver(function () { if (!app.classList.contains("boot")) { mo.disconnect(); fn(); } });
    mo.observe(app, { attributes: true, attributeFilter: ["class"] });
  }
  whenVisible(start);

  // Don't animate in a background tab; show the finished chart when coming back, then carry on.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop(false);
    else if (!reduce.matches && chart.classList.contains("anim")) { running = true; chart.classList.add("play"); chart.classList.remove("out"); later(function () { chart.classList.add("out"); later(cycle, FADE + GAP); }, HOLD); }
  });
  var onPref = function () { if (reduce.matches) stop(true); else whenVisible(start); };
  if (reduce.addEventListener) reduce.addEventListener("change", onPref); else if (reduce.addListener) reduce.addListener(onPref);
})();
