-- ==========================================================
-- tala — patch 06: "Show my results on the public leaderboard"
--
-- Each profile gets a show_on_leaderboard setting (on by default).
-- When it's off, the player is left out of the leaderboard, and other
-- players can't read their results or username at all. They still see
-- where they WOULD rank.
-- Run once: SQL Editor → New query → paste → Run. Safe to re-run.
-- ==========================================================

alter table public.profiles add column if not exists show_on_leaderboard boolean not null default true;

-- Players can change their own setting
grant update (username, show_on_leaderboard) on public.profiles to authenticated;

-- Only public profiles (or your own) can be read directly
drop policy if exists "profiles are public" on public.profiles;
create policy "profiles are public" on public.profiles
  for select using (show_on_leaderboard or id = auth.uid());

-- Only results of public profiles (or your own) can be read directly
drop policy if exists "results are public" on public.results;
create policy "results are public" on public.results
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = results.user_id and p.show_on_leaderboard)
  );

-- Leaderboard: top 10 + your rank, counting only players who chose to show up.
-- If you're hidden, you get would_rank instead (where your time would land).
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
      where r.day = $1 and r.%1$I is not null and p.show_on_leaderboard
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

revoke execute on function public.tala_leaderboard(integer, text, integer) from public;
grant execute on function public.tala_leaderboard(integer, text, integer) to anon, authenticated;
