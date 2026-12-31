-- ==========================================================
-- tala — patch 04: dated Challenge problems + real Sunday Specials
--
-- • daily_content: one row per calendar date. Mon–Sat rows hold that
--   day's Challenge problem; Sunday rows hold the Sunday Special logic game.
--   (The rows themselves are loaded from private/content-2027.sql, which
--   contains answers and is NOT in GitHub.)
-- • The server checks now understand Sunday Specials (one story, four steps)
--   and tell the game when a Challenge answer is a fraction.
-- Run once: SQL Editor → New query → paste → Run. Safe to re-run.
-- ==========================================================

create table if not exists public.daily_content (
  date date primary key,
  kind text not null check (kind in ('challenge', 'logic')),
  data jsonb not null
);
alter table public.daily_content enable row level security;
revoke all on public.daily_content from anon, authenticated;
grant all on public.daily_content to service_role;

-- How many answers a puzzle needs
create or replace function public.tala_steps(p_data jsonb, p_puzzle text)
returns integer language sql immutable as $$
  select case
    when p_data ? 'special' then 1
    when p_puzzle = 'blue' then jsonb_array_length(p_data -> 'blue' -> 'seq') - 1
    when p_puzzle = 'pink' then 1
    else jsonb_array_length(p_data -> p_puzzle)
  end;
$$;

-- The correct answer for the current step
create or replace function public.tala_expected(p_data jsonb, p_puzzle text, p_step integer)
returns text language sql immutable as $$
  select case
    when p_data ? 'special' then (p_data -> p_puzzle -> 0 ->> 'a')
    when p_puzzle = 'blue' then (p_data -> 'blue' -> 'seq' ->> (p_step + 1))
    when p_puzzle = 'pink' then (p_data -> 'pink' ->> 'a')
    else (p_data -> p_puzzle -> p_step ->> 'a')
  end;
$$;

-- What the player may see for the current step (never the answer)
create or replace function public.tala_question(p_data jsonb, p_puzzle text, p_step integer)
returns jsonb language sql immutable as $$
  select case
    when p_data ? 'special' then jsonb_build_object(
      'kind',  'story',
      'theme', p_data -> 'special' ->> 'theme',
      'setup', p_data -> 'special' ->> 'setup',
      'rules', p_data -> 'special' -> 'rules',
      'q',     p_data -> p_puzzle -> 0 ->> 'q',
      'index', p_step)
    when p_puzzle = 'blue' then jsonb_build_object(
      'kind',  'chain',
      'start', (p_data -> 'blue' ->> 'start')::int,
      'chain', (select jsonb_agg(e order by i) from jsonb_array_elements(p_data -> 'blue' -> 'seq') with ordinality as t(e, i) where i <= p_step + 1),
      'done',  p_step >= jsonb_array_length(p_data -> 'blue' -> 'seq') - 1)
    when p_puzzle = 'pink' then jsonb_build_object(
      'kind', 'single',
      'q', p_data -> 'pink' ->> 'q',
      'fraction', position('/' in coalesce(p_data -> 'pink' ->> 'a', '')) > 0)
    else jsonb_build_object(
      'kind',  'list',
      'q',     p_data -> p_puzzle -> p_step ->> 'q',
      'index', p_step,
      'total', jsonb_array_length(p_data -> p_puzzle))
  end;
$$;

-- Today's info + your progress (now also says whether today is a Sunday Special)
create or replace function public.tala_state()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_day   int := tala_today();
  v_uid   uuid := auth.uid();
  v_data  jsonb;
  v_res   results;
  v_play  plays;
  v_found boolean;
  v_prev_done boolean := true;
  v_status text;
  v_out   jsonb := '{}'::jsonb;
  v_special jsonb;
  k text;
begin
  select data into v_data from puzzles where day = v_day;
  -- Only the theme and emoji: the story itself is revealed when the clock starts
  v_special := case when v_data ? 'special'
                    then jsonb_build_object('theme', v_data -> 'special' ->> 'theme', 'emoji', v_data -> 'special' ->> 'emoji') end;

  if v_uid is null then
    return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'special', v_special, 'blocks', null);
  end if;

  select * into v_res from results where user_id = v_uid and day = v_day;
  if found then
    foreach k in array array['green', 'yellow', 'blue', 'pink'] loop
      v_out := v_out || jsonb_build_object(k, jsonb_build_object(
        'status', case when (to_jsonb(v_res) ->> (k || '_ms')) is null then 'skipped' else 'solved' end,
        'step', 0,
        'ms', (to_jsonb(v_res) ->> (k || '_ms'))::int,
        'elapsed_ms', null,
        'question', null));
    end loop;
    return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'special', v_special, 'blocks', v_out);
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

  return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'special', v_special, 'blocks', v_out);
end $$;

revoke execute on function
  public.tala_steps(jsonb, text), public.tala_expected(jsonb, text, integer), public.tala_question(jsonb, text, integer)
from public, anon, authenticated;
revoke execute on function public.tala_state() from public;
grant execute on function public.tala_state() to anon, authenticated;
