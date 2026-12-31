/* ==========================================================
   tala — team analytics dashboard  (playtala.com/?analytics)

   Sign in with Google. Only emails listed in the database's
   admin_emails table get numbers back (checked on the server).
   ========================================================== */

(function () {
  "use strict";
  if (!new URLSearchParams(location.search).has("analytics")) return;

  const COLORS = { green: "var(--green)", yellow: "var(--yellow)", blue: "var(--blue)", pink: "var(--pink)" };
  const NAMES = { green: "Mental math", yellow: "Pattern", blue: "Collatz", pink: "Challenge" };
  const ORDER = ["green", "yellow", "blue", "pink"];
  let days = 30;
  let stats = null;

  // ---------- page shell ----------
  document.title = "tala · team dashboard";
  document.querySelector(".app").hidden = true;
  const root = document.createElement("main");
  root.className = "dash";
  document.body.prepend(root);

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dateOf = (day) => new Date(Date.UTC(2026, 11, 25) + (day - 1) * 86400000);
  const short = (day) => dateOf(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const iso = (day) => dateOf(day).toISOString().slice(0, 10);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const secs = (s) => (s == null ? "–" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);

  const header = (right = "") => `
    <header class="dash-head">
      <div><span class="wordmark small"><span class="c-green">t</span><span class="c-yellow">a</span><span class="c-pink">l</span><span class="c-blue">a</span></span>
      <span class="dash-title">team dashboard</span></div>
      <div class="dash-right">${right}</div>
    </header>`;

  function message(html) { root.innerHTML = header() + `<section class="dash-card dash-msg">${html}</section>`; }

  // ---------- charts (plain HTML bars) ----------

  // Vertical bars, one per day. series = [{key, color, label}]
  function barChart(rows, series, { height = 140 } = {}) {
    const totals = rows.map((r) => series.reduce((s, x) => s + (r[x.key] || 0), 0));
    const max = Math.max(1, ...totals);
    const bars = rows.map((r, i) => {
      const parts = series.map((x) => `<i style="height:${((r[x.key] || 0) / max) * 100}%;background:${x.color}" title="${esc(x.label)}: ${r[x.key] || 0}"></i>`).join("");
      const sunday = r.dow === 0 ? " sunday" : "";
      return `<div class="vbar${sunday}" title="${short(r.day)}: ${totals[i]}"><span class="vbar-n">${totals[i] || ""}</span><div class="vbar-stack">${parts}</div><span class="vbar-x">${rows.length <= 14 || i % Math.ceil(rows.length / 10) === 0 ? short(r.day) : ""}</span></div>`;
    }).join("");
    const legend = series.length > 1 ? `<div class="legend">${series.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join("")}</div>` : "";
    return `${legend}<div class="vchart" style="height:${height}px">${bars}</div>`;
  }

  // Horizontal bars with labels
  function hbars(items) {
    const max = Math.max(1, ...items.map((x) => x.value));
    return `<div class="hchart">${items.map((x) => `
      <div class="hrow"><span class="hlabel">${esc(x.label)}</span>
      <span class="htrack"><i style="width:${(x.value / max) * 100}%;background:${x.color || "var(--text)"}"></i></span>
      <span class="hval">${x.value}${x.note ? ` <small>${esc(x.note)}</small>` : ""}</span></div>`).join("")}</div>`;
  }

  // ---------- downloads ----------

  function download(name, header, rows) {
    const csv = [header, ...rows].map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function downloadDaily() {
    download(`tala-daily-${iso(stats.from)}-to-${iso(stats.today)}.csv`,
      ["date", "day #", "weekday", "players", "new players", "returning players", "guests", "signed in", "finished all four", "on leaderboard", "new accounts"],
      stats.daily.map((r) => [iso(r.day), r.day, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][r.dow], r.players, r.new_players, r.returning_players, r.guests, r.signed_in, r.finished_all, r.leaderboard, r.new_accounts]));
  }

  function downloadPuzzles() {
    download(`tala-puzzles-${iso(stats.from)}-to-${iso(stats.today)}.csv`,
      ["puzzle", "started", "solved", "skipped", "skip %", "median time (s)", "fastest time (s)"],
      ORDER.map((k) => { const p = stats.puzzles[k] || {}; return [NAMES[k], p.started || 0, p.solved || 0, p.skipped || 0, pct(p.skipped || 0, p.started || 0), p.median_s ?? "", p.fastest_s ?? ""]; }));
  }

  // ---------- render ----------

  function render() {
    const d = stats.daily;
    const today = d[d.length - 1] || {};
    const sum = (k, rows = d) => rows.reduce((s, r) => s + (r[k] || 0), 0);
    const sundays = d.filter((r) => r.dow === 0), weekdays = d.filter((r) => r.dow !== 0);
    const avg = (k, rows) => (rows.length ? Math.round(sum(k, rows) / rows.length) : 0);
    const P = (k) => stats.puzzles[k] || { started: 0, solved: 0, skipped: 0 };

    const funnel = [];
    ORDER.forEach((k) => {
      funnel.push({ label: `Started ${NAMES[k].toLowerCase()}`, value: P(k).started, color: COLORS[k] });
    });
    funnel.push({ label: "Finished all four", value: sum("finished_all"), color: "var(--text)" });

    const user = window.TalaOnline.user;
    root.innerHTML = header(`<span class="muted">${esc(user?.email || "")}</span> <button class="ghost-btn small" id="dashOut">Sign out</button>`) + `
      <div class="dash-range">
        ${[7, 30, 90].map((n) => `<button class="${n === days ? "active" : ""}" data-days="${n}">Last ${n} days</button>`).join("")}
        <span class="muted">${short(stats.from)} – ${short(stats.today)}</span>
      </div>

      <section class="dash-kpis">
        <div class="kpi"><span>Players today</span><b>${today.players || 0}</b></div>
        <div class="kpi"><span>Players (${days} days)</span><b>${stats.players_total}</b></div>
        <div class="kpi"><span>Came back 2+ days</span><b>${stats.returning}</b><small>${pct(stats.returning, stats.players_total)}%</small></div>
        <div class="kpi"><span>Accounts</span><b>${stats.accounts_total}</b></div>
        <div class="kpi"><span>On leaderboard today</span><b>${today.leaderboard || 0}</b></div>
        <div class="kpi"><span>Puzzles ready through</span><b>${stats.puzzles_ready_through ? short(stats.puzzles_ready_through) : "–"}</b><small>${stats.unused_challenges} unused challenges</small></div>
      </section>

      <section class="dash-card">
        <h2>Players per day</h2>
        <p class="muted">Anyone who started at least one puzzle. Sundays are marked with a dot.</p>
        ${barChart(d, [{ key: "signed_in", color: "var(--blue)", label: "Signed in" }, { key: "guests", color: "var(--locked)", label: "Guests" }])}
      </section>

      <section class="dash-card">
        <h2>New vs returning players</h2>
        <p class="muted">Returning = played on an earlier day too. Guests count as returning when they come back in the same browser.</p>
        ${barChart(d, [{ key: "returning_players", color: "var(--green)", label: "Returning" }, { key: "new_players", color: "var(--yellow)", label: "New" }])}
      </section>

      <section class="dash-card">
        <h2>How many days people played</h2>
        <p class="muted">Each player counted once, over the selected days.</p>
        ${hbars(Object.entries(stats.visit_buckets || {}).map(([label, value]) => ({ label, value, color: "var(--blue)" })))}
      </section>

      <section class="dash-card">
        <h2>Finished all four, per day</h2>
        ${barChart(d, [{ key: "finished_all", color: "var(--green)", label: "Finished" }])}
      </section>

      <section class="dash-card">
        <h2>Where people drop off</h2>
        <p class="muted">Totals over the selected days.</p>
        ${hbars(funnel)}
      </section>

      <section class="dash-card">
        <h2>Each puzzle</h2>
        ${hbars(ORDER.map((k) => ({ label: NAMES[k], value: P(k).solved, color: COLORS[k], note: `solved · ${P(k).skipped} skipped (${pct(P(k).skipped, P(k).started)}%)` })))}
        <table class="dash-table">
          <tr><th>Puzzle</th><th>Started</th><th>Solved</th><th>Skipped</th><th>Median time</th><th>Fastest</th></tr>
          ${ORDER.map((k) => `<tr><td><span class="dot ${k}"></span> ${NAMES[k]}</td><td>${P(k).started}</td><td>${P(k).solved}</td><td>${P(k).skipped}</td><td>${secs(P(k).median_s)}</td><td>${secs(P(k).fastest_s)}</td></tr>`).join("")}
        </table>
      </section>

      <section class="dash-card">
        <h2>Sunday Specials vs other days</h2>
        ${hbars([
          { label: "Avg players, Sundays", value: avg("players", sundays), color: "var(--pink)" },
          { label: "Avg players, other days", value: avg("players", weekdays), color: "var(--locked)" },
          { label: "Finish rate, Sundays %", value: pct(sum("finished_all", sundays), sum("players", sundays)), color: "var(--pink)" },
          { label: "Finish rate, other days %", value: pct(sum("finished_all", weekdays), sum("players", weekdays)), color: "var(--locked)" },
        ])}
      </section>

      <section class="dash-card">
        <h2>New accounts per day</h2>
        ${barChart(d, [{ key: "new_accounts", color: "var(--yellow)", label: "New accounts" }], { height: 100 })}
      </section>

      <section class="dash-card">
        <h2>Downloads</h2>
        <p class="muted">Spreadsheet files (CSV) for the selected days. They open in Excel, Numbers or Google Sheets.</p>
        <div class="dash-downloads">
          <button class="primary-btn" id="dlDaily">Daily numbers</button>
          <button class="primary-btn" id="dlPuzzles">Puzzle stats</button>
        </div>
      </section>`;

    root.querySelectorAll("[data-days]").forEach((b) => b.addEventListener("click", () => { days = Number(b.dataset.days); load(); }));
    root.querySelector("#dlDaily").addEventListener("click", downloadDaily);
    root.querySelector("#dlPuzzles").addEventListener("click", downloadPuzzles);
    root.querySelector("#dashOut").addEventListener("click", async () => { await window.TalaOnline.signOut(); start(); });
  }

  async function load() {
    try {
      stats = await window.TalaOnline.adminStats(days);
      render();
    } catch (err) {
      if (err.code === "not_allowed") {
        message(`<h2>This page is for the tala team</h2><p class="muted">You're signed in as ${esc(window.TalaOnline.user?.email || "a different account")}.</p><button class="ghost-btn" id="dashOut">Sign out</button>`);
        root.querySelector("#dashOut").addEventListener("click", async () => { await window.TalaOnline.signOut(); start(); });
      } else {
        message(`<h2>Couldn't load the numbers</h2><p class="muted">Check your connection and refresh.</p>`);
      }
    }
  }

  async function start() {
    if (!window.TalaOnline) { message(`<h2>Can't connect right now</h2><p class="muted">Refresh to try again.</p>`); return; }
    message(`<p class="muted">loading…</p>`);
    try { await window.TalaOnline.ready; } catch { /* handled below */ }
    if (window.TalaOnline.isGuest) {
      message(`<h2>Team sign-in</h2><p class="muted">Sign in with the Google account on the team list.</p><button class="google-btn" id="dashIn">Continue with Google</button>`);
      root.querySelector("#dashIn").addEventListener("click", () => window.TalaOnline.signIn());
      return;
    }
    load();
  }

  start();
})();
