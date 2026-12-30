/* ==========================================================
   tala — online features (sign-in, usernames, leaderboard)
   Talks to Supabase. The game still works if this fails to load.

   These two values are PUBLIC on purpose: the publishable key
   can only do what the database security rules allow.
   ========================================================== */

(function () {
  "use strict";

  const SUPABASE_URL = "https://qdmnzfsdanqrbsqtqkcn.supabase.co";
  const SUPABASE_KEY = "sb_publishable_88bGdK8IKqXvRqBlDTCZQg_wO4ehkEe";

  if (!window.supabase || !window.supabase.createClient) {
    console.warn("tala: Supabase didn't load; playing offline.");
    return;
  }

  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  let user = null;
  let profile = null;
  const listeners = [];
  const emit = () => listeners.forEach((fn) => fn({ user, profile }));

  async function loadProfile() {
    profile = null;
    if (!user) return;
    const { data, error } = await db.from("profiles").select("id, username").eq("id", user.id).maybeSingle();
    if (error) console.warn("tala: couldn't load profile", error);
    profile = data || null;
  }

  db.auth.onAuthStateChange((_event, session) => {
    const next = session?.user || null;
    if (next?.id === user?.id) return;
    user = next;
    // Defer so we don't call Supabase from inside its own callback
    setTimeout(async () => { await loadProfile(); emit(); }, 0);
  });

  // ---------- Usernames ----------

  // A short list to block obviously offensive names. Not perfect, just a first filter.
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
    if (!user) return "Please sign in first.";
    const query = profile
      ? db.from("profiles").update({ username: name }).eq("id", user.id)
      : db.from("profiles").insert({ id: user.id, username: name });
    const { error } = await query;
    if (error) {
      if (error.code === "23505") return "That username is taken. Try another.";
      console.warn("tala: couldn't save username", error);
      return "Something went wrong. Try again.";
    }
    await loadProfile();
    emit();
    return null;
  }

  // ---------- Results ----------

  async function submitResult(day, times) {
    if (!user || !profile) return { ok: false, reason: "signed-out" };
    const row = { user_id: user.id, day, green_ms: times.green, yellow_ms: times.yellow, blue_ms: times.blue, pink_ms: times.pink };
    const { error } = await db.from("results").insert(row);
    if (error && error.code !== "23505") { // 23505 = already saved today, which is fine
      console.warn("tala: couldn't save result", error);
      return { ok: false, reason: "error" };
    }
    return { ok: true };
  }

  async function fetchDay(day) {
    const { data, error } = await db
      .from("results")
      .select("user_id, green_ms, yellow_ms, blue_ms, pink_ms, total_ms, profiles(username)")
      .eq("day", day)
      .limit(2000);
    if (error) { console.warn("tala: couldn't load leaderboard", error); return null; }
    return data.map((r) => ({ ...r, username: r.profiles?.username || "player" }));
  }

  // Your saved result for one day (or null if you haven't played it)
  async function fetchMyResult(day) {
    if (!user) return null;
    const { data, error } = await db
      .from("results")
      .select("green_ms, yellow_ms, blue_ms, pink_ms")
      .eq("user_id", user.id)
      .eq("day", day)
      .maybeSingle();
    if (error) { console.warn("tala: couldn't check today's result", error); return null; }
    return data;
  }

  async function fetchMyDays() {
    if (!user) return [];
    const { data, error } = await db.from("results").select("day").eq("user_id", user.id).order("day", { ascending: false }).limit(1000);
    if (error) return [];
    return data.map((r) => r.day);
  }

  // ---------- Sign in / out ----------

  function signIn() {
    const back = location.origin + location.pathname + location.search;
    return db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: back } });
  }

  async function signOut() {
    await db.auth.signOut();
    user = null;
    profile = null;
    emit();
  }

  window.TalaOnline = {
    onChange(fn) { listeners.push(fn); fn({ user, profile }); },
    get user() { return user; },
    get profile() { return profile; },
    signIn, signOut, setUsername, checkUsername, submitResult, fetchDay, fetchMyResult, fetchMyDays,
  };
})();
