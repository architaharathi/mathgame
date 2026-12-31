/* ==========================================================
   tala — game logic

   The server holds the puzzles and answers, checks every answer,
   and keeps the clock. This file draws the game and talks to the
   server through online.js (window.TalaOnline).
   ========================================================== */

(() => {
  "use strict";
  if (new URLSearchParams(location.search).has("analytics")) return;   // the team dashboard runs instead (analytics.js)

  // Day #1 of tala (keep in sync with tala_today() in the database)
  const LAUNCH_DATE = "2027-01-01";

  // Play order goes clockwise around the logo.
  const ORDER = ["green", "yellow", "blue", "pink"];

  const KINDS = {
    green:  { name: "Mental math", note: "" },
    yellow: { name: "Pattern",     note: "Find the missing number." },
    blue:   { name: "Collatz",     note: "" },   // Collatz shows its own rule (see showQuestion)
    pink:   { name: "Challenge",   note: "" },
  };

  // Sunday Special: one story, four connected steps (set by the server, or by sunday-preview.js)
  const BASE_KINDS = JSON.parse(JSON.stringify(KINDS));
  let special = window.TALA_SPECIAL || null;      // set by the server on Sundays (or by the ?sunday preview)

  // Switch the page between a regular day and a Sunday Special
  function applySpecial(sp) {
    special = sp;
    ORDER.forEach((k, i) => { KINDS[k] = sp ? { name: `Step ${i + 1}`, note: "" } : { ...BASE_KINDS[k] }; });
    const daily = document.getElementById("helpDaily"), sunday = document.getElementById("helpSunday");
    if (daily && sunday) {
      daily.hidden = !!sp;
      sunday.hidden = !sp;
      document.getElementById("helpEmoji").textContent = sp?.emoji || "";
    }
    // Pi Day gets the pie board
    const pie = !!sp && /pi day/i.test(sp.theme || "");
    document.getElementById("board").classList.toggle("pie", pie);
    document.getElementById("pieArt").toggleAttribute("hidden", !pie);   // (SVGs need the attribute, not .hidden)
  }
  if (special) ORDER.forEach((k, i) => { KINDS[k] = { name: `Step ${i + 1}`, note: "" }; });

  // Result tiers by total time. Cutoffs are placeholders until we see real puzzle times.
  const TIERS = [
    { max: 90 * 1000,  name: "Presto",  sub: "very fast" },
    { max: 180 * 1000, name: "Allegro", sub: "fast and lively" },
    { max: 360 * 1000, name: "Andante", sub: "at a walking pace" },
    { max: Infinity,   name: "Largo",   sub: "slow and steady" },
  ];
  const tierFor = (ms) => TIERS.find((t) => ms < t.max);

  const EMOJI = { green: "🟢", yellow: "🟡", blue: "🔵", pink: "💖", skipped: "⚪" };

  // ---------- Dates (a new puzzle every day at 3am ET) ----------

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
  function clockDay(now = Date.now()) {
    const p = easternParts(new Date(now - 3 * 3600 * 1000));
    const [ly, lm, ld] = LAUNCH_DATE.split("-").map(Number);
    const number = Math.max(0, Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(ly, lm - 1, ld)) / 86400000) + 1);
    const msLeft = (24 * 3600 - (p.h * 3600 + p.min * 60 + p.s)) * 1000;
    return { number, msLeft };
  }

  function dayInfo(number) {
    const [ly, lm, ld] = LAUNCH_DATE.split("-").map(Number);
    const d = new Date(Date.UTC(ly, lm - 1, ld) + (number - 1) * 86400000);
    return { number, key: d.toISOString().slice(0, 10), date: d };
  }

  // ---------- Saving a copy in this browser (for instant display + guest lock) ----------

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };

  // Launch day cleanup: the first time someone opens tala on or after Jan 1, 2027,
  // wipe any test-era saved games and streaks from this browser (once).
  // Sign-in is kept (Supabase stores it under its own keys).
  if (clockDay().number >= 1 && !store.get("tala:launch-cleaned")) {
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith("tala:") && k !== "tala:handoff")
        .forEach((k) => localStorage.removeItem(k));
    } catch { /* storage unavailable */ }
    store.set("tala:launch-cleaned", true);
  }

  function freshState(key) {
    const blocks = {};
    ORDER.forEach((k, i) => { blocks[k] = { status: i === 0 ? "ready" : "locked", step: 0, ms: null, start: null, q: null }; });
    return { day: key, blocks };
  }

  // ---------- Helpers ----------

  const $ = (id) => document.getElementById(id);

  function fmtTime(ms, tenths = false) {
    ms = Math.max(0, ms || 0);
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

  // Finished puzzles use the server's time; a running one counts up locally
  const elapsed = (b) => (b.ms != null ? b.ms : b.start ? Date.now() - b.start : 0);

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  const LOCK_SVG = `<svg class="lock" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>`;
  const ARROW_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;

  let toastTimer;
  function toast(msg, ms = 2200) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), ms);
  }

  function explain(err) {
    switch (err?.code) {
      case "not_ready": return "today's puzzles are still puzzling";
      case "locked": return "finish the one before this first";
      case "too_many_guesses": return "that's a lot of guesses… maybe skip this one?";
      default: return "can't connect right now. check your wifi?";
    }
  }

  // ---------- Game state ----------

  const online = window.TalaOnline;
  let day = dayInfo(clockDay().number);
  const keyFor = (d) => `tala:${d.key}${special?.preview ? ":sunday-preview" : ""}`;
  let storeKey = keyFor(day);
  let state = upgrade(store.get(storeKey));
  if (!state || state.day !== day.key || !ORDER.every((k) => state.blocks?.[k])) state = freshState(day.key);

  // Games saved by the older version stored start/end timestamps instead of a time
  function upgrade(s) {
    if (!s?.blocks) return s;
    for (const b of Object.values(s.blocks)) {
      if (b && b.ms == null && b.end != null && b.start != null) b.ms = Math.max(0, b.end - b.start);
    }
    return s;
  }

  let current = null;     // color currently being played
  let input = "";
  let locked = false;     // blocks input while waiting on the server or animating
  let tick = null;
  let synced = false;     // have we heard from the server yet?

  const save = () => store.set(storeKey, state);

  function setDay(number) {
    if (number === day.number) return;
    day = dayInfo(number);
    storeKey = keyFor(day);
    state = upgrade(store.get(storeKey)) || freshState(day.key);
  }

  function renderDayLabel() {
    const label = day.date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    $("dayLabel").innerHTML = `${day.number >= 1 ? `#${day.number}` : "sneak peek"} · ${label}${special ? ` · <span class="special-tag">Sunday Special${special.emoji ? ` ${special.emoji}` : ""}</span>` : ""}`;
  }

  // Bring the local copy in line with the server (the server always wins)
  async function sync() {
    if (!online) return;
    try {
      await online.ready;
      const s = await online.state();
      setDay(s.day);
      if (!special?.preview) applySpecial(s.special || null);   // today a Sunday Special?
      renderDayLabel();
      if (!s.blocks) return;

      const localDone = ORDER.every((k) => ["solved", "skipped"].includes(state.blocks[k].status));
      const serverFresh = ORDER.every((k) => ["ready", "locked"].includes(s.blocks[k].status));
      // A guest who already finished in this browser (then signed out) keeps their finished board
      if (localDone && serverFresh) { synced = true; renderBoard(); return; }

      for (const k of ORDER) {
        const sb = s.blocks[k], b = state.blocks[k];
        b.status = sb.status;
        b.step = sb.step;
        b.ms = sb.ms != null ? Number(sb.ms) : null;
        if (sb.status === "playing") {
          b.start = Date.now() - Number(sb.elapsed_ms || 0);
          b.q = sb.question;
        }
      }
      save();
      synced = true;
      if (current && state.blocks[current].status !== "playing") closePuzzle();
      renderBoard();
      if (!s.ready) toast("today's puzzles are still puzzling", 4000);
    } catch (err) {
      console.warn(err);
      toast("can't connect right now. check your wifi and refresh?", 5000);
    }
  }

  // ----- Board -----

  function renderBoard(popKey = null) {
    // Pi Day: color in the pie slices you've reached
    document.querySelectorAll(".pie-slice").forEach((g) => {
      const s = state.blocks[g.dataset.key].status;
      g.classList.toggle("on", s === "ready" || s === "playing" || s === "solved");
      g.classList.toggle("skipped", s === "skipped");
    });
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
        html = `<span class="time skip">skipped!</span>`;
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
      $("hint").innerHTML = first ? `Tap <b>green</b> to start` : `Up next: <b>${KINDS[next].name}</b>`;
    }
    if (done) renderResults();
  }

  // ----- Results -----

  function renderResults() {
    const skipped = ORDER.filter((k) => state.blocks[k].status === "skipped");
    const total = ORDER.reduce((sum, k) => sum + (state.blocks[k].status === "solved" ? elapsed(state.blocks[k]) : 0), 0);

    $("resultsLabel").textContent = skipped.length ? "Skipped!" : "Complete";
    $("resultsTime").textContent = skipped.length ? `${4 - skipped.length} of 4 solved` : fmtTime(total, true);
    const tier = tierFor(total);
    $("resultsTier").innerHTML = skipped.length ? "" : `${tier.name}<small>${tier.sub}</small>`;
    $("resultsTier").hidden = !!skipped.length;

    $("resultsList").innerHTML = ORDER.map((k) => {
      const b = state.blocks[k];
      const val = b.status === "solved"
        ? `<span class="val">${fmtTime(elapsed(b), true)}</span>`
        : `<span class="val muted">skipped!</span>`;
      return `<li><span class="name"><span class="dot ${k}"></span>${KINDS[k].name}</span>${val}</li>`;
    }).join("");

    const streak = updateStreak();
    $("streak").innerHTML = `🔥 ${streak.current} day streak <small>best ${streak.best}</small>`;

    $("results").hidden = false;
    $("leaderboard").hidden = false;
    loadBoard(lbTab);
    startCountdown();
  }

  // ---------- Leaderboard (top 10 + your rank, straight from the server) ----------

  let lbTab = "total";
  let lbRequest = 0;

  function myTime(tab) {
    if (tab === "total") {
      if (ORDER.some((k) => state.blocks[k].status !== "solved")) return null;
      return ORDER.reduce((s, k) => s + elapsed(state.blocks[k]), 0);
    }
    const b = state.blocks[tab];
    return b.status === "solved" ? elapsed(b) : null;
  }

  async function loadBoard(tab) {
    lbTab = tab;
    document.querySelectorAll("#lbTabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    $("leaderboard").style.setProperty("--lb-accent", tab === "total" ? "var(--text)" : `var(--${tab})`);
    $("lbSub").textContent = tab === "total" ? "Fastest to solve all four" : `Fastest ${KINDS[tab].name.toLowerCase()}`;
    $("lbList").innerHTML = `<li class="gap">loading…</li>`;
    if (special?.preview) {
      $("lbList").innerHTML = `<li class="gap">the leaderboard is off for this preview</li>`;
      $("lbFoot").textContent = "";
      return;
    }
    $("lbFoot").textContent = "";
    if (!online) { $("lbList").innerHTML = `<li class="gap">leaderboard's taking a break. try refreshing</li>`; return; }

    const mine = myTime(tab);
    const req = ++lbRequest;
    let data;
    try {
      await online.ready;
      data = await online.leaderboard(day.number, tab, mine != null ? Math.round(mine) : null);
    } catch {
      if (req === lbRequest) $("lbList").innerHTML = `<li class="gap">leaderboard's being shy. try refreshing</li>`;
      return;
    }
    if (req !== lbRequest) return;   // a newer tab was clicked

    const row = (r) => {
      const tier = tab === "total" ? `<small>${tierFor(r.ms).name}</small>` : "";
      return `<li class="${r.me ? "me" : ""}"><span class="rank">${r.rank}</span><span class="who">${escapeHtml(r.username)}${tier}</span><span class="t">${fmtTime(r.ms, true)}</span></li>`;
    };

    let html = data.top.map(row).join("");
    if (data.me && data.me.rank > 10) html += `<li class="gap">···</li>` + row({ ...data.me, me: true });
    if (!data.top.length) html = `<li class="gap">no one's here yet. be the first!</li>`;
    $("lbList").innerHTML = html;

    let foot;
    if (mine == null) {
      foot = tab === "total" ? "You had some skips, so no total today." : "You skipped this one today.";
    } else if (data.me) {
      foot = `You're <b>#${data.me.rank}</b> of ${data.count} today.`;
    } else if (online.profile) {
      foot = `You'd be <b>#${data.would_rank}</b> of ${data.count + 1} today.`;
    } else if (!online.isGuest) {
      foot = `You'd be <b>#${data.would_rank}</b> of ${data.count + 1} today.`;
    } else {
      foot = `You'd be <b>#${data.would_rank}</b> of ${data.count + 1} today.<br><button class="primary-btn lb-signin" id="lbSignIn">Sign in to save your spot</button>`;
    }
    $("lbFoot").innerHTML = foot;
    $("lbSignIn")?.addEventListener("click", () => { $("signInModal").hidden = false; });
  }

  $("lbTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn) loadBoard(btn.dataset.tab);
  });

  // ---------- Streak ----------
  // A streak stays alive as long as you finish every day, even if you skipped one.

  let accountStreak = 0;     // streak from days saved to your account

  async function refreshAccountStreak() {
    if (!online?.profile) { accountStreak = 0; return; }
    const days = new Set((await online.fetchMyDays()).filter((d) => d >= 1));   // streaks start at launch (#1)
    let n = days.has(day.number) ? day.number : day.number - 1, count = 0;
    while (days.has(n)) { count++; n--; }
    accountStreak = count;
  }

  function updateStreak() {
    const s = store.get("tala:streak") || { current: 0, best: 0, lastDay: null };
    if (special?.preview) return s;       // previews don't count toward your streak
    const yesterday = dayInfo(day.number - 1).key;
    if (s.lastDay !== day.key) {
      s.current = s.lastDay === yesterday ? s.current + 1 : 1;
      s.lastDay = day.key;
    }
    if (accountStreak > s.current) s.current = accountStreak;
    s.best = Math.max(s.best, s.current);
    store.set("tala:streak", s);
    return s;
  }

  // ---------- Share ----------

  function shareText() {
    const skipped = ORDER.some((k) => state.blocks[k].status === "skipped");
    const total = ORDER.reduce((s, k) => s + (state.blocks[k].status === "solved" ? elapsed(state.blocks[k]) : 0), 0);
    const cell = (k) => (state.blocks[k].status === "solved" ? EMOJI[k] : EMOJI.skipped);
    // Laid out like the logo: green yellow / pink blue
    return [
      `tala ${day.number >= 1 ? `#${day.number}` : "sneak peek"}${special ? " · Sunday Special" : ""} · ${skipped ? "" : `${fmtTime(total, true)} · `}🔥${updateStreak().current}`,
      `${cell("green")}${cell("yellow")}`,
      `${cell("pink")}${cell("blue")}`,
    ].join("\n");
  }

  async function share() {
    const text = shareText();
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ text }); return; } catch { /* cancelled */ }
    }
    try { await navigator.clipboard.writeText(text); toast("copied! go brag"); }
    catch { toast("couldn't copy. try again?"); }
  }

  // Reload when the clock passes 3am ET while the page is open. (Compares against the
  // device clock at load time, so a device with a wrong clock can't cause a reload loop.)
  const loadedOnClockDay = clockDay().number;
  let countdownTimer = null;
  function startCountdown() {
    clearInterval(countdownTimer);
    const update = () => {
      const now = clockDay();
      $("countdown").textContent = fmtClock(now.msLeft);
      if (now.number !== loadedOnClockDay && !current) location.reload(); // new day arrived
    };
    update();
    countdownTimer = setInterval(update, 1000);
  }

  // ----- Puzzle view -----

  async function openPuzzle(key) {
    if (locked || !online) return;
    locked = true;
    let res;
    try {
      res = await online.start(key);
    } catch (err) {
      locked = false;
      toast(explain(err), 3500);
      if (err.code === "already_finished" || err.code === "locked") sync();
      return;
    }
    locked = false;

    const b = state.blocks[key];
    b.status = "playing";
    b.step = res.step;
    b.start = Date.now() - Number(res.elapsed_ms || 0);
    b.q = res.question;
    save();

    current = key;
    input = "";
    fractionMode = false;

    const view = $("puzzleView");
    view.style.setProperty("--accent", `var(--${key})`);
    view.style.setProperty("--accent-ink", `var(--${key}-ink)`);
    $("puzzleKind").textContent = special ? (special.theme || b.q?.theme || "Sunday Special") : KINDS[key].name;
    $("puzzleStep").textContent = special ? `Step ${ORDER.indexOf(key) + 1} of 4` : `${ORDER.indexOf(key) + 1} of 4`;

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
    locked = false;
    $("puzzleView").hidden = true;
    $("boardView").hidden = false;
    renderBoard();
    if (popKey) setTimeout(() => renderBoard(popKey), 250);
  }

  let fractionMode = false;     // true when today's Challenge answer is a fraction

  function renderInput() {
    const a = $("answer");
    a.classList.toggle("frac-mode", fractionMode);
    if (fractionMode) {
      const [top, bottom] = input.split("/");
      const onBottom = input.includes("/");
      a.innerHTML = `<span class="frac"><span class="${onBottom ? "" : "on"}">${top || "&nbsp;"}</span><i></i><span class="${onBottom ? "on" : ""}">${bottom || "&nbsp;"}</span></span>`;
      a.classList.toggle("has-value", !!input);
      return;
    }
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
    if (fb.classList.contains("bad") || fb.classList.contains("yay")) { fb.textContent = ""; fb.className = "feedback"; }

    if (k === "enter") return submit();
    if (k === "back") input = input.slice(0, -1);
    else if (input.length < 12) {
      if (fractionMode && (k === "-" || k === ".")) return; // fractions: just top / bottom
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

  async function submit() {
    if (!input || locked) return;
    const key = current;
    const b = state.blocks[key];
    locked = true;
    let res;
    try {
      res = await online.answer(key, input);
    } catch (err) {
      locked = false;
      toast(explain(err), 3500);
      return;
    }

    if (!res.correct) { locked = false; return wrongAnswer(); }

    if (!res.done) {
      b.step += 1;
      b.q = res.question;
      save();
      if (b.q.kind === "chain") {            // Collatz: next tile appears right away
        input = "";
        locked = false;
        renderInput();
        showQuestion(key, false);
        return;
      }
      $("answer").classList.add("correct");   // next question in the round
      const yay = ["woot woot!", "nice, you crushed that", "score!", "okay smarty pants :)", "on a roll"];
      $("feedback").textContent = yay[Math.floor(Math.random() * yay.length)];
      $("feedback").className = "feedback yay";
      setTimeout(() => {
        input = "";
        locked = false;
        $("answer").classList.remove("correct");
        renderInput();
        showQuestion(key, true);
      }, 280);
      return;
    }

    // Finished this puzzle: the server measured the time
    b.ms = Number(res.ms);
    if (res.question?.kind === "chain") { b.q = res.question; showQuestion(key, false); }
    solved(key);
  }

  function solved(key) {
    const b = state.blocks[key];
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
    const a = $("answer");
    a.classList.remove("shake");
    void a.offsetWidth;
    a.classList.add("shake");
    const lines = ["not quite, but you got this", "nope, try again", "so close...but a little far", "try again, time's ticking!"];
    $("feedback").textContent = lines[Math.floor(Math.random() * lines.length)];
    $("feedback").className = "feedback bad";
    if (navigator.vibrate) navigator.vibrate(40);
    setTimeout(() => { input = ""; renderInput(); a.classList.remove("shake"); }, 420);
  }

  function showQuestion(key, animate) {
    const q = state.blocks[key].q || {};
    const el = $("question");

    if (q.kind === "story") {
      el.classList.remove("chain", "long");
      el.classList.add("story");
      el.innerHTML =
        `<span class="story-setup">${escapeHtml(q.setup)}</span>` +
        `<span class="story-rules">${(q.rules || []).map((r, i) => `<span class="rule-row"><b>${i + 1}.</b><span>${escapeHtml(r)}</span></span>`).join("")}</span>` +
        `<span class="story-q">${escapeHtml(q.q)}</span>`;
      if (animate) { el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap"); }
      $("questionNote").hidden = true;
      $("roundDots").hidden = true;
      return;
    }

    if (q.kind === "chain") {
      const chain = q.chain || [q.start];
      let shown = chain;
      const cut = shown.length > 8;
      if (cut) shown = shown.slice(-8);                   // keep it short on small screens
      const tiles = shown.map((n, i) => `<b class="tile${i === shown.length - 1 ? " now" : ""}">${n}</b>`);
      if (cut) tiles.unshift(`<span class="more">…</span>`);
      if (!q.done) tiles.push(`<b class="tile next">?</b>`);

      el.classList.remove("long", "story");
      el.classList.add("chain");
      el.innerHTML =
        `<span class="chain-start">Start at ${q.start}</span>` +
        `<span class="chain-tiles">${tiles.join('<i class="arrow">→</i>')}</span>`;
      $("questionNote").innerHTML = `<span class="rule-lead">Keep filling in the next number until you reach 1.</span><span class="rule"><b>Even:</b> ÷ 2</span><span class="rule"><b>Odd:</b> × 3 + 1</span>`;
      $("questionNote").hidden = false;
      $("roundDots").hidden = true;
      return;
    }

    el.classList.remove("chain", "story");
    fractionMode = !!q.fraction;
    const note = q.fraction ? "Answer as a fraction. Tap / to move to the bottom number." : KINDS[key].note;
    $("questionNote").textContent = note;
    $("questionNote").hidden = !note;
    const text = q.q || "";
    el.textContent = text;
    el.classList.toggle("long", text.length > 40);
    if (animate) { el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap"); }

    // Progress dots for multi-question rounds
    const dots = $("roundDots");
    const total = q.kind === "list" ? q.total : 1;
    const step = q.kind === "list" ? q.index : 0;
    dots.hidden = total < 2;
    dots.innerHTML = Array.from({ length: total }, (_, i) => `<i class="${i < step ? "done" : i === step ? "now" : ""}"></i>`).join("");
  }

  // ----- Celebration -----

  // "Fast" target per puzzle, in seconds. Placeholder numbers; tune with real puzzles.
  const FAST = { green: 30, yellow: 45, blue: 30, pink: 60 };

  function cheerFor(key, ms) {
    const s = ms / 1000;
    // Collatz: about 3 seconds per step counts as fast
    const chain = state.blocks.blue.q?.chain;
    const f = special ? 60 : key === "blue" && chain ? (chain.length - 1) * 3 : FAST[key];
    if (s < f * 0.5) return "Prestissimo!";
    if (s < f)       return "Presto!";
    if (s < f * 2)   return "Allegro!";
    return "Bravo!";
  }

  async function skip() {
    const key = current;
    locked = true;
    try {
      await online.skip(key);
    } catch (err) {
      locked = false;
      toast(explain(err), 3500);
      return;
    }
    const b = state.blocks[key];
    b.status = "skipped";
    b.ms = null;
    unlockNext(key);
    save();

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

  $("answer").addEventListener("click", () => {
    if (fractionMode && input && !input.includes("/")) press("/");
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
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => { b.closest(".modal").hidden = true; }));

  $("shareBtn").addEventListener("click", share);

  // ---------- Tester reset (localhost, or any link ending in ?dev) ----------
  // Works for guests only, so it can't be used to redo a leaderboard time.

  // Only on your own computer (Live Server). Turned off on the live site for launch.
  const isTester = ["localhost", "127.0.0.1", ""].includes(location.hostname);
  if (isTester) {
    $("devResetBtn").hidden = false;
    $("devResetBtn").addEventListener("click", async () => {
      if (online && !online.isGuest) { toast("Sign out first: reset only works for guests.", 3500); return; }
      try { await online?.resetToday(); } catch (err) { console.warn(err); }
      try {
        Object.keys(localStorage).filter((k) => k.startsWith("tala:")).forEach((k) => localStorage.removeItem(k));
      } catch { /* storage unavailable */ }
      location.reload();
    });
  }

  // ---------- Account (sign in, username) ----------

  function openUsername(rename) {
    $("usernameTitle").textContent = rename ? "Change username" : "Pick a username";
    $("usernameInput").value = rename ? (online.profile?.username || "") : "";
    $("usernameHint").textContent = "3–20 letters, numbers or underscores";
    $("usernameHint").className = "field-hint";
    $("usernameModal").hidden = false;
    setTimeout(() => $("usernameInput").focus(), 50);
  }

  if (online) {
    let lastUserId = null, lastGuest = null;
    online.onChange(async ({ user, profile, isGuest }) => {
      const btn = $("accountBtn");
      btn.classList.toggle("signed-in", !!profile);
      btn.setAttribute("aria-label", profile ? `Account: ${profile.username}` : "Sign in");
      if (user && !isGuest && !profile) { $("signInModal").hidden = true; openUsername(false); }
      if (profile) $("signInModal").hidden = true;

      // Different account, or a guest who just signed in: refresh from the server
      if (user?.id !== lastUserId || isGuest !== lastGuest) {
        const first = lastUserId === null;
        lastUserId = user?.id ?? null;
        lastGuest = isGuest;
        if (!first) await sync();
        if (profile) { try { await online.saveResult(); } catch { /* nothing to save */ } }
        await refreshAccountStreak();
        if (!$("results").hidden) renderResults();
      }
    });

    $("accountBtn").addEventListener("click", () => {
      if (online.profile) {
        $("accountName").textContent = online.profile.username;
        $("showOnBoard").checked = online.profile.show_on_leaderboard !== false;
        $("accountModal").hidden = false;
      }
      else if (online.user && !online.isGuest) openUsername(false);
      else $("signInModal").hidden = false;
    });
    $("googleBtn").addEventListener("click", async () => {
      const btn = $("googleBtn");
      btn.disabled = true;
      try {
        await online.signIn();           // normally this leaves the page for Google
      } catch (err) {
        console.warn(err);
        toast("google sign-in didn't open. try again?", 4000);
      }
      setTimeout(() => { btn.disabled = false; }, 4000);
    });
    $("signOutBtn").addEventListener("click", async () => { $("accountModal").hidden = true; await online.signOut(); toast("signed out. see you tomorrow"); });
    $("showOnBoard").addEventListener("change", async (e) => {
      const show = e.target.checked;
      const problem = await online.setShowOnLeaderboard(show);
      if (problem) { e.target.checked = !show; toast(problem); return; }
      toast(show ? "you're on the leaderboard" : "you're hidden from the leaderboard");
      if (!$("results").hidden) loadBoard(lbTab);
    });
    $("changeUsernameBtn").addEventListener("click", () => { $("accountModal").hidden = true; openUsername(true); });
    $("usernameCancel").addEventListener("click", () => { $("usernameModal").hidden = true; });
    $("usernameInput").addEventListener("input", () => {
      const problem = online.checkUsername($("usernameInput").value.trim());
      $("usernameHint").textContent = problem && $("usernameInput").value ? problem : "3–20 letters, numbers or underscores";
      $("usernameHint").className = "field-hint" + (problem && $("usernameInput").value ? " bad" : "");
    });
    $("usernameForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("usernameSave").disabled = true;
      const problem = await online.setUsername($("usernameInput").value);
      $("usernameSave").disabled = false;
      if (problem) { $("usernameHint").textContent = problem; $("usernameHint").className = "field-hint bad"; return; }
      $("usernameModal").hidden = true;
      toast(`hi @${online.profile.username}!`);
      if (!$("results").hidden) renderResults();
    });
  } else {
    $("accountBtn").hidden = true;
  }

  // Sunday Specials get their own How to play
  if (special) applySpecial(special);

  // ---------- Start ----------

  renderDayLabel();
  renderBoard();
  if (!store.get("tala:seenHelp")) $("helpModal").hidden = false;

  if (!online) {
    toast("can't connect right now. check your wifi and refresh?", 6000);
  } else {
    sync().then(() => {
      // Refreshed mid-puzzle? Drop right back in (the server's clock kept running).
      const inProgress = ORDER.find((k) => state.blocks[k].status === "playing");
      if (inProgress && !current) openPuzzle(inProgress);
    });
  }
})();
