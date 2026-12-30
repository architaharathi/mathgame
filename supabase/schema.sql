-- ==========================================================
-- tala — database setup
-- Run this once in Supabase: SQL Editor → New query → paste → Run
-- Safe to re-run: it only creates things that don't exist yet.
-- ==========================================================

-- ---------- Which puzzle day is it right now? ----------
-- Day 1 = 2026-12-25. A new day starts at 3am New York time.
create or replace function public.tala_today()
returns integer
language sql
stable
as $$
  select ((now() at time zone 'America/New_York' - interval '3 hours')::date - date '2026-12-25') + 1;
$$;

-- ---------- Profiles: one per signed-in player ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  username   text not null check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);

-- Usernames are unique, ignoring capital letters ("Tala" = "tala")
create unique index if not exists profiles_username_lower on public.profiles (lower(username));

-- ---------- Results: one row per player per day ----------
-- Times are in milliseconds. A puzzle that was skipped is NULL.
-- total_ms is only filled in when all four were solved.
create table if not exists public.results (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  day        integer not null,
  green_ms   integer check (green_ms  between 1500 and 7200000),
  yellow_ms  integer check (yellow_ms between 1500 and 7200000),
  blue_ms    integer check (blue_ms   between 1500 and 7200000),
  pink_ms    integer check (pink_ms   between 1500 and 7200000),
  total_ms   integer generated always as (
               case when green_ms is not null and yellow_ms is not null
                     and blue_ms is not null and pink_ms is not null
                    then green_ms + yellow_ms + blue_ms + pink_ms end
             ) stored,
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);

create index if not exists results_day_total on public.results (day, total_ms);

-- ---------- Security (Row Level Security) ----------
alter table public.profiles enable row level security;
alter table public.results  enable row level security;

-- Anyone (even signed out) can see usernames and results → the leaderboard
drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles
  for select using (true);

drop policy if exists "results are public" on public.results;
create policy "results are public" on public.results
  for select using (true);

-- You can create and rename only your own profile
drop policy if exists "create own profile" on public.profiles;
create policy "create own profile" on public.profiles
  for insert to authenticated with check (auth.uid() = id);

drop policy if exists "rename own profile" on public.profiles;
create policy "rename own profile" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- You can save only your own result, once, for today (or yesterday, for
-- people who finish right around 3am). No editing or deleting afterwards.
drop policy if exists "save own result for today" on public.results;
create policy "save own result for today" on public.results
  for insert to authenticated
  with check (auth.uid() = user_id and day between public.tala_today() - 1 and public.tala_today());

-- ---------- Table access for the website ----------
grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.results to anon, authenticated;
grant insert, update (username) on public.profiles to authenticated;
grant insert (user_id, day, green_ms, yellow_ms, blue_ms, pink_ms) on public.results to authenticated;
grant execute on function public.tala_today() to anon, authenticated;
