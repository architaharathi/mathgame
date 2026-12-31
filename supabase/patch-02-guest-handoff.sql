-- ==========================================================
-- tala — patch 02: bring a guest's game along when they sign in
--
-- 1. Before going to Google, the guest asks for a one-time hand-off code.
-- 2. After signing in, the real account uses the code to claim today's
--    guest game (only if the account hasn't played today).
-- Codes are random, single-use, and last 2 days. A guest gets one as soon
-- as they start playing, so it works whenever they sign in later.
-- Run once: SQL Editor → New query → paste → Run. Safe to re-run.
-- ==========================================================

create table if not exists public.guest_handoffs (
  token      uuid primary key default gen_random_uuid(),
  guest_id   uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.guest_handoffs enable row level security;
revoke all on public.guest_handoffs from anon, authenticated;

-- Step 1 (as the guest): get a hand-off code
create or replace function public.tala_handoff()
returns uuid language plpgsql security definer set search_path = public as $$
declare v_token uuid;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false then
    return null;                                    -- only guests need this
  end if;
  delete from guest_handoffs where created_at < now() - interval '2 days';
  -- Reuse this guest's existing code if it has one
  select token into v_token from guest_handoffs where guest_id = auth.uid() order by created_at desc limit 1;
  if v_token is null then
    insert into guest_handoffs (guest_id) values (auth.uid()) returning token into v_token;
  end if;
  return v_token;
end $$;

-- Step 2 (as the signed-in account): claim the guest's game
create or replace function public.tala_claim(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_guest uuid;
  v_today int := tala_today();
  v_claimed int[] := '{}';
  d int;
begin
  if v_uid is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return jsonb_build_object('claimed', '[]'::jsonb);
  end if;

  delete from guest_handoffs
    where token = p_token and created_at > now() - interval '2 days'
    returning guest_id into v_guest;
  if v_guest is null or v_guest = v_uid then
    return jsonb_build_object('claimed', '[]'::jsonb);
  end if;

  foreach d in array array[v_today, v_today - 1] loop
    -- One play per account: only claim if this account hasn't played that day
    if not exists (select 1 from plays   where user_id = v_uid and day = d)
       and not exists (select 1 from results where user_id = v_uid and day = d)
       and exists (select 1 from plays where user_id = v_guest and day = d) then
      update plays set user_id = v_uid where user_id = v_guest and day = d;
      perform tala_finish_day(v_uid, d);      -- puts it on the leaderboard if they have a username
      v_claimed := v_claimed || d;
    end if;
  end loop;

  return jsonb_build_object('claimed', to_jsonb(v_claimed));
end $$;

revoke execute on function public.tala_handoff(), public.tala_claim(uuid) from public;
grant execute on function public.tala_handoff(), public.tala_claim(uuid) to authenticated;
