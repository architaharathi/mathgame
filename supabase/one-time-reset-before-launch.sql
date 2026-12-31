-- ==========================================================
-- tala — ONE-TIME reset before launch
--
-- ⚠️  Deletes ALL test games, leaderboard results and puzzles so tala
--     starts fresh on Jan 1, 2027 (#1). Run this ONCE, before launch.
--     NEVER run it after real players have started playing.
--
-- Keeps: usernames/accounts, the dated content, the backup challenges,
--        your team emails.
-- ==========================================================

delete from public.plays;
delete from public.results;
delete from public.guest_handoffs;
delete from public.puzzles;
update public.challenge_bank set used_day = null;

-- Turn off the guest "reset today" helper (it was only for testing)
revoke execute on function public.tala_reset_today() from authenticated;
