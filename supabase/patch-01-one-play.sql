-- ==========================================================
-- tala — patch 01: one play per account, always
-- If you already have a leaderboard result for today (however it got
-- there), you can't start today's puzzles again on any device.
-- Run once: SQL Editor → New query → paste → Run. Safe to re-run.
-- ==========================================================

-- Today's info + your progress. Now also looks at your saved result.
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
  k text;
begin
  select data into v_data from puzzles where day = v_day;
  if v_uid is null then
    return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'blocks', null);
  end if;

  -- Already on today's leaderboard? Then the day is finished, full stop.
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
    return jsonb_build_object('day', v_day, 'ready', v_data is not null, 'blocks', v_out);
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

-- Opening a puzzle: refused if you already have a result for today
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
  if exists (select 1 from results where user_id = v_uid and day = v_day) then raise exception 'already_finished'; end if;
  select data into v_data from puzzles where day = v_day;
  if v_data is null then raise exception 'not_ready'; end if;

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

revoke execute on function public.tala_state(), public.tala_start(text) from public;
grant execute on function public.tala_start(text) to authenticated;
grant execute on function public.tala_state() to anon, authenticated;
