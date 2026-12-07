/* =====================================================================
   ORDERBOOK BOT — PAYMENT CONFIGURATION
   ---------------------------------------------------------------------
   This is the ONE place to change the brand, price, wallet addresses
   and support link. Both the purchase page and the server read it.

   - Paste addresses exactly as your wallet shows them. They are never
     shortened or changed by the page.
   - TELEGRAM_SUPPORT_URL: leave "" until you have a link. While it is
     empty the Telegram buttons are hidden and the support box shows
     "Support link coming soon". Paste a full https://t.me/... link to
     turn them on.
   - SUPABASE_URL / SUPABASE_ANON_KEY: from your Supabase project,
     Project Settings > API. Use the "anon" / "publishable" key ONLY.
     Never paste the "service_role" / "secret" key here: the server
     refuses to start if you do.
   - Nothing secret belongs in this file: it is sent to every visitor.
     The admin token lives in the server's environment (see README).
   ===================================================================== */
(function (root) {
  var CONFIG = {
    BRAND_NAME: "ORDERBOOK BOT",
    DISPLAY_NAME: "oderbookbot",   // shown in the header when an account has no username
    PAYMENT_PRICE_USD: 130,
    TELEGRAM_SUPPORT_URL: "https://t.me/orderbook_admin",

    // Supabase Auth (login, registration, password reset)
    SUPABASE_URL: "https://slsxljdhbkzimekrmfki.supabase.co",               // e.g. "https://abcdefghijkl.supabase.co"
    SUPABASE_ANON_KEY: "sb_publishable_F-8bdbAIjZ3iBcojXgDzhQ_tsdCvan3",          // public anon / publishable key

    // The three payment methods, in tab order.
    // id is stored with every submission. Don't rename an id once
    // customers have started paying, or older records lose their label.
    METHODS: [
      {
        id: "usdt-trc20",
        tag: "USDT",
        short: "TRC-20",
        name: "Tether (USDT) on TRON",
        network: "TRON (TRC-20)",
        color: "#26a17b",
        stable: true,
        decimals: 2,
        address: "TLwZgwxViBpK5PgFm3pnTDjvz4vkRVQWHp",
        explorerTx: "https://tronscan.org/#/transaction/"
      },
      {
        id: "usdt-bep20",
        tag: "USDT",
        short: "BEP-20",
        name: "Tether (USDT) on BNB Smart Chain",
        network: "BNB Smart Chain (BEP-20)",
        color: "#f3ba2f",
        stable: true,
        decimals: 2,
        address: "0x71cfdcfd987c461c8b54f8f9909dc958528e05c6",
        explorerTx: "https://bscscan.com/tx/"
      },
      {
        id: "btc",
        tag: "BTC",
        short: "Bitcoin",
        name: "Bitcoin (BTC)",
        network: "Bitcoin",
        color: "#f7931a",
        stable: false,
        decimals: 8,
        address: "1Br3ss5AyWydNgXRXvAbrXpBFE8zJ8bPpJ",
        explorerTx: "https://mempool.space/tx/"
      }
    ]
  };

  if (typeof module === "object" && module.exports) module.exports = CONFIG;
  else root.ORDERBOOK_CONFIG = CONFIG;
})(this);
