/* ==========================================================
   tala — daily puzzle generator

   Makes the Mental math, Pattern and Collatz puzzles for any day.
   Everything comes from a seed based on the day number, so every
   player gets the exact same puzzles without needing a server.

   To enforce "never repeat", it replays every day from launch up
   to the requested day and remembers what was already used. (It's
   fast: thousands of days take a few milliseconds.)

   ⚠️ Changing anything here changes which puzzles appear on every
   day, including past ones. Once the database exists, generated
   days get saved there so the past stays fixed.
   ========================================================== */

(function () {
  "use strict";

  // ---------- Seeded randomness ----------

  function hashSeed(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const rngFor = (seed) => mulberry32(hashSeed(seed));
  const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
  function shuffle(r, arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- Mental math ----------
  // Addition:       (2–100) + (2–100)
  // Subtraction:    an addition problem in reverse (whole numbers, never negative)
  // Multiplication: (2–12) × (2–100)
  // Division:       a multiplication problem in reverse (whole numbers only)
  // 3 different operations per day, picked at random. No exact repeats, ever.

  const MAKERS = {
    add(r) {
      const a = int(r, 2, 100), b = int(r, 2, 100);
      return { q: `${a} + ${b}`, a: a + b, key: `+${Math.min(a, b)},${Math.max(a, b)}` };
    },
    sub(r) {
      const a = int(r, 2, 100), b = int(r, 2, 100), c = a + b;
      return { q: `${c} − ${a}`, a: b, key: `-${c},${a}` };
    },
    mul(r) {
      const a = int(r, 2, 12), b = int(r, 2, 100);
      const q = r() < 0.5 ? `${a} × ${b}` : `${b} × ${a}`;
      return { q, a: a * b, key: `x${Math.min(a, b)},${Math.max(a, b)}` };
    },
    div(r) {
      const a = int(r, 2, 12), b = int(r, 2, 100);
      return { q: `${a * b} ÷ ${a}`, a: b, key: `/${a * b},${a}` };
    },
  };

  function mentalMath(r, used) {
    const ops = shuffle(r, ["add", "sub", "mul", "div"]).slice(0, 3);
    return ops.map((op) => {
      for (let tries = 0; ; tries++) {
        const p = MAKERS[op](r);
        // After years of daily puzzles a rare repeat is allowed rather than breaking
        if (!used.has(p.key) || tries > 450) { used.add(p.key); return { q: p.q, a: String(p.a) }; }
      }
    });
  }

  // ---------- Patterns ----------
  // Question 1: easy  (counting by a number, multiplying)
  // Question 2: medium (squares/cubes, growing gaps)
  // Question 3: harder (Fibonacci-style, two alternating rules)
  // The ? can be anywhere except the first number. Whole numbers 0–999 only.

  const ok = (t) => t.every((x) => Number.isInteger(x) && x >= 0 && x <= 999) && new Set(t).size > 2;

  const FAMILIES = {
    counting(r) {
      const d = int(r, 2, 12), len = 5;
      if (r() < 0.65) {
        const s = int(r, 1, 60);
        return Array.from({ length: len }, (_, i) => s + d * i);
      }
      const s = int(r, d * (len - 1) + 1, d * (len - 1) + 60);
      return Array.from({ length: len }, (_, i) => s - d * i);
    },
    multiplying(r) {
      const ratio = pick(r, [2, 2, 3, 3, 4, 5]);
      const s = int(r, 1, 12);
      return Array.from({ length: 5 }, (_, i) => s * ratio ** i);
    },
    powers(r) {
      const roll = r();
      if (roll < 0.15) {                       // cubes: 1, 8, 27, 64…
        const k = int(r, 1, 5);
        return Array.from({ length: 5 }, (_, i) => (k + i) ** 3);
      }
      const k = int(r, 1, 16);
      if (roll < 0.55) return Array.from({ length: 5 }, (_, i) => (k + i) ** 2);        // squares
      const c = pick(r, [-1, 1, 2, 3, 5, 10]);                                           // squares ± a number
      return Array.from({ length: 5 }, (_, i) => (k + i) ** 2 + c);
    },
    growingGaps(r) {
      let x = int(r, 1, 30), gap = int(r, 1, 8);
      const inc = int(r, 1, 4), t = [x];
      for (let i = 1; i < 6; i++) { x += gap; gap += inc; t.push(x); }
      return t;
    },
    fibonacci(r) {
      const a = int(r, 1, 9), b = int(r, 1, 12), t = [a, b];
      while (t.length < 6) t.push(t[t.length - 1] + t[t.length - 2]);
      return t;
    },
    alternating(r) {
      const s = int(r, 1, 12);
      const rules = pick(r, [
        () => { const a = int(r, 1, 6); return [(x) => x + a, (x) => x * 2]; },
        () => { const a = int(r, 1, 5); return [(x) => x * 2, (x) => x - a]; },
        () => { const a = int(r, 5, 15), b = int(r, 1, a - 1); return [(x) => x + a, (x) => x - b]; },
        () => { const a = int(r, 1, 4); return [(x) => x + a, (x) => x * 3]; },
      ])();
      const t = [s];
      for (let i = 1; i < 6; i++) t.push(rules[(i - 1) % 2](t[i - 1]));
      return t;
    },
  };

  const TIERS = [["counting", "multiplying"], ["powers", "growingGaps"], ["fibonacci", "alternating"]];

  function patterns(r, used) {
    return TIERS.map((tier) => {
      for (let tries = 0; tries < 500; tries++) {
        const terms = FAMILIES[pick(r, tier)](r);
        if (!ok(terms)) continue;
        const key = terms.join(",");
        if (used.has(key) && tries < 450) continue;   // after years, allow a rare repeat
        used.add(key);
        const hole = int(r, 1, terms.length - 1);
        const shown = terms.map((x, i) => (i === hole ? "?" : x)).join(", ");
        return { q: shown, a: String(terms[hole]) };
      }
      throw new Error("Couldn't build a pattern");
    });
  }

  // ---------- Collatz ----------
  // Starting numbers are 1–2 digits and take 2 to 29 steps to reach 1.
  // The same number never comes back within 70 days.
  // (There are only 73 such numbers, so 70 days is the most that works.)

  function collatzSeq(n) {
    const seq = [n];
    while (n !== 1) { n = n % 2 === 0 ? n / 2 : 3 * n + 1; seq.push(n); }
    return seq;
  }

  const POOL = [];
  for (let n = 2; n <= 99; n++) {
    const steps = collatzSeq(n).length - 1;
    if (steps >= 2 && steps < 30) POOL.push(n);
  }
  const NO_REPEAT_DAYS = 70;

  function collatz(r, history) {
    const recent = new Set(history.slice(-(NO_REPEAT_DAYS - 1)));
    const start = pick(r, POOL.filter((n) => !recent.has(n)));
    history.push(start);
    const seq = collatzSeq(start);
    return { kind: "chain", start, seq, q: `Start at ${start}`, a: "1" };
  }

  // ---------- Challenge (placeholder until the spreadsheet arrives) ----------

  function challenge(n) {
    const list = typeof TALA_CHALLENGES !== "undefined" ? TALA_CHALLENGES : [];
    const p = list[(n - 1) % list.length];
    return p ? { q: p.q, a: String(p.a) } : { q: "Coming soon", a: "0" };
  }

  // ---------- Build days ----------

  function weekdayFor(n) {
    const [y, m, d] = TALA_LAUNCH_DATE.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d) + (n - 1) * 86400000).getUTCDay();
  }

  const days = [];                     // days[n] = puzzles for day n
  const usedMath = new Set();
  const usedPatterns = new Set();
  const collatzHistory = [];

  function day(n) {
    n = Math.max(1, Math.floor(n));
    for (let i = days.length || 1; i <= n; i++) {
      const weekday = weekdayFor(i);
      days[i] = {
        number: i,
        weekday,
        green: mentalMath(rngFor(`tala:${i}:math`), usedMath),
        yellow: patterns(rngFor(`tala:${i}:pattern`), usedPatterns),
        blue: [collatz(rngFor(`tala:${i}:collatz`), collatzHistory)],
        pink: [challenge(i)],
      };
    }
    return days[n];
  }

  window.TalaGen = { day, collatzSeq, POOL };
})();
