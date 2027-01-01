-- Make analytics payment-event capture resilient to malformed legacy/client JSON values.
-- Invalid timestamps or integer fields are ignored/defaulted instead of aborting
-- the parent restaurant_app_state write.

create or replace function private.atlas_try_bigint(p_value text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or btrim(p_value) = '' then
    return null;
  end if;
  return p_value::bigint;
exception when others then
  return null;
end;
$$;

create or replace function private.atlas_try_timestamptz(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_value is null or btrim(p_value) = '' then
    return null;
  end if;
  return p_value::timestamptz;
exception when others then
  return null;
end;
$$;

revoke all on function private.atlas_try_bigint(text) from public, anon, authenticated, service_role;
revoke all on function private.atlas_try_timestamptz(text) from public, anon, authenticated, service_role;

create or replace function public.atlas_analytics_capture_payment_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_employee jsonb;
  v_session jsonb;
  v_tx jsonb;
  v_note jsonb;
  v_event_time timestamptz;
  v_voided_at timestamptz;
  v_scope text;
begin
  if jsonb_typeof(new.payload->'employeePadSessionsByEmployee') <> 'object' then
    return new;
  end if;

  for v_employee in
    select value from jsonb_each(new.payload->'employeePadSessionsByEmployee')
  loop
    for v_session in
      select value
      from jsonb_array_elements(
        case when jsonb_typeof(v_employee->'activeTables') = 'array'
          then v_employee->'activeTables' else '[]'::jsonb end
      )
      union all
      select value
      from jsonb_array_elements(
        case when jsonb_typeof(v_employee->'completedOrders') = 'array'
          then v_employee->'completedOrders' else '[]'::jsonb end
      )
    loop
      if jsonb_typeof(v_session->'paymentData'->'transactions') = 'array' then
        for v_tx in
          select value from jsonb_array_elements(v_session->'paymentData'->'transactions')
        loop
          v_voided_at := private.atlas_try_timestamptz(v_tx->>'voidedAt');
          if v_voided_at is not null then
            insert into public.restaurant_analytics_events(
              restaurant_id, event_type, source_event_id, happened_at,
              employee_name, amount_cents, reason, metadata
            ) values (
              new.restaurant_id,
              'payment_cancelled',
              'payment-cancel:' || coalesce(v_tx->>'id', md5(v_tx::text)),
              v_voided_at,
              coalesce(nullif(v_tx->>'voidedBy', ''), nullif(v_tx->>'employeeName', ''), 'Équipe'),
              coalesce(private.atlas_try_bigint(v_tx->>'amountCents'), 0),
              'Paiement annulé',
              jsonb_build_object(
                'method', v_tx->>'method',
                'method_label', v_tx->>'methodLabel',
                'table_name', v_session->>'tableName'
              )
            )
            on conflict (restaurant_id, source_event_id) do nothing;
          end if;
        end loop;
      end if;

      if jsonb_typeof(v_session->'paymentData'->'notes') = 'array' then
        for v_note in
          select value from jsonb_array_elements(v_session->'paymentData'->'notes')
        loop
          v_event_time := coalesce(
            private.atlas_try_timestamptz(v_note->>'createdAt'),
            now()
          );
          v_scope := case
            when lower(coalesce(v_note->>'scope', '')) in ('external', 'interne', 'internal')
              then case when lower(v_note->>'scope') = 'external' then 'external' else 'internal' end
            when lower(coalesce(v_note->>'type', '')) in ('remise_externe', 'offert_externe')
              then 'external'
            else 'internal'
          end;

          if lower(coalesce(v_note->>'type', '')) in ('remise', 'remise_externe') then
            insert into public.restaurant_analytics_events(
              restaurant_id, event_type, source_event_id, happened_at,
              employee_name, amount_cents, reason, metadata
            ) values (
              new.restaurant_id,
              'discount',
              'discount-note:' || coalesce(v_session->>'id', 'session') || ':' || md5(v_note::text),
              v_event_time,
              coalesce(nullif(v_note->>'by', ''), 'Équipe'),
              coalesce(private.atlas_try_bigint(v_note->>'amountCents'), 0),
              'Remise',
              jsonb_build_object('scope', v_scope, 'table_name', v_session->>'tableName')
            )
            on conflict (restaurant_id, source_event_id) do nothing;
          elsif lower(coalesce(v_note->>'type', '')) in ('offert', 'offert_externe') then
            insert into public.restaurant_analytics_events(
              restaurant_id, event_type, source_event_id, happened_at,
              employee_name, amount_cents, reason, metadata
            ) values (
              new.restaurant_id,
              'offer',
              'offer-note:' || coalesce(v_session->>'id', 'session') || ':' || md5(v_note::text),
              v_event_time,
              coalesce(nullif(v_note->>'by', ''), 'Équipe'),
              coalesce(private.atlas_try_bigint(v_note->>'amountCents'), 0),
              'Montant offert',
              jsonb_build_object('scope', v_scope, 'table_name', v_session->>'tableName')
            )
            on conflict (restaurant_id, source_event_id) do nothing;
          end if;
        end loop;
      end if;
    end loop;
  end loop;

  return new;
end;
$$;

-- The trigger remains the only caller of this SECURITY DEFINER function.
revoke all on function public.atlas_analytics_capture_payment_events()
  from public, anon, authenticated, service_role;
