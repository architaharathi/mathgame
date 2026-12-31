// ==========================================================
// tala — nightly puzzle generator (Supabase Edge Function)
//
// Runs every night (Supabase Cron). Makes sure today and the next
// 7 days have puzzles in the `puzzles` table, following the rules:
//
//   Mental math  3 different random operations
//                +  (2–100) + (2–100)       −  addition in reverse
//                ×  (2–12) × (2–100)        ÷  multiplication in reverse
//                Whole numbers only, never negative, no exact repeats.
//   Pattern      easy → medium → harder, the ? anywhere but first,
//                whole numbers 0–999, no exact repeats.
//   Collatz      1–2 digit start, 2–29 steps, no repeat within 70 days.
//   Challenge    from `challenge_bank`: difficulty matches the weekday
//                (1 = Sunday … 7 = Saturday), avoids topics used in the
//                last 6 days, never reuses a problem unless the bank is empty.
//
// This code can be public: puzzles use real randomness and are saved
// straight to the database, so reading the code doesn't reveal answers.
// ==========================================================

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const LAUNCH_DATE = "2027-01-01";   // day #1 (keep in sync with tala_today() in the database)
const DAYS_AHEAD = 7;
const COLLATZ_NO_REPEAT_DAYS = 70;

// ---------- Randomness (unpredictable, not seeded) ----------

const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

type QA = { q: string; a: string; key: string };

// ---------- Mental math ----------

const MAKERS: Record<string, () => QA> = {
  add() {
    const a = int(2, 100), b = int(2, 100);
    return { q: `${a} + ${b}`, a: String(a + b), key: `+${Math.min(a, b)},${Math.max(a, b)}` };
  },
  sub() {
    const a = int(2, 100), b = int(2, 100), c = a + b;
    return { q: `${c} − ${a}`, a: String(b), key: `-${c},${a}` };
  },
  mul() {
    const a = int(2, 12), b = int(2, 100);
    const q = rand() < 0.5 ? `${a} × ${b}` : `${b} × ${a}`;
    return { q, a: String(a * b), key: `x${Math.min(a, b)},${Math.max(a, b)}` };
  },
  div() {
    const a = int(2, 12), b = int(2, 100);
    return { q: `${a * b} ÷ ${a}`, a: String(b), key: `/${a * b},${a}` };
  },
};

function mentalMath(used: Set<string>): QA[] {
  return shuffle(["add", "sub", "mul", "div"]).slice(0, 3).map((op) => {
    for (let tries = 0; ; tries++) {
      const p = MAKERS[op]();
      // After years of puzzles, a rare repeat is allowed rather than failing
      if (!used.has(p.key) || tries > 450) { used.add(p.key); return p; }
    }
  });
}

// ---------- Patterns ----------

const ok = (t: number[]) => t.every((x) => Number.isInteger(x) && x >= 0 && x <= 999) && new Set(t).size > 2;
const seq = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

const FAMILIES: Record<string, () => number[]> = {
  counting() {
    const d = int(2, 12);
    if (rand() < 0.65) { const s = int(1, 60); return seq(5, (i) => s + d * i); }
    const s = int(d * 4 + 1, d * 4 + 60);
    return seq(5, (i) => s - d * i);
  },
  multiplying() {
    const ratio = pick([2, 2, 3, 3, 4, 5]), s = int(1, 12);
    return seq(5, (i) => s * ratio ** i);
  },
  powers() {
    const roll = rand();
    if (roll < 0.15) { const k = int(1, 5); return seq(5, (i) => (k + i) ** 3); }       // cubes
    const k = int(1, 16);
    if (roll < 0.55) return seq(5, (i) => (k + i) ** 2);                                 // squares
    const c = pick([-1, 1, 2, 3, 5, 10]);
    return seq(5, (i) => (k + i) ** 2 + c);                                              // squares ± a number
  },
  growingGaps() {
    let x = int(1, 30), gap = int(1, 8);
    const inc = int(1, 4), t = [x];
    for (let i = 1; i < 6; i++) { x += gap; gap += inc; t.push(x); }
    return t;
  },
  fibonacci() {
    const t = [int(1, 9), int(1, 12)];
    while (t.length < 6) t.push(t[t.length - 1] + t[t.length - 2]);
    return t;
  },
  alternating() {
    const rules = pick([
      () => { const a = int(1, 6); return [(x: number) => x + a, (x: number) => x * 2]; },
      () => { const a = int(1, 5); return [(x: number) => x * 2, (x: number) => x - a]; },
      () => { const a = int(5, 15), b = int(1, a - 1); return [(x: number) => x + a, (x: number) => x - b]; },
      () => { const a = int(1, 4); return [(x: number) => x + a, (x: number) => x * 3]; },
    ])();
    const t = [int(1, 12)];
    for (let i = 1; i < 6; i++) t.push(rules[(i - 1) % 2](t[i - 1]));
    return t;
  },
};

const PATTERN_TIERS = [["counting", "multiplying"], ["powers", "growingGaps"], ["fibonacci", "alternating"]];

function patterns(used: Set<string>): QA[] {
  return PATTERN_TIERS.map((tier) => {
    for (let tries = 0; tries < 500; tries++) {
      const terms = FAMILIES[pick(tier)]();
      if (!ok(terms)) continue;
      const key = terms.join(",");
      if (used.has(key) && tries < 450) continue;
      used.add(key);
      const hole = int(1, terms.length - 1);
      return { q: terms.map((x, i) => (i === hole ? "?" : x)).join(", "), a: String(terms[hole]), key };
    }
    throw new Error("Couldn't build a pattern");
  });
}

// ---------- Collatz ----------

function collatzSeq(n: number): number[] {
  const s = [n];
  while (n !== 1) { n = n % 2 === 0 ? n / 2 : 3 * n + 1; s.push(n); }
  return s;
}
const COLLATZ_POOL: number[] = [];
for (let n = 2; n <= 99; n++) {
  const steps = collatzSeq(n).length - 1;
  if (steps >= 2 && steps < 30) COLLATZ_POOL.push(n);
}

function collatz(recentStarts: number[]) {
  const recent = new Set(recentStarts.slice(-(COLLATZ_NO_REPEAT_DAYS - 1)));
  const options = COLLATZ_POOL.filter((n) => !recent.has(n));
  const start = pick(options.length ? options : COLLATZ_POOL);
  return { start, seq: collatzSeq(start) };
}

// ---------- Challenge ----------

type Challenge = { id: number; question: string; answer: string; difficulty: number; topic: string | null; used_day: number | null };

function pickChallenge(bank: Challenge[], weekday: number, recentTopics: Set<string>): Challenge | null {
  const want = weekday + 1;                                    // Sunday = 1 … Saturday = 7
  const unused = bank.filter((c) => c.used_day == null);
  const freshTopic = (c: Challenge) => !c.topic || !recentTopics.has(c.topic.toLowerCase());
  const byCloseness = (list: Challenge[]) => list.sort((a, b) => Math.abs(a.difficulty - want) - Math.abs(b.difficulty - want));

  const tries = [
    unused.filter((c) => c.difficulty === want && freshTopic(c)),
    unused.filter((c) => c.difficulty === want),
    byCloseness(unused.filter(freshTopic)),
    byCloseness(unused),
  ];
  for (const list of tries) if (list.length) return list[0].difficulty === want ? pick(list) : list[0];

  // Bank used up: reuse the one used longest ago, so the game never breaks
  const oldest = bank.slice().sort((a, b) => (a.used_day ?? 0) - (b.used_day ?? 0))[0];
  return oldest ?? null;
}

// ---------- Dates ----------

function dateFor(day: number): string {
  const [y, m, d] = LAUNCH_DATE.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + (day - 1) * 86400000).toISOString().slice(0, 10);
}

function weekdayFor(day: number): number {
  const [y, m, d] = LAUNCH_DATE.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + (day - 1) * 86400000).getUTCDay();
}

// ---------- Main ----------

Deno.serve(async (req) => {
  // Only the nightly Cron job (which sends the secret) may run this.
  // The secret is set in Supabase → Edge Functions → Secrets as CRON_SECRET.
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || req.headers.get("x-tala-cron") !== secret) {
    return Response.json({ ok: false, error: "not allowed" }, { status: 401 });
  }

  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });

    const { data: today, error: todayErr } = await db.rpc("tala_today");
    if (todayErr) throw todayErr;

    // Load every existing day (in pages) to enforce the no-repeat rules
    const existing: { day: number; data: any }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from("puzzles").select("day, data").order("day").range(from, from + 999);
      if (error) throw error;
      existing.push(...data);
      if (data.length < 1000) break;
    }
    const have = new Set(existing.map((r) => r.day));
    const usedMath = new Set<string>();
    const usedPatterns = new Set<string>();
    const starts: number[] = [];
    const topicsByDay = new Map<number, string>();
    for (const r of existing) {
      if (r.data.special) continue;                    // Sunday Specials don't use the generators
      r.data.green?.forEach((p: QA) => usedMath.add(p.key));
      r.data.yellow?.forEach((p: QA) => usedPatterns.add(p.key));
      if (r.data.blue?.start) starts.push(r.data.blue.start);
      if (r.data.pink?.topic) topicsByDay.set(r.day, String(r.data.pink.topic).toLowerCase());
    }

    const { data: bank, error: bankErr } = await db.from("challenge_bank").select("id, question, answer, difficulty, topic, used_day");
    if (bankErr) throw bankErr;

    const created: number[] = [];
    // Dated content: each day's Challenge (Mon–Sat) or Sunday Special, from daily_content
    const wantDates: string[] = [];
    for (let day = today as number; day <= (today as number) + DAYS_AHEAD; day++) wantDates.push(dateFor(day));
    const { data: content, error: contentErr } = await db.from("daily_content").select("date, kind, data").in("date", wantDates);
    if (contentErr) throw contentErr;
    const byDate = new Map((content ?? []).map((c: any) => [c.date, c]));

    for (let day = today as number; day <= (today as number) + DAYS_AHEAD; day++) {
      if (have.has(day)) continue;
      const planned: any = byDate.get(dateFor(day));

      // ---- Sunday Special: one logic game, its four steps fill the four quarters ----
      if (planned?.kind === "logic") {
        const g = planned.data;
        const data = {
          special: { theme: g.theme, emoji: g.emoji, type: g.type, setup: g.setup, rules: g.rules },
          green: [g.steps[0]], yellow: [g.steps[1]], blue: [g.steps[2]], pink: [g.steps[3]],
        };
        const { error: insErr } = await db.from("puzzles").insert({ day, data });
        if (insErr) throw insErr;
        created.push(day);
        continue;
      }

      // ---- Regular day: auto mental math, pattern, Collatz + the dated Challenge ----
      let ch: Challenge | null = null;
      let pink;
      if (planned?.kind === "challenge") {
        const c = planned.data;
        pink = { id: null, q: c.q, a: String(c.a), topic: c.topic ?? null, difficulty: c.difficulty ?? null, hint: c.hint ?? null };
      } else {
        // No dated problem for this day: fall back to the backup bank
        const recentTopics = new Set<string>();
        for (let d = day - 6; d < day; d++) if (topicsByDay.has(d)) recentTopics.add(topicsByDay.get(d)!);
        ch = pickChallenge(bank as Challenge[], weekdayFor(day), recentTopics);
        pink = ch
          ? { id: ch.id, q: ch.question, a: ch.answer, topic: ch.topic, difficulty: ch.difficulty }
          : { id: null, q: "Today's challenge is on its way. Type 0 to finish.", a: "0", topic: null, difficulty: null };
      }

      const blue = collatz(starts);
      const data = { green: mentalMath(usedMath), yellow: patterns(usedPatterns), blue, pink };

      const { error: insErr } = await db.from("puzzles").insert({ day, data });
      if (insErr) throw insErr;

      starts.push(blue.start);
      if (ch) {
        ch.used_day = day;
        if (ch.topic) topicsByDay.set(day, ch.topic.toLowerCase());
        await db.from("challenge_bank").update({ used_day: day }).eq("id", ch.id);
      }
      created.push(day);
    }

    // Tidy up: keep 90 days of play history for the team dashboard (results keep the record forever)
    await db.from("plays").delete().lt("day", (today as number) - 90);

    const unusedChallenges = (bank as Challenge[]).filter((c) => c.used_day == null).length;
    return Response.json({ ok: true, today, created, ready_through: (today as number) + DAYS_AHEAD, unused_challenges: unusedChallenges });
  } catch (err) {
    console.error(err);
    return Response.json({ ok: false, error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
});
