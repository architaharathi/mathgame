/* ==========================================================
   tala — game logic
   ========================================================== */

(() => {
  "use strict";

  // Play order goes clockwise around the logo.
  const ORDER = ["green", "yellow", "blue", "pink"];

  const KINDS = {
    green:  { name: "Mental math", note: "" },
    yellow: { name: "Pattern",     note: "Find the missing number." },
    blue:   { name: "Collatz",     note: "" },   // Collatz shows its own rule (see showQuestion)
    pink:   { name: "Challenge",   note: "" },
  };

  // Result tiers by total time. Cutoffs are placeholders until we see real puzzle times.
  const TIERS = [
    { max: 90 * 1000,  name: "Presto",  sub: "very fast" },
    { max: 180 * 1000, name: "Allegro", sub: "fast and lively" },
    { max: 360 * 1000, name: "Andante", sub: "at a walking pace" },
    { max: Infinity,   name: "Largo",   sub: "slow and steady" },
  ];
  const tierFor = (ms) => TIERS.find((t) => ms < t.max);

  const EMOJI = { green: "🟢", yellow: "🟡", blue: "🔵", pink: "💖", skipped: "⚪" };

  // ---------- Daily puzzle (switches at 3am ET) ----------

  function easternParts(date) {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23",
    });
    const p = {};
    for (const { type, value } of fmt.formatToParts(date)) p[type] = value;
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
  }

  // Shifting the clock back 3 hours makes "3am ET" act like midnight.
  function puzzleDay(now = Date.now()) {
    const p = easternParts(new Date(now - 3 * 3600 * 1000));
    const key = `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
    const [ly, lm, ld] = TALA_LAUNCH_DATE.split("-").map(Number);
    const number = Math.max(1, Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(ly, lm - 1, ld)) / 86400000) + 1);
    const msLeft = (24 * 3600 - (p.h * 3600 + p.min * 60 + p.s)) * 1000;
    return { key, number, msLeft, y: p.y, m: p.m, d: p.d };
  }

  // Testers can preview any day with ?day=12 (only on localhost or with ?dev)
  const params = new URLSearchParams(location.search);
  const isLocal = ["localhost", "127.0.0.1", ""].includes(location.hostname);
  const isTester = isLocal || params.has("dev");

  function testDay(n) {
    const [ly, lm, ld] = TALA_LAUNCH_DATE.split("-").map(Number);
    const d = new Date(Date.UTC(ly, lm - 1, ld) + (n - 1) * 86400000);
    return { key: `test-${n}`, number: n, msLeft: 0, y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), test: true };
  }

  // ---------- Answer checking ----------

  function toNumber(str) {
    const s = String(str).replace(/[\s,]/g, "").replace(/−/g, "-");
    if (!s) return NaN;
    if (s.includes("/")) {
      const [a, b, extra] = s.split("/");
      if (extra !== undefined || a === "" || b === "") return NaN;
      const n = Number(a), d = Number(b);
      return d === 0 ? NaN : n / d;
    }
    return Number(s);
  }

  function isCorrect(guess, answer) {
    const g = toNumber(guess), a = toNumber(answer);
    if (Number.isNaN(g) || Number.isNaN(a)) return false;
    return Math.abs(g - a) < 1e-9;
  }

  // ---------- Saving progress (in this browser) ----------

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };

  function freshState(dayKey) {
    const blocks = {};
    ORDER.forEach((k, i) => { blocks[k] = { status: i === 0 ? "ready" : "locked", start: null, end: null, guesses: 0, step: 0 }; });
    return { day: dayKey, blocks };
  }

  // ---------- Helpers ----------

  const $ = (id) => document.getElementById(id);

  function fmtTime(ms, tenths = false) {
    ms = Math.max(0, ms);
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = String(totalSec % 60).padStart(2, "0");
    if (!tenths) return `${m}:${s}`;
    return `${m}:${s}.${Math.floor((ms % 1000) / 100)}`;
  }

  function fmtClock(ms) {
    const t = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(t / 3600)).padStart(2, "0");
    const m = String(Math.floor((t % 3600) / 60)).padStart(2, "0");
    const s = String(t % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  const elapsed = (b) => (b.end ?? Date.now()) - b.start;

  const LOCK_SVG = `<svg class="lock" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>`;
  const ARROW_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  // ---------- Game ----------

  const day = isTester && Number(params.get("day")) > 0 ? testDay(Number(params.get("day"))) : puzzleDay();
  const puzzles = TalaGen.day(day.number);
  const storeKey = `tala:${day.key}`;
  let state = store.get(storeKey);
  if (!state || state.day !== day.key || !ORDER.every((k) => state.blocks?.[k])) state = freshState(day.key);

  let current = null;     // color currently being played
  let input = "";
  let locked = false;     // blocks input during animations
  let tick = null;

  const save = () => store.set(storeKey, state);

  // Header label (marks preview days so testers know)
  const dateLabel = new Date(Date.UTC(day.y, day.m - 1, day.d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  $("dayLabel").textContent = `#${day.number} · ${dateLabel}${day.test ? " · preview" : ""}`;

  // ----- Board -----

  function renderBoard(popKey = null) {
    for (const key of ORDER) {
      const b = state.blocks[key];
      const el = $(`block-${key}`);
      el.className = el.className.replace(/\bis-\S+|\bpop\b|\bjust-solved\b/g, "").trim();
      el.classList.add(`is-${b.status}`);

      let html = "";
      if (b.status === "locked") {
        html = LOCK_SVG;
        el.setAttribute("aria-label", `${KINDS[key].name}, locked`);
      } else if (b.status === "ready" || b.status === "playing") {
        html = `<span class="kind">${KINDS[key].name}</span><span class="cta">${b.status === "playing" ? "Resume" : "Play"} ${ARROW_SVG}</span>`;
        el.setAttribute("aria-label", `Play ${KINDS[key].name}`);
      } else if (b.status === "solved") {
        html = `<span class="time">${fmtTime(elapsed(b))}</span><span class="sub">${KINDS[key].name}</span>`;
        el.setAttribute("aria-label", `${KINDS[key].name}, solved in ${fmtTime(elapsed(b))}`);
      } else if (b.status === "skipped") {
        html = `<span class="time">:(</span><span class="sub">skipped</span>`;
        el.setAttribute("aria-label", `${KINDS[key].name}, skipped`);
      }
      el.innerHTML = `<span class="content">${html}</span>`;
      el.disabled = !(b.status === "ready" || b.status === "playing");

      if (key === popKey) {
        void el.offsetWidth; // restart animation
        el.classList.add("pop");
      }
    }

    const next = ORDER.find((k) => ["ready", "playing"].includes(state.blocks[k].status));
    const done = !next;
    $("hint").hidden = done;
    if (next) {
      const first = next === "green" && state.blocks.green.status === "ready";
      $("hint").innerHTML = first
        ? `Tap <b>green</b> to start`
        : `Up next: <b>${KINDS[next].name}</b>`;
    }
    if (done) renderResults();
  }

  // ----- Results -----

  function renderResults() {
    const skipped = ORDER.filter((k) => state.blocks[k].status === "skipped");
    const total = ORDER.reduce((sum, k) => sum + (state.blocks[k].status === "solved" ? elapsed(state.blocks[k]) : 0), 0);

    $("resultsLabel").textContent = skipped.length ? "Skipped :(" : "Complete";
    $("resultsTime").textContent = skipped.length ? `${4 - skipped.length} of 4 solved` : fmtTime(total, true);
    const tier = tierFor(total);
    $("resultsTier").innerHTML = skipped.length ? "" : `${tier.name}<small>${tier.sub}</small>`;
    $("resultsTier").hidden = !!skipped.length;

    $("resultsList").innerHTML = ORDER.map((k) => {
      const b = state.blocks[k];
      const val = b.status === "solved"
        ? `<span class="val">${fmtTime(elapsed(b), true)}</span>`
        : `<span class="val muted">skipped :(</span>`;
      return `<li><span class="name"><span class="dot ${k}"></span>${KINDS[k].name}</span>${val}</li>`;
    }).join("");

    const streak = updateStreak();
    $("streak").innerHTML = `🔥 ${streak.current} day streak <small>best ${streak.best}</small>`;

    $("results").hidden = false;
    $("leaderboard").hidden = false;
    if (boardRows === null && !boardLoading) loadBoard();
    else renderLeaderboard(lbTab);
    saveResult();
    startCountdown();
  }

  // ---------- Leaderboard (real players, from the database) ----------

  let lbTab = "total";
  let boardRows = null;        // today's results from the database (null = not loaded)
  let boardLoading = false;

  async function loadBoard() {
    if (!window.TalaOnline || day.test) { boardRows = []; renderLeaderboard(lbTab); return; }
    boardLoading = true;
    renderLeaderboard(lbTab);
    boardRows = (await TalaOnline.fetchDay(day.number)) || [];
    boardLoading = false;
    renderLeaderboard(lbTab);
  }

  function myTime(tab) {
    if (tab === "total") {
      if (ORDER.some((k) => state.blocks[k].status !== "solved")) return null;
      return ORDER.reduce((s, k) => s + elapsed(state.blocks[k]), 0);
    }
    const b = state.blocks[tab];
    return b.status === "solved" ? elapsed(b) : null;
  }

  function renderLeaderboard(tab) {
    lbTab = tab;
    document.querySelectorAll("#lbTabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    $("leaderboard").style.setProperty("--lb-accent", tab === "total" ? "var(--text)" : `var(--${tab})`);
    $("lbSub").textContent = tab === "total" ? "Fastest to solve all four" : `Fastest ${KINDS[tab].name.toLowerCase()}`;

    if (boardLoading || boardRows === null) {
      $("lbList").innerHTML = `<li class="gap">Loading…</li>`;
      $("lbFoot").textContent = "";
      return;
    }

    const me = window.TalaOnline?.user?.id;
    const col = tab === "total" ? "total_ms" : `${tab}_ms`;
    const rows = boardRows
      .filter((r) => r[col] != null)
      .map((r) => ({ name: r.username, ms: r[col], me: r.user_id === me }))
      .sort((a, b) => a.ms - b.ms);

    const mine = myTime(tab);
    const onBoard = rows.some((r) => r.me);
    // Not saved yet (guest, or still saving): show where you'd land
    const display = onBoard || mine == null ? rows : [...rows, { name: "You", ms: mine, me: true, preview: true }].sort((a, b) => a.ms - b.ms);
    const myRank = display.findIndex((r) => r.me) + 1;

    const row = (r, i) => {
      const tier = tab === "total" ? `<small>${tierFor(r.ms).name}</small>` : "";
      return `<li class="${r.me ? "me" : ""}"><span class="rank">${i + 1}</span><span class="who">${escapeHtml(r.name)}${tier}</span><span class="t">${fmtTime(r.ms, true)}</span></li>`;
    };

    let html = display.slice(0, 10).map(row).join("");
    if (myRank > 10) html += `<li class="gap">···</li>` + row(display[myRank - 1], myRank - 1);
    if (!display.length) html = `<li class="gap">No one's on the board yet today. Be the first!</li>`;
    $("lbList").innerHTML = html;

    const signedIn = !!window.TalaOnline?.profile;
    let foot;
    if (mine == null) {
      foot = tab === "total" ? "You skipped one, so no total today. Check the colored tabs for the ones you solved." : "You skipped this one today.";
    } else if (onBoard) {
      foot = `You're <b>#${myRank}</b> of ${rows.length} today.`;
    } else if (signedIn) {
      foot = `You're <b>#${myRank}</b> today. Saving…`;
    } else if (window.TalaOnline) {
      foot = `You'd be <b>#${myRank}</b> of ${display.length} today.<br><button class="primary-btn lb-signin" id="lbSignIn">Sign in to save your spot</button>`;
    } else {
      foot = `You'd be <b>#${myRank}</b> of ${display.length} today.`;
    }
    $("lbFoot").innerHTML = foot;
    $("lbSignIn")?.addEventListener("click", () => { $("signInModal").hidden = false; });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Save today's result to your account (once). Safe to call many times.
  async function saveResult() {
    if (!window.TalaOnline?.profile || day.test || state.saved) return;
    if (ORDER.some((k) => !["solved", "skipped"].includes(state.blocks[k].status))) return;
    const times = {};
    for (const k of ORDER) times[k] = state.blocks[k].status === "solved" ? Math.round(elapsed(state.blocks[k])) : null;
    const res = await TalaOnline.submitResult(day.number, times);
    if (res.ok) { state.saved = true; save(); }
    await loadBoard();
  }

  $("lbTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn) renderLeaderboard(btn.dataset.tab);
  });

  // ---------- Streak (saved in this browser; moves to accounts later) ----------
  // A streak stays alive as long as you finish every day, even if you skipped one.

  function previousDayKey() {
    const d = new Date(Date.UTC(day.y, day.m - 1, day.d) - 86400000);
    return d.toISOString().slice(0, 10);
  }

  let accountStreak = 0;     // streak from days saved to your account

  async function refreshAccountStreak() {
    if (!window.TalaOnline?.profile) { accountStreak = 0; return; }
    const days = new Set(await TalaOnline.fetchMyDays());
    let n = days.has(day.number) ? day.number : day.number - 1, count = 0;
    while (days.has(n)) { count++; n--; }
    accountStreak = count;
  }

  function updateStreak() {
    const s = store.get("tala:streak") || { current: 0, best: 0, lastDay: null };
    if (day.test) return s;               // previewing another day doesn't touch your streak
    if (accountStreak > s.current && s.lastDay === day.key) { s.current = accountStreak; s.best = Math.max(s.best, s.current); store.set("tala:streak", s); }
    if (s.lastDay !== day.key) {
      s.current = s.lastDay === previousDayKey() ? s.current + 1 : 1;
      s.best = Math.max(s.best, s.current);
      s.lastDay = day.key;
      store.set("tala:streak", s);
    }
    return s;
  }

  function shareText() {
    const skipped = ORDER.some((k) => state.blocks[k].status === "skipped");
    const total = ORDER.reduce((s, k) => s + (state.blocks[k].status === "solved" ? elapsed(state.blocks[k]) : 0), 0);
    const cell = (k) => (state.blocks[k].status === "solved" ? EMOJI[k] : EMOJI.skipped);
    // Laid out like the logo: green yellow / pink blue
    return [
      `tala #${day.number} · ${skipped ? "" : `${fmtTime(total, true)} · `}🔥${updateStreak().current}`,
      `${cell("green")}${cell("yellow")}`,
      `${cell("pink")}${cell("blue")}`,
    ].join("\n");
  }

  async function share() {
    const text = shareText();
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ text }); return; } catch { /* cancelled */ }
    }
    try { await navigator.clipboard.writeText(text); toast("Copied to clipboard"); }
    catch { toast("Couldn't copy. Try again."); }
  }

  let countdownTimer = null;
  function startCountdown() {
    clearInterval(countdownTimer);
    const update = () => {
      const left = puzzleDay().msLeft;
      $("countdown").textContent = fmtClock(left);
      if (!day.test && puzzleDay().key !== day.key) location.reload(); // new day arrived
    };
    update();
    countdownTimer = setInterval(update, 1000);
  }

  // ----- Puzzle view -----

  function openPuzzle(key) {
    const b = state.blocks[key];
    if (b.status === "ready") {
      b.status = "playing";
      b.start = Date.now();
      save();
    }
    current = key;
    input = "";
    locked = false;

    const view = $("puzzleView");
    view.style.setProperty("--accent", `var(--${key})`);
    view.style.setProperty("--accent-ink", `var(--${key}-ink)`);
    $("puzzleKind").textContent = KINDS[key].name;
    $("puzzleStep").textContent = `${ORDER.indexOf(key) + 1} of 4`;

    showQuestion(key, false);

    document.querySelectorAll(".mini").forEach((m) => {
      const s = state.blocks[m.dataset.key].status;
      m.className = m.className.replace(/\b(on|dim)\b/g, "").trim();
      if (m.dataset.key === key) m.classList.add("on");
      else if (s === "solved") m.classList.add("dim");
    });

    $("answer").className = "answer";
    $("feedback").textContent = "";
    $("feedback").className = "feedback";
    $("keypad").classList.remove("disabled");
    $("skipBtn").hidden = false;
    $("reveal").hidden = true;
    renderInput();

    $("boardView").hidden = true;
    view.hidden = false;
    window.scrollTo(0, 0);

    clearInterval(tick);
    const updateTimer = () => { $("timer").textContent = fmtTime(elapsed(state.blocks[key])); };
    updateTimer();
    tick = setInterval(updateTimer, 200);
  }

  function closePuzzle(popKey) {
    clearInterval(tick);
    current = null;
    $("puzzleView").hidden = true;
    $("boardView").hidden = false;
    renderBoard();
    if (popKey) setTimeout(() => renderBoard(popKey), 250);
  }

  function renderInput() {
    const a = $("answer");
    if (input) {
      a.textContent = input.replace(/-/g, "−");
      a.classList.add("has-value");
    } else {
      a.innerHTML = `<span class="answer-placeholder">your answer</span>`;
      a.classList.remove("has-value");
    }
  }

  function press(k) {
    if (!current || locked) return;
    const fb = $("feedback");
    if (fb.classList.contains("bad")) { fb.textContent = ""; fb.className = "feedback"; }

    if (k === "enter") return submit();
    if (k === "back") input = input.slice(0, -1);
    else if (input.length < 12) {
      if (k === "-" && input.length > 0) return;          // minus only at the start
      if (k === "." && /[.]/.test(input.split("/").pop())) return;
      if (k === "/" && (input.includes("/") || !input)) return;
      input += k;
    }
    renderInput();
  }

  function unlockNext(fromKey) {
    const next = ORDER[ORDER.indexOf(fromKey) + 1];
    if (next && state.blocks[next].status === "locked") state.blocks[next].status = "ready";
    return next;
  }

  function submit() {
    if (!input) return;
    const key = current;
    const b = state.blocks[key];
    b.guesses++;

    const step = b.step || 0;
    const list = puzzles[key];

    // Collatz: type each next number in the chain until you reach 1
    if (list[0].kind === "chain") {
      const seq = list[0].seq;
      if (!isCorrect(input, seq[step + 1])) return wrongAnswer();
      b.step = step + 1;
      if (b.step < seq.length - 1) {
        save();
        input = "";
        renderInput();
        showQuestion(key, false);
        return;
      }
      showQuestion(key, false);
      return solved(key);
    }

    // Correct, but more questions left in this round
    if (isCorrect(input, list[step].a) && step < list.length - 1) {
      b.step = step + 1;
      save();
      locked = true;
      $("answer").classList.add("correct");
      setTimeout(() => {
        input = "";
        locked = false;
        $("answer").classList.remove("correct");
        renderInput();
        showQuestion(key, true);
      }, 280);
      return;
    }

    if (isCorrect(input, list[step].a)) return solved(key);
    wrongAnswer();
  }

  function solved(key) {
    const b = state.blocks[key];
    b.end = Date.now();
    b.status = "solved";
    const next = unlockNext(key);
    save();

    locked = true;
    clearInterval(tick);
    $("timer").textContent = fmtTime(elapsed(b));
    $("answer").classList.add("correct");
    $("feedback").innerHTML = `${cheerFor(key, elapsed(b))} <span>${fmtTime(elapsed(b), true)}</span>`;
    $("feedback").className = "feedback good cheer";
    $("keypad").classList.add("disabled");
    $("skipBtn").hidden = true;

    if (navigator.vibrate) navigator.vibrate([15, 40, 15]);
    setTimeout(() => closePuzzle(next), 1000);
  }

  function wrongAnswer() {
    save();
    const a = $("answer");
    a.classList.remove("shake");
    void a.offsetWidth;
    a.classList.add("shake");
    $("feedback").textContent = "Not quite. Try again.";
    $("feedback").className = "feedback bad";
    if (navigator.vibrate) navigator.vibrate(40);
    setTimeout(() => { input = ""; renderInput(); a.classList.remove("shake"); }, 420);
  }

  function showQuestion(key, animate) {
    const list = puzzles[key];

    if (list[0].kind === "chain") {
      const { start, seq } = list[0];
      const total = seq.length - 1;                       // steps to reach 1
      const step = Math.min(state.blocks[key].step || 0, total);
      const done = step === total;
      let shown = seq.slice(0, step + 1);
      const cut = shown.length > 8;
      if (cut) shown = shown.slice(-8);                   // keep it short on small screens
      const tiles = shown.map((n, i) => `<b class="tile${i === shown.length - 1 ? " now" : ""}">${n}</b>`);
      if (cut) tiles.unshift(`<span class="more">…</span>`);
      if (!done) tiles.push(`<b class="tile next">?</b>`);

      const el = $("question");
      el.classList.remove("long");
      el.classList.add("chain");
      el.innerHTML =
        `<span class="chain-start">Start at ${start}</span>` +
        `<span class="chain-tiles">${tiles.join('<i class="arrow">→</i>')}</span>`;
      $("questionNote").innerHTML = `<span class="rule"><b>Even:</b> ÷ 2</span><span class="rule"><b>Odd:</b> × 3 + 1</span>`;
      $("questionNote").hidden = false;
      $("roundDots").hidden = true;
      return;
    }
    $("question").classList.remove("chain");
    $("questionNote").textContent = KINDS[key].note;
    $("questionNote").hidden = !KINDS[key].note;
    const step = Math.min(state.blocks[key].step || 0, list.length - 1);
    const q = list[step].q;
    const el = $("question");
    el.textContent = q;
    el.classList.toggle("long", q.length > 40);
    if (animate) { el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap"); }

    // Progress dots for multi-question rounds
    const dots = $("roundDots");
    dots.hidden = list.length < 2;
    dots.innerHTML = list.map((_, i) => `<i class="${i < step ? "done" : i === step ? "now" : ""}"></i>`).join("");
  }

  // ----- Celebration -----

  // "Fast" target per puzzle, in seconds. Placeholder numbers; tune with real puzzles.
  const FAST = { green: 30, yellow: 45, blue: 30, pink: 60 };

  function cheerFor(key, ms) {
    const s = ms / 1000;
    // Collatz: about 3 seconds per step counts as fast
    const f = key === "blue" ? (puzzles.blue[0].seq.length - 1) * 3 : FAST[key];
    if (s < f * 0.5) return "Prestissimo!";
    if (s < f)       return "Presto!";
    if (s < f * 2)   return "Allegro!";
    return "Bravo!";
  }

  function skip() {
    const key = current;
    const b = state.blocks[key];
    b.end = Date.now();
    b.status = "skipped";
    unlockNext(key);
    save();

    locked = true;
    clearInterval(tick);
    $("keypad").classList.add("disabled");
    $("skipBtn").hidden = true;
    $("reveal").hidden = false;
  }

  // ---------- Events ----------

  ORDER.forEach((key) => {
    $(`block-${key}`).addEventListener("click", () => {
      const s = state.blocks[key].status;
      if (s === "ready" || s === "playing") openPuzzle(key);
    });
  });

  $("keypad").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn) press(btn.dataset.k);
  });

  document.addEventListener("keydown", (e) => {
    if (!current || document.querySelector(".modal:not([hidden])") || e.target.closest("input, textarea")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (["-", "/", "."].includes(e.key)) press(e.key);
    else if (e.key === "Backspace") press("back");
    else if (e.key === "Enter") { e.preventDefault(); press("enter"); }
    else return;
  });

  $("skipBtn").addEventListener("click", () => { $("confirmModal").hidden = false; });
  $("cancelSkip").addEventListener("click", () => { $("confirmModal").hidden = true; });
  $("confirmSkip").addEventListener("click", () => { $("confirmModal").hidden = true; skip(); });
  $("continueBtn").addEventListener("click", () => {
    const next = ORDER[ORDER.indexOf(current) + 1];
    closePuzzle(next);
  });

  $("helpBtn").addEventListener("click", () => { $("helpModal").hidden = false; });
  $("aboutBtn").addEventListener("click", () => { $("aboutModal").hidden = false; });
  $("closeAbout").addEventListener("click", () => { $("aboutModal").hidden = true; });
  $("closeHelp").addEventListener("click", () => { $("helpModal").hidden = true; store.set("tala:seenHelp", true); });
  document.querySelectorAll(".modal").forEach((m) =>
    m.addEventListener("click", (e) => { if (e.target === m) m.hidden = true; })
  );

  $("shareBtn").addEventListener("click", share);

  // ---------- Tester reset (localhost, or any link ending in ?dev) ----------

  if (isTester) {
    $("devResetBtn").hidden = false;
    $("devResetBtn").addEventListener("click", () => {
      try {
        Object.keys(localStorage).filter((k) => k.startsWith("tala:")).forEach((k) => localStorage.removeItem(k));
      } catch { /* storage unavailable */ }
      location.reload();
    });
  }

  // If you already played today on another device or tab, load that result
  // and lock the game, so each account gets one try per day.
  async function restoreFromAccount() {
    if (day.test || state.saved) return;
    const r = await TalaOnline.fetchMyResult(day.number);
    if (!r) return;
    for (const k of ORDER) {
      const ms = r[`${k}_ms`];
      state.blocks[k] = { status: ms != null ? "solved" : "skipped", start: 0, end: ms ?? 0, guesses: 0, step: 0 };
    }
    state.saved = true;
    save();
    if (current) {                       // you were mid-puzzle here: close it
      clearInterval(tick);
      current = null;
      $("puzzleView").hidden = true;
      $("boardView").hidden = false;
    }
    $("confirmModal").hidden = true;
    renderBoard();
    toast("You already played today. Here are your results.");
  }

  // ---------- Account (sign in, username) ----------

  function openUsername(rename) {
    $("usernameTitle").textContent = rename ? "Change username" : "Pick a username";
    $("usernameInput").value = rename ? (TalaOnline.profile?.username || "") : "";
    $("usernameHint").textContent = "3–20 letters, numbers or underscores";
    $("usernameHint").className = "field-hint";
    $("usernameModal").hidden = false;
    setTimeout(() => $("usernameInput").focus(), 50);
  }

  if (window.TalaOnline) {
    TalaOnline.onChange(async ({ user, profile }) => {
      const btn = $("accountBtn");
      btn.classList.toggle("signed-in", !!profile);
      btn.setAttribute("aria-label", profile ? `Account: ${profile.username}` : "Sign in");
      if (user && !profile) { $("signInModal").hidden = true; openUsername(false); }
      if (profile) {
        $("signInModal").hidden = true;
        await restoreFromAccount();
        await refreshAccountStreak();
        if (!$("results").hidden) { renderResults(); }
      }
    });

    $("accountBtn").addEventListener("click", () => {
      if (TalaOnline.profile) { $("accountName").textContent = TalaOnline.profile.username; $("accountModal").hidden = false; }
      else if (TalaOnline.user) openUsername(false);
      else $("signInModal").hidden = false;
    });
    $("googleBtn").addEventListener("click", () => TalaOnline.signIn());
    $("signOutBtn").addEventListener("click", async () => { $("accountModal").hidden = true; await TalaOnline.signOut(); toast("Signed out"); });
    $("changeUsernameBtn").addEventListener("click", () => { $("accountModal").hidden = true; openUsername(true); });
    $("usernameCancel").addEventListener("click", () => { $("usernameModal").hidden = true; });
    $("usernameInput").addEventListener("input", () => {
      const problem = TalaOnline.checkUsername($("usernameInput").value.trim());
      $("usernameHint").textContent = problem && $("usernameInput").value ? problem : "3–20 letters, numbers or underscores";
      $("usernameHint").className = "field-hint" + (problem && $("usernameInput").value ? " bad" : "");
    });
    $("usernameForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("usernameSave").disabled = true;
      const problem = await TalaOnline.setUsername($("usernameInput").value);
      $("usernameSave").disabled = false;
      if (problem) { $("usernameHint").textContent = problem; $("usernameHint").className = "field-hint bad"; return; }
      $("usernameModal").hidden = true;
      toast(`You're @${TalaOnline.profile.username}`);
    });
  } else {
    $("accountBtn").hidden = true;    // offline: no sign-in
  }
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => { b.closest(".modal").hidden = true; }));

  // ---------- Start ----------

  renderBoard();
  if (!store.get("tala:seenHelp")) $("helpModal").hidden = false;

  // If you refreshed mid-puzzle, drop you right back in (the clock kept running).
  const inProgress = ORDER.find((k) => state.blocks[k].status === "playing");
  if (inProgress) openPuzzle(inProgress);
})();
