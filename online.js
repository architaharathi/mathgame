/* ==========================================================
   tala — connection to the server (Supabase)

   • Everyone gets an account automatically: guests get an invisible
     "anonymous" one, so the server can keep their clock and check answers.
   • "Sign in with Google" upgrades that same account (progress carries over).
   • All puzzle questions, answer checks and times go through the server.

   These two values are PUBLIC on purpose: the publishable key can only
   do what the database security rules allow.
   ========================================================== */

(function () {
  "use strict";

  const SUPABASE_URL = "https://qdmnzfsdanqrbsqtqkcn.supabase.co";
  const SUPABASE_KEY = "sb_publishable_88bGdK8IKqXvRqBlDTCZQg_wO4ehkEe";

  if (!window.supabase || !window.supabase.createClient) {
    console.warn("tala: Supabase didn't load.");
    return;
  }

  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  let user = null;
  let profile = null;
  const listeners = [];
  const emit = () => listeners.forEach((fn) => fn({ user, profile, isGuest: !user || !!user.is_anonymous }));

  async function loadProfile() {
    profile = null;
    if (!user || user.is_anonymous) return;
    const { data, error } = await db.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (error) console.warn("tala: couldn't load profile", error);
    profile = data || null;
  }

  // ---------- Bringing a guest's game along when they sign in ----------
  // Before going to Google, a guest saves a one-time hand-off code. Once signed
  // in, the account uses it to claim today's guest game (if it hasn't played today).

  const HANDOFF_KEY = "tala:handoff";
  const readHandoff = () => { try { return localStorage.getItem(HANDOFF_KEY); } catch { return null; } };
  const writeHandoff = (v) => { try { v ? localStorage.setItem(HANDOFF_KEY, v) : localStorage.removeItem(HANDOFF_KEY); } catch { /* storage unavailable */ } };

  // Guests get a hand-off code as soon as they start playing (kept for 2 days)
  async function ensureHandoff() {
    if (!user?.is_anonymous || readHandoff()) return;
    const { data: token } = await db.rpc("tala_handoff");
    if (token) writeHandoff(token);
  }

  async function claimGuestGame() {
    const token = readHandoff();
    if (!token || !user || user.is_anonymous) return;
    writeHandoff(null);
    const { error } = await db.rpc("tala_claim", { p_token: token });
    if (error) console.warn("tala: couldn't bring the guest game along", error);
  }

  // ---------- Start up: make sure we always have an account ----------

  const ready = (async () => {
    const { data } = await db.auth.getSession();
    if (!data.session) {
      const { error } = await db.auth.signInAnonymously();
      if (error) { console.warn("tala: couldn't start a guest session", error); throw error; }
    }
    const { data: u } = await db.auth.getUser();
    user = u.user || null;
    await claimGuestGame();
    await loadProfile();
    emit();
  })();

  db.auth.onAuthStateChange((_event, session) => {
    const next = session?.user || null;
    const changed = next?.id !== user?.id || !!next?.is_anonymous !== !!user?.is_anonymous;
    if (!changed) return;
    user = next;
    // Defer so we don't call Supabase from inside its own callback
    setTimeout(async () => { await claimGuestGame(); await loadProfile(); emit(); }, 0);
  });

  // ---------- Server checks ----------

  async function call(fn, args) {
    const { data, error } = await db.rpc(fn, args || {});
    if (error) {
      const e = new Error(error.message || "server_error");
      e.code = (error.message || "").match(/not_ready|locked|already_finished|not_started|too_many_guesses|guests_only|not_signed_in|not_allowed/)?.[0] || "network";
      throw e;
    }
    return data;
  }

  // ---------- Usernames ----------

  const BLOCKED = ["fuck", "shit", "bitch", "cunt", "nigg", "fag", "dick", "cock", "pussy", "slut", "whore", "rape", "nazi", "hitler", "retard"];

  function checkUsername(name) {
    if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return "Use 3–20 letters, numbers or underscores.";
    const lower = name.toLowerCase();
    if (BLOCKED.some((w) => lower.includes(w))) return "Please pick a different username.";
    return null;
  }

  async function setUsername(name) {
    name = name.trim();
    const problem = checkUsername(name);
    if (problem) return problem;
    if (!user || user.is_anonymous) return "Please sign in first.";
    const save = () => profile
      ? db.from("profiles").update({ username: name }).eq("id", user.id)
      : db.from("profiles").insert({ id: user.id, username: name });
    let { error } = await save();
    // Right after a guest signs in with Google, the login ticket can still say "guest".
    // Refresh it once and try again.
    if (error && error.code === "42501") {
      await db.auth.refreshSession();
      ({ error } = await save());
    }
    if (error) {
      if (error.code === "23505") return "That username is taken. Try another.";
      console.warn("tala: couldn't save username", error);
      return "Something went wrong. Try again.";
    }
    await loadProfile();
    try { await call("tala_save_result"); } catch { /* nothing to save */ }
    emit();
    return null;
  }

  // "Show my results on the public leaderboard"
  async function setShowOnLeaderboard(show) {
    if (!profile) return "Please sign in first.";
    const { error } = await db.from("profiles").update({ show_on_leaderboard: !!show }).eq("id", user.id);
    if (error) { console.warn("tala: couldn't save leaderboard setting", error); return "Couldn't save that. Try again."; }
    profile.show_on_leaderboard = !!show;
    return null;
  }

  async function fetchMyDays() {
    if (!profile) return [];
    const { data, error } = await db.from("results").select("day").eq("user_id", user.id).order("day", { ascending: false }).limit(1000);
    return error ? [] : data.map((r) => r.day);
  }

  // ---------- Sign in / out ----------

  async function signIn() {
    const back = location.origin + location.pathname + location.search;   // come back to the same page (e.g. ?analytics)
    if (user?.is_anonymous) await ensureHandoff();
    const { error } = await db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: back } });
    if (error) throw error;
  }

  async function signOut() {
    await db.auth.signOut();
    user = null;
    profile = null;
    await db.auth.signInAnonymously();          // back to being a guest
    const { data: u } = await db.auth.getUser();
    user = u.user || null;
    emit();
  }

  window.TalaOnline = {
    ready,
    onChange(fn) { listeners.push(fn); },
    get user() { return user; },
    get profile() { return profile; },
    get isGuest() { return !user || !!user.is_anonymous; },
    signIn, signOut, setUsername, checkUsername, fetchMyDays, setShowOnLeaderboard,
    state: () => call("tala_state"),
    start: async (puzzle) => {
      const res = await call("tala_start", { p_puzzle: puzzle });
      ensureHandoff().catch(() => {});      // guests: make sure this game can follow them to an account
      return res;
    },
    answer: (puzzle, guess) => call("tala_answer", { p_puzzle: puzzle, p_guess: guess }),
    skip: (puzzle) => call("tala_skip", { p_puzzle: puzzle }),
    saveResult: () => call("tala_save_result"),
    adminStats: (days) => call("tala_admin_stats", { p_days: days }),
    leaderboard: (day, tab, ms) => call("tala_leaderboard", { p_day: day, p_tab: tab, p_ms: ms ?? null }),
    resetToday: () => call("tala_reset_today"),
  };
})();
