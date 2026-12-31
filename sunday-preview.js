/* ==========================================================
   tala — TEMPORARY Sunday Special preview  (open the site with ?sunday)

   Lets us test the Sunday Special design on any day. It runs entirely
   in this browser: it doesn't touch the server, your real game for
   today, your streak, or the leaderboard.

   Uses the Jan 3, 2027 puzzle. Remove this file (and its <script> tag
   in index.html) once real Sunday Specials are served by the server.
   ========================================================== */

(function () {
  "use strict";
  if (!new URLSearchParams(location.search).has("sunday")) return;

  const SPECIAL = {
    preview: true,
    theme: "New Year's",
    emoji: "🎆",
    setup: "Five friends line up for the New Year's countdown photo in spots numbered 1 to 5. The five friends are Ava, Ben, Cara, Dev, and Eli.",
    rules: [
      "Dev and Ben are not next to each other.",
      "Ben is in an even-numbered spot.",
      "Eli is not in spot 5.",
      "Cara is at one of the ends.",
      "The spot numbers of Ben and Eli add up to 7.",
    ],
    steps: [
      { q: "Which spot must Ben be in?", a: 4 },
      { q: "How many of the five friends could be in spot 5?", a: 2 },
      { q: "If Cara is in spot 1, which spot is Dev in?", a: 2 },
      { q: "How many different arrangements follow all the rules?", a: 3 },
    ],
  };
  window.TALA_SPECIAL = SPECIAL;

  // ---- A pretend server that lives in this browser ----
  const ORDER = ["green", "yellow", "blue", "pink"];
  const KEY = "tala:sunday-preview-server";
  let plays;
  try { plays = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { plays = {}; }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(plays)); } catch { /* storage unavailable */ } };

  // Same day number the real game shows (day 1 = Dec 25, 2026; new day at 3am ET)
  function dayNumber() {
    const p = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(Date.now() - 3 * 3600 * 1000)).forEach(({ type, value }) => { p[type] = value; });
    return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day) - Date.UTC(2026, 11, 25)) / 86400000) + 1;
  }

  const question = (k) => ({
    kind: "story", theme: SPECIAL.theme, setup: SPECIAL.setup, rules: SPECIAL.rules,
    q: SPECIAL.steps[ORDER.indexOf(k)].q, index: ORDER.indexOf(k),
  });
  const err = (code) => { const e = new Error(code); e.code = code; return e; };

  window.TalaOnline = {
    ready: Promise.resolve(),
    onChange() {},
    user: { id: "sunday-preview", is_anonymous: true },
    profile: null,
    isGuest: true,
    async state() {
      let prevDone = true;
      const blocks = {};
      for (const k of ORDER) {
        const p = plays[k];
        const status = p ? (p.fin == null ? "playing" : p.skip ? "skipped" : "solved") : (prevDone ? "ready" : "locked");
        blocks[k] = {
          status, step: 0,
          ms: p && p.fin != null ? p.fin - p.start : null,
          elapsed_ms: p && p.fin == null ? Date.now() - p.start : null,
          question: p && p.fin == null ? question(k) : null,
        };
        prevDone = status === "solved" || status === "skipped";
      }
      return { day: dayNumber(), ready: true, blocks };
    },
    async start(k) {
      const i = ORDER.indexOf(k);
      if (i > 0 && !(plays[ORDER[i - 1]] && plays[ORDER[i - 1]].fin != null)) throw err("locked");
      if (!plays[k]) { plays[k] = { start: Date.now(), fin: null }; save(); }
      if (plays[k].fin != null) throw err("already_finished");
      return { day: dayNumber(), step: 0, elapsed_ms: Date.now() - plays[k].start, question: question(k) };
    },
    async answer(k, guess) {
      const p = plays[k];
      if (!p || p.fin != null) throw err("not_started");
      if (Number(String(guess).replace(/[\s,]/g, "")) !== SPECIAL.steps[ORDER.indexOf(k)].a) return { correct: false };
      p.fin = Date.now(); save();
      return { correct: true, done: true, ms: p.fin - p.start };
    },
    async skip(k) {
      const p = plays[k];
      if (!p || p.fin != null) throw err("not_started");
      p.fin = Date.now(); p.skip = true; save();
      return { skipped: true };
    },
    async leaderboard() { return { top: [], me: null, count: 0, would_rank: 1 }; },
    async resetToday() { plays = {}; save(); },
    async saveResult() {},
    async fetchMyDays() { return []; },
    async signIn() {}, async signOut() {}, async setUsername() { return null; },
    checkUsername() { return null; },
  };
})();
