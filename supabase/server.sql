-- ==========================================================
-- tala — server version (answers + timing live on the server)
-- Run AFTER schema.sql, once: SQL Editor → New query → paste → Run
-- Safe to re-run.
-- ==========================================================

-- ---------- Puzzles: one row per day, questions AND answers ----------
-- Filled in automatically every night by the "generate-puzzles" Edge Function.
-- Browsers can never read this table directly.
create table if not exists public.puzzles (
  day        integer primary key,
  data       jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.puzzles enable row level security;
revoke all on public.puzzles from anon, authenticated;

-- ---------- Challenge bank: problems for the pink puzzle ----------
-- difficulty: 1 = Sunday (easiest) … 7 = Saturday (hardest)
-- Add rows in Table Editor (or import a CSV with question, answer, difficulty, topic).
create table if not exists public.challenge_bank (
  id         bigserial primary key,
  question   text not null,
  answer     text not null,
  difficulty integer not null check (difficulty between 1 and 7),
  topic      text,
  used_day   integer,            -- filled in automatically when a problem is used
  created_at timestamptz not null default now()
);
alter table public.challenge_bank enable row level security;
revoke all on public.challenge_bank from anon, authenticated;

-- A few placeholders so the game works until the real problems arrive
insert into public.challenge_bank (question, answer, difficulty, topic)
select * from (values
  ('A rectangle''s length is twice its width, and its perimeter is 30. What is its area?', '50', 2, 'geometry'),
  ('How many positive whole numbers divide 36 evenly?', '9', 4, 'number theory'),
  ('What is the sum of the first 20 positive odd numbers?', '400', 6, 'patterns')
) as v(question, answer, difficulty, topic)
where not exists (select 1 from public.challenge_bank);

-- ---------- Plays: the server's stopwatch ----------
-- One row per player, per day, per puzzle.
create table if not exists public.plays (
  user_id     uuid not null references auth.users (id) on delete cascade,
  day         integer not null,
  puzzle      text not null check (puzzle in ('green', 'yellow', 'blue', 'pink')),
  step        integer not null default 0,     -- which question / Collatz number you're on
  guesses     integer not null default 0,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  skipped     boolean not null default false,
  primary key (user_id, day, puzzle)
);
alter table public.plays enable row level security;
revoke all on public.plays from anon, authenticated;

-- ---------- Results: now written ONLY by the server ----------
drop policy if exists "save own result for today" on public.results;
revoke insert on public.results from authenticated;

-- ---------- Profiles: guests (anonymous) can't create one ----------
drop policy if exists "create own profile" on public.profiles;
create policy "create own profile" on public.profiles
  for insert to authenticated
  with check (auth.uid() = id and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false);

-- ==========================================================
-- Helpers (internal: browsers can't call these)
-- ==========================================================

-- "282", " 1,024 ", "−3", "3/4" → a number (or null if it isn't one)
create or replace function public.tala_num(t text)
returns numeric language plpgsql immutable as $$
declare s text; n numeric; d numeric;
begin
  if t is null then return null; end if;
  s := replace(replace(replace(t, ' ', ''), ',', ''), '−', '-');
  if s = '' then return null; end if;
  if position('/' in s) > 0 then
    if split_part(s, '/', 3) <> '' then return null; end if;
    n := split_part(s, '/', 1)::numeric;
    d := split_part(s, '/', 2)::numeric;
    if d = 0 then return null; end if;
    return n / d;
  end if;
  return s::numeric;
exception when others then
  return null;
end $$;

-- How many answers a puzzle needs (3 for math/pattern, N steps for Collatz, 1 for challenge)
create or replace function public.tala_steps(p_data jsonb, p_puzzle text)
returns integer language sql immutable as $$
  select case p_puzzle
    when 'blue' then jsonb_array_length(p_data -> 'blue' -> 'seq') - 1
    when 'pink' then 1
    else jsonb_array_length(p_data -> p_puzzle)
  end;
$$;

-- The correct answer for the current step
create or replace function public.tala_expected(p_data jsonb, p_puzzle text, p_step integer)
returns text language sql immutable as $$
  select case p_puzzle
    when 'blue' then (p_data -> 'blue' -> 'seq' ->> (p_step + 1))
    when 'pink' then (p_data -> 'pink' ->> 'a')
    else (p_data -> p_puzzle -> p_step ->> 'a')
  end;
$$;

-- What the player is allowed to see for the current step (never the answer)
create or replace function public.tala_question(p_data jsonb, p_puzzle text, p_step integer)
returns jsonb language sql immutable as $$
  select case p_puzzle
    when 'blue' then jsonb_build_object(
      'kind',  'chain',
      'start', (p_data -> 'blue' ->> 'start')::int,
      'chain', (select jsonb_agg(e order by i) from jsonb_array_elements(p_data -> 'blue' -> 'seq') with ordinality as t(e, i) where i <= p_step + 1),
      'done',  p_step >= jsonb_array_length(p_data -> 'blue' -> 'seq') - 1)
    when 'pink' then jsonb_build_object('kind', 'single', 'q', p_data -> 'pink' ->> 'q')
    else jsonb_build_object(
      'kind',  'list',
      'q',     p_data -> p_puzzle -> p_step ->> 'q',
      'index', p_step,
      'total', jsonb_array_length(p_data -> p_puzzle))
  end;
$$;

-- When a signed-in player has finished all four, write their leaderboard row
create or replace function public.tala_finish_day(p_uid uuid, p_day integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = p_uid) then return; end if;           -- guests: no leaderboard
  if (select count(*) from plays where user_id = p_uid and day = p_day and finished_at is not null) < 4 then return; end if;

  insert into results (user_id, day, green_ms, yellow_ms, blue_ms, pink_ms)
  select p_uid, p_day,
    max(ms) filter (where puzzle = 'green'  and not skipped),
    max(ms) filter (where puzzle = 'yellow' and not skipped),
    max(ms) filter (where puzzle = 'blue'   and not skipped),
    max(ms) filter (where puzzle = 'pink'   and not skipped)
  from (
    select puzzle, skipped,
      least(7200000, greatest(1500, round(extract(epoch from finished_at - started_at) * 1000)))::int as ms
    from plays where user_id = p_uid and day = p_day
  ) t
  on conflict do nothing;
end $$;

-- ==========================================================
-- Server checks (the game calls these)
-- ==========================================================

-- Today's day number + your progress (statuses, times, current question)
create or replace function public.tala_state()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_day   int := tala_today();
  v_uid   uuid := auth.uid();
  v_data  jsonb;
  v_play  plays;
  v_found boolean;
  v_prev_done boolean := true;
  v_status text;
  v_out   jsonb := '{}'::jsonb;
  k text;
begin
  select data into v_data from puzzles where day = v_day;
  if v_uid is null then
    return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'blocks', null);
  end if;

  foreach k in array array['green', 'yellow', 'blue', 'pink'] loop
    select * into v_play from plays where user_id = v_uid and day = v_day and puzzle = k;
    v_found := found;
    if v_found then
      v_status := case when v_play.finished_at is null then 'playing' when v_play.skipped then 'skipped' else 'solved' end;
    else
      v_status := case when v_prev_done then 'ready' else 'locked' end;
    end if;

    v_out := v_out || jsonb_build_object(k, jsonb_build_object(
      'status', v_status,
      'step', case when v_found then v_play.step else 0 end,
      'ms', case when v_found and v_play.finished_at is not null
                 then round(extract(epoch from v_play.finished_at - v_play.started_at) * 1000) end,
      'elapsed_ms', case when v_found and v_play.finished_at is null
                 then round(extract(epoch from now() - v_play.started_at) * 1000) end,
      'question', case when v_found and v_play.finished_at is null and v_data is not null
                 then tala_question(v_data, k, v_play.step) end
    ));
    v_prev_done := v_status in ('solved', 'skipped');
  end loop;

  return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'blocks', v_out);
end $$;

-- Open a puzzle: starts its clock (once) and returns the current question
create or replace function public.tala_start(p_puzzle text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_day  int := tala_today();
  v_uid  uuid := auth.uid();
  v_idx  int := array_position(array['green', 'yellow', 'blue', 'pink'], p_puzzle);
  v_data jsonb;
  v_play plays;
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  if v_idx is null then raise exception 'bad_puzzle'; end if;
  select data into v_data from puzzles where day = v_day;
  if v_data is null then raise exception 'not_ready'; end if;

  -- Puzzles go in order: the one before must be finished
  if v_idx > 1 and not exists (
    select 1 from plays where user_id = v_uid and day = v_day
      and puzzle = (array['green', 'yellow', 'blue', 'pink'])[v_idx - 1] and finished_at is not null
  ) then raise exception 'locked'; end if;

  insert into plays (user_id, day, puzzle) values (v_uid, v_day, p_puzzle) on conflict do nothing;
  select * into v_play from plays where user_id = v_uid and day = v_day and puzzle = p_puzzle;
  if v_play.finished_at is not null then raise exception 'already_finished'; end if;

  return jsonb_build_object(
    'day', v_day,
    'step', v_play.step,
    'elapsed_ms', round(extract(epoch from now() - v_play.started_at) * 1000),
    'question', tala_question(v_data, p_puzzle, v_play.step));
end $$;

-- Check an answer for the puzzle you're on
create or replace function public.tala_answer(p_puzzle text, p_guess text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_today int := tala_today();
  v_play  plays;
  v_data  jsonb;
  v_exp   numeric;
  v_guess numeric;
  v_total int;
  v_ms    int;
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  -- (also allows finishing yesterday's puzzle if you started just before 3am)
  select * into v_play from plays
    where user_id = v_uid and puzzle = p_puzzle and day between v_today - 1 and v_today and finished_at is null
    order by day desc limit 1 for update;
  if not found then raise exception 'not_started'; end if;
  if v_play.guesses >= 300 then raise exception 'too_many_guesses'; end if;

  select data into v_data from puzzles where day = v_play.day;
  v_exp   := tala_num(tala_expected(v_data, p_puzzle, v_play.step));
  v_guess := tala_num(p_guess);
  update plays set guesses = guesses + 1 where user_id = v_uid and day = v_play.day and puzzle = p_puzzle;

  if v_guess is null or v_exp is null or abs(v_guess - v_exp) > 0.000000001 then
    return jsonb_build_object('correct', false);
  end if;

  v_total := tala_steps(v_data, p_puzzle);
  if v_play.step + 1 < v_total then
    update plays set step = step + 1 where user_id = v_uid and day = v_play.day and puzzle = p_puzzle;
    return jsonb_build_object('correct', true, 'done', false,
      'question', tala_question(v_data, p_puzzle, v_play.step + 1));
  end if;

  update plays set step = step + 1, finished_at = now()
    where user_id = v_uid and day = v_play.day and puzzle = p_puzzle
    returning round(extract(epoch from finished_at - started_at) * 1000)::int into v_ms;
  perform tala_finish_day(v_uid, v_play.day);

  return jsonb_build_object('correct', true, 'done', true, 'ms', v_ms,
    'question', tala_question(v_data, p_puzzle, v_play.step + 1));
end $$;

-- Skip the puzzle you're on
create or replace function public.tala_skip(p_puzzle text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_today int := tala_today(); v_day int;
begin
  if v_uid is null then raise exception 'not_signed_in'; end if;
  update plays set skipped = true, finished_at = now()
    where (user_id, day, puzzle) = (
      select user_id, day, puzzle from plays
      where user_id = v_uid and puzzle = p_puzzle and day between v_today - 1 and v_today and finished_at is null
      order by day desc limit 1)
    returning day into v_day;
  if v_day is null then raise exception 'not_started'; end if;
  perform tala_finish_day(v_uid, v_day);
  return jsonb_build_object('skipped', true);
end $$;

-- After picking a username, save a game you finished as a guest earlier today
create or replace function public.tala_save_result()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  perform tala_finish_day(auth.uid(), tala_today());
  perform tala_finish_day(auth.uid(), tala_today() - 1);
end $$;

-- Leaderboard: top 10 + your rank (+ where a given time WOULD rank, for guests)
create or replace function public.tala_leaderboard(p_day integer, p_tab text, p_ms integer default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_col text; v_top jsonb; v_me jsonb; v_count int; v_would int;
begin
  if p_tab not in ('total', 'green', 'yellow', 'blue', 'pink') then raise exception 'bad_tab'; end if;
  v_col := case p_tab when 'total' then 'total_ms' else p_tab || '_ms' end;

  execute format($q$
    with ranked as (
      select r.user_id, p.username, r.%1$I as ms, rank() over (order by r.%1$I) as rnk
      from results r join profiles p on p.id = r.user_id
      where r.day = $1 and r.%1$I is not null
    )
    select
      (select coalesce(jsonb_agg(jsonb_build_object('rank', rnk, 'username', username, 'ms', ms, 'me', user_id = $2) order by rnk, username), '[]'::jsonb)
         from (select * from ranked order by rnk, username limit 10) t),
      (select jsonb_build_object('rank', rnk, 'username', username, 'ms', ms) from ranked where user_id = $2),
      (select count(*) from ranked),
      (select count(*) + 1 from ranked where ms < $3)
  $q$, v_col)
  into v_top, v_me, v_count, v_would
  using p_day, auth.uid(), p_ms;

  return jsonb_build_object('top', v_top, 'me', v_me, 'count', v_count,
    'would_rank', case when p_ms is null then null else v_would end);
end $$;

-- Testing helper: guests can wipe today's progress and replay.
-- (Signed-in players can't, so it can't be used to improve a leaderboard time.)
create or replace function public.tala_reset_today()
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false then raise exception 'guests_only'; end if;
  delete from plays where user_id = auth.uid() and day >= tala_today() - 1;
end $$;

-- ==========================================================
-- Who can call what
-- ==========================================================
revoke execute on function
  public.tala_num(text), public.tala_steps(jsonb, text), public.tala_expected(jsonb, text, integer),
  public.tala_question(jsonb, text, integer), public.tala_finish_day(uuid, integer)
from public, anon, authenticated;

revoke execute on function
  public.tala_state(), public.tala_start(text), public.tala_answer(text, text), public.tala_skip(text),
  public.tala_save_result(), public.tala_leaderboard(integer, text, integer), public.tala_reset_today()
from public;

grant execute on function
  public.tala_state(), public.tala_start(text), public.tala_answer(text, text), public.tala_skip(text),
  public.tala_save_result(), public.tala_reset_today()
to authenticated;

grant execute on function public.tala_leaderboard(integer, text, integer), public.tala_state() to anon, authenticated;

-- The nightly puzzle job uses the private service role
grant all on public.puzzles, public.challenge_bank, public.plays to service_role;
grant usage, select on sequence public.challenge_bank_id_seq to service_role;
grant execute on function public.tala_today() to service_role;
