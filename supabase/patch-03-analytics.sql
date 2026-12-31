-- ==========================================================
-- tala — patch 03: team analytics dashboard  (playtala.com/?analytics)
--
-- Only Google accounts listed in admin_emails can see the numbers.
-- The dashboard only gets totals, averages and public usernames:
-- never emails or other personal info.
-- Run once: SQL Editor → New query → paste → Run. Safe to re-run.
-- ==========================================================

-- Who's allowed in. Add your emails with the line at the very bottom.
create table if not exists public.admin_emails (email text primary key);
alter table public.admin_emails enable row level security;
revoke all on public.admin_emails from anon, authenticated;

create or replace function public.tala_is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
     and exists (select 1 from admin_emails where lower(email) = lower(auth.jwt() ->> 'email'));
$$;

-- All the dashboard numbers for the last p_days days
create or replace function public.tala_admin_stats(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_today int := tala_today();
  v_from  int;
  v_out   jsonb;
begin
  if not tala_is_admin() then raise exception 'not_allowed'; end if;
  v_from := v_today - greatest(1, least(p_days, 365)) + 1;

  with p as (
    select pl.*, coalesce(u.is_anonymous, true) as guest
    from plays pl left join auth.users u on u.id = pl.user_id
    where pl.day between v_from and v_today
  ),
  first_seen as (                                   -- each player's first day (within kept history)
    select user_id, min(day) as first_day from plays group by user_id
  ),
  daily as (
    select d.day,
      extract(dow from date '2026-12-25' + (d.day - 1))::int as dow,       -- 0 = Sunday
      (select count(distinct user_id) from p where p.day = d.day) as players,
      (select count(distinct user_id) from p where p.day = d.day and guest) as guests,
      (select count(distinct user_id) from p where p.day = d.day and not guest) as signed_in,
      (select count(distinct p.user_id) from p join first_seen f using (user_id) where p.day = d.day and f.first_day = d.day) as new_players,
      (select count(distinct p.user_id) from p join first_seen f using (user_id) where p.day = d.day and f.first_day < d.day) as returning_players,
      (select count(*) from (select user_id from p where p.day = d.day group by user_id
         having count(*) filter (where finished_at is not null) = 4) x) as finished_all,
      (select count(*) from results r where r.day = d.day) as leaderboard,
      (select count(*) from profiles pr
         where ((pr.created_at at time zone 'America/New_York') - interval '3 hours')::date - date '2026-12-25' + 1 = d.day) as new_accounts
    from generate_series(v_from, v_today) as d(day)
  ),
  per_puzzle as (
    select puzzle,
      count(*) as started,
      count(*) filter (where finished_at is not null and not skipped) as solved,
      count(*) filter (where skipped) as skipped,
      round(percentile_cont(0.5) within group (order by extract(epoch from finished_at - started_at))
            filter (where finished_at is not null and not skipped))::int as median_s,
      round(min(extract(epoch from finished_at - started_at))
            filter (where finished_at is not null and not skipped))::int as fastest_s
    from p group by puzzle
  ),
  people as (
    select user_id, count(distinct day) as days from p group by user_id
  )
  select jsonb_build_object(
    'today', v_today,
    'from', v_from,
    'daily', (select coalesce(jsonb_agg(to_jsonb(daily) order by day), '[]'::jsonb) from daily),
    'puzzles', (select coalesce(jsonb_object_agg(puzzle, to_jsonb(per_puzzle) - 'puzzle'), '{}'::jsonb) from per_puzzle),
    'players_total', (select count(*) from people),
    'returning', (select count(*) from people where days >= 2),
    'visit_buckets', jsonb_build_object(                 -- how many days each person played
      '1 day',     (select count(*) from people where days = 1),
      '2–3 days',  (select count(*) from people where days between 2 and 3),
      '4–7 days',  (select count(*) from people where days between 4 and 7),
      '8–14 days', (select count(*) from people where days between 8 and 14),
      '15+ days',  (select count(*) from people where days >= 15)),
    'accounts_total', (select count(*) from profiles),
    'puzzles_ready_through', (select max(day) from puzzles),
    'unused_challenges', (select count(*) from challenge_bank where used_day is null)
  ) into v_out;

  return v_out;
end $$;

revoke execute on function public.tala_is_admin(), public.tala_admin_stats(integer) from public;
grant execute on function public.tala_is_admin(), public.tala_admin_stats(integer) to authenticated;

-- ----------------------------------------------------------
-- ADD YOUR TEAM HERE: replace with the Google emails you sign in with,
-- then run just this line (you can run it again any time to add people).
-- ----------------------------------------------------------
-- insert into public.admin_emails (email) values ('you@gmail.com'), ('meghana@gmail.com') on conflict do nothing;
