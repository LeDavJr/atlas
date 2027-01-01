-- Exercise the persistent PIN limiter as the service role.
select set_config('request.jwt.claim.role','service_role',false);
set role service_role;
do $$
declare
  v jsonb;
  i integer;
  k text := repeat('a',64);
begin
  for i in 1..8 loop
    v := public.atlas_consume_pin_attempt(k,8,900);
    if coalesce((v->>'allowed')::boolean,false) is not true then
      raise exception 'attempt % should be allowed', i;
    end if;
  end loop;
  v := public.atlas_consume_pin_attempt(k,8,900);
  if coalesce((v->>'allowed')::boolean,true) is not false then
    raise exception 'ninth attempt should be blocked';
  end if;

  perform public.atlas_clear_pin_attempts(k);
  v := public.atlas_consume_pin_attempt(k,8,900);
  if coalesce((v->>'allowed')::boolean,false) is not true
     or (v->>'attempts')::integer <> 1 then
    raise exception 'successful authentication reset should clear the bucket';
  end if;
end;
$$;
reset role;

-- Simulate an expired window as the database owner, then verify it restarts.
update private.atlas_pin_rate_limits
  set window_started_at=clock_timestamp()-interval '16 minutes'
  where key_hash=repeat('a',64);
insert into private.atlas_pin_rate_limits(key_hash,window_started_at,attempts,updated_at)
values (repeat('b',64),clock_timestamp()-interval '25 hours',1,clock_timestamp()-interval '25 hours')
on conflict (key_hash) do update set updated_at=excluded.updated_at;
set role service_role;
do $$
declare
  v jsonb;
begin
  v := public.atlas_consume_pin_attempt(repeat('a',64),8,900);
  if coalesce((v->>'allowed')::boolean,false) is not true
     or (v->>'attempts')::integer <> 1 then
    raise exception 'expired windows should restart at one attempt';
  end if;
end;
$$;
reset role;

do $cleanup$
begin
  if exists (select 1 from private.atlas_pin_rate_limits where key_hash=repeat('b',64)) then
    raise exception 'stale buckets should be pruned in bounded cleanup batches';
  end if;
end;
$cleanup$;

select set_config('request.jwt.claim.role','authenticated',false);
set role authenticated;
do $$
begin
  perform public.atlas_consume_pin_attempt(repeat('b',64),8,900);
  raise exception 'authenticated role must not execute the service-only limiter';
exception when insufficient_privilege then
  null;
end;
$$;
reset role;
select 'PASS: persistent PIN rate limits are atomic, resettable and service-role only' as result;
