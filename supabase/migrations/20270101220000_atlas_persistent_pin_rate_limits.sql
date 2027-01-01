-- Persist PIN attempt windows so cold starts and parallel Edge Function instances
-- cannot reset a kiosk, employee or manager lockout.
create table if not exists private.atlas_pin_rate_limits (
  key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz not null,
  attempts integer not null check (attempts >= 0),
  updated_at timestamptz not null default now()
);

revoke all on table private.atlas_pin_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table private.atlas_pin_rate_limits to service_role;

create or replace function public.atlas_consume_pin_attempt(
  p_key_hash text,
  p_limit integer default 8,
  p_window_seconds integer default 900
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_started timestamptz;
  v_attempts integer;
begin
  if (select auth.role()) <> 'service_role'
     or p_key_hash !~ '^[a-f0-9]{64}$'
     or p_limit < 1 or p_limit > 100
     or p_window_seconds < 30 or p_window_seconds > 86400 then
    raise exception 'Invalid PIN rate limit request' using errcode='42501';
  end if;

  -- Opportunistically prune a bounded batch of old buckets. Invalid attempts
  -- can otherwise create an unbounded number of per-IP rows over time.
  delete from private.atlas_pin_rate_limits
  where key_hash in (
    select key_hash
    from private.atlas_pin_rate_limits
    where updated_at < v_now - interval '24 hours'
    order by updated_at asc
    limit 100
  );

  insert into private.atlas_pin_rate_limits(key_hash,window_started_at,attempts,updated_at)
  values (p_key_hash,v_now,1,v_now)
  on conflict (key_hash) do update set
    window_started_at = case
      when private.atlas_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds)
        then v_now
      else private.atlas_pin_rate_limits.window_started_at
    end,
    attempts = case
      when private.atlas_pin_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds)
        then 1
      else private.atlas_pin_rate_limits.attempts + 1
    end,
    updated_at = v_now
  returning window_started_at, attempts into v_started, v_attempts;

  return jsonb_build_object(
    'allowed', v_attempts <= p_limit,
    'attempts', v_attempts,
    'retryAfterSeconds', greatest(0,ceil(extract(epoch from (v_started + make_interval(secs => p_window_seconds) - v_now)))::integer)
  );
end;
$$;

create or replace function public.atlas_clear_pin_attempts(p_key_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) <> 'service_role'
     or p_key_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid PIN rate limit request' using errcode='42501';
  end if;
  delete from private.atlas_pin_rate_limits where key_hash=p_key_hash;
  return true;
end;
$$;

revoke all on function public.atlas_consume_pin_attempt(text,integer,integer) from public,anon,authenticated;
revoke all on function public.atlas_clear_pin_attempts(text) from public,anon,authenticated;
grant execute on function public.atlas_consume_pin_attempt(text,integer,integer) to service_role;
grant execute on function public.atlas_clear_pin_attempts(text) to service_role;

-- Expired buckets are harmless, but this index supports periodic cleanup.
create index if not exists atlas_pin_rate_limits_updated_idx
  on private.atlas_pin_rate_limits(updated_at);
