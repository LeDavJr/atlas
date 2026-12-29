-- Capture Pad payment cancellations and explicitly entered discounts/offers.
create or replace function public.atlas_analytics_capture_payment_events()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_employee jsonb;
  v_session jsonb;
  v_tx jsonb;
  v_note jsonb;
  v_event_time timestamptz;
  v_scope text;
begin
  if jsonb_typeof(new.payload->'employeePadSessionsByEmployee') <> 'object' then return new; end if;
  for v_employee in select value from jsonb_each(new.payload->'employeePadSessionsByEmployee')
  loop
    for v_session in
      select value from jsonb_array_elements(case when jsonb_typeof(v_employee->'activeTables')='array' then v_employee->'activeTables' else '[]'::jsonb end)
      union all
      select value from jsonb_array_elements(case when jsonb_typeof(v_employee->'completedOrders')='array' then v_employee->'completedOrders' else '[]'::jsonb end)
    loop
      if jsonb_typeof(v_session->'paymentData'->'transactions')='array' then
        for v_tx in select value from jsonb_array_elements(v_session->'paymentData'->'transactions')
        loop
          if nullif(v_tx->>'voidedAt','') is not null then
            insert into public.restaurant_analytics_events(
              restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
            ) values (
              new.restaurant_id,'payment_cancelled','payment-cancel:'||coalesce(v_tx->>'id',md5(v_tx::text)),
              (v_tx->>'voidedAt')::timestamptz,coalesce(nullif(v_tx->>'voidedBy',''),nullif(v_tx->>'employeeName',''),'Équipe'),
              coalesce(nullif(v_tx->>'amountCents','')::bigint,0),'Paiement annulé',
              jsonb_build_object('method',v_tx->>'method','method_label',v_tx->>'methodLabel','table_name',v_session->>'tableName')
            ) on conflict (restaurant_id,source_event_id) do nothing;
          end if;
        end loop;
      end if;
      if jsonb_typeof(v_session->'paymentData'->'notes')='array' then
        for v_note in select value from jsonb_array_elements(v_session->'paymentData'->'notes')
        loop
          v_event_time := coalesce(nullif(v_note->>'createdAt','')::timestamptz,now());
          v_scope := case
            when lower(coalesce(v_note->>'scope','')) in ('external','interne','internal') then
              case when lower(v_note->>'scope')='external' then 'external' else 'internal' end
            when lower(coalesce(v_note->>'type','')) in ('remise_externe','offert_externe') then 'external'
            else 'internal' end;
          if lower(coalesce(v_note->>'type','')) in ('remise','remise_externe') then
            insert into public.restaurant_analytics_events(
              restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
            ) values (
              new.restaurant_id,'discount','discount-note:'||coalesce(v_session->>'id','session')||':'||md5(v_note::text),
              v_event_time,coalesce(nullif(v_note->>'by',''),'Équipe'),
              coalesce(nullif(v_note->>'amountCents','')::bigint,0),'Remise',
              jsonb_build_object('scope',v_scope,'table_name',v_session->>'tableName')
            ) on conflict (restaurant_id,source_event_id) do nothing;
          elsif lower(coalesce(v_note->>'type','')) in ('offert','offert_externe') then
            insert into public.restaurant_analytics_events(
              restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
            ) values (
              new.restaurant_id,'offer','offer-note:'||coalesce(v_session->>'id','session')||':'||md5(v_note::text),
              v_event_time,coalesce(nullif(v_note->>'by',''),'Équipe'),
              coalesce(nullif(v_note->>'amountCents','')::bigint,0),'Montant offert',
              jsonb_build_object('scope',v_scope,'table_name',v_session->>'tableName')
            ) on conflict (restaurant_id,source_event_id) do nothing;
            insert into public.restaurant_analytics_events(
              restaurant_id,event_type,source_event_id,happened_at,employee_name,amount_cents,reason,metadata
            ) values (
              new.restaurant_id,'discount','offer-as-discount:'||coalesce(v_session->>'id','session')||':'||md5(v_note::text),
              v_event_time,coalesce(nullif(v_note->>'by',''),'Équipe'),
              coalesce(nullif(v_note->>'amountCents','')::bigint,0),'Offre incluse dans la synthèse des remises',
              jsonb_build_object('scope',v_scope,'table_name',v_session->>'tableName','is_offer',true)
            ) on conflict (restaurant_id,source_event_id) do nothing;
          end if;
        end loop;
      end if;
    end loop;
  end loop;
  return new;
end;
$$;
drop trigger if exists restaurant_app_state_analytics_payment_events on public.restaurant_app_state;
create trigger restaurant_app_state_analytics_payment_events
after insert or update of payload on public.restaurant_app_state
for each row execute function public.atlas_analytics_capture_payment_events();

create or replace function public.atlas_analytics_get_payments_by_employee(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz,p_limit integer default 100
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb; v_limit integer:=greatest(1,least(coalesce(p_limit,100),500));
begin
  if auth.uid() is null or not private.has_analytics_permission(p_restaurant_id,'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  with tx as (
    select distinct on (coalesce(t->>'id',md5(t::text)))
      coalesce(nullif(t->>'employeeName',''),'Équipe') employee_name,
      coalesce(nullif(t->>'methodLabel',''),nullif(t->>'method',''),'Autre') payment_method,
      coalesce(nullif(t->>'amountCents','')::bigint,0) amount_cents,
      coalesce(nullif(t->>'tipCents','')::bigint,0) tip_cents,
      coalesce(nullif(t->>'createdAt','')::timestamptz,now()) paid_at
    from public.restaurant_app_state s
    cross join lateral jsonb_each(case when jsonb_typeof(s.payload->'employeePadSessionsByEmployee')='object' then s.payload->'employeePadSessionsByEmployee' else '{}'::jsonb end) e
    cross join lateral (
      select value session from jsonb_array_elements(case when jsonb_typeof(e.value->'activeTables')='array' then e.value->'activeTables' else '[]'::jsonb end)
      union all select value from jsonb_array_elements(case when jsonb_typeof(e.value->'completedOrders')='array' then e.value->'completedOrders' else '[]'::jsonb end)
    ) sessions
    cross join lateral jsonb_array_elements(case when jsonb_typeof(sessions.session->'paymentData'->'transactions')='array' then sessions.session->'paymentData'->'transactions' else '[]'::jsonb end) t
    where s.restaurant_id=p_restaurant_id
      and nullif(t->>'voidedAt','') is null
      and coalesce(nullif(t->>'createdAt','')::timestamptz,now())>=p_period_start
      and coalesce(nullif(t->>'createdAt','')::timestamptz,now())<p_period_end
    order by coalesce(t->>'id',md5(t::text)),coalesce(nullif(t->>'createdAt','')::timestamptz,now()) desc
  )
  select jsonb_build_object('report_id','payments_employee','rows',coalesce(jsonb_agg(to_jsonb(x) order by x.amount_cents desc),'[]'::jsonb))
  into v_result
  from (select employee_name,payment_method,count(*) payment_count,sum(amount_cents) amount_cents,
      sum(tip_cents) tip_cents,sum(amount_cents-tip_cents) net_sales_cents
    from tx group by employee_name,payment_method order by sum(amount_cents) desc limit v_limit) x;
  insert into public.restaurant_analytics_audit(restaurant_id,user_id,event_type,report_id,period_start,period_end)
  values(p_restaurant_id,auth.uid(),'report_view','payments_employee',p_period_start,p_period_end);
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_payments_by_employee(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.atlas_analytics_get_payments_by_employee(uuid,timestamptz,timestamptz,integer) to authenticated;
