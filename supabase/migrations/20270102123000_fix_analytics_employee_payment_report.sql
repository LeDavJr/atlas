-- Analytics reports are explicitly permission-checked; run them as the function
-- owner so users granted analytics permissions are not blocked by the stricter
-- restaurant_app_state RLS policy. Keep the empty search_path and narrow grants.
alter function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) security definer;
alter function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) set search_path = '';
revoke all on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) to authenticated;

create or replace function public.atlas_analytics_get_payments_by_employee(
  p_restaurant_id uuid,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_limit integer default 100
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
  v_limit integer:=greatest(1,least(coalesce(p_limit,100),500));
begin
  if auth.uid() is null
     or not private.has_analytics_permission(p_restaurant_id,'analytics.access')
     or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start
     or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  with tx as (
    select distinct on (coalesce(t->>'id',md5(t::text)))
      coalesce(nullif(t->>'employeeName',''),'Équipe') employee_name,
      coalesce(nullif(t->>'methodLabel',''),nullif(t->>'method',''),'Autre') payment_method,
      coalesce(private.atlas_try_bigint(t->>'amountCents'),0) amount_cents,
      coalesce(private.atlas_try_bigint(t->>'tipCents'),0) tip_cents,
      private.atlas_try_timestamptz(t->>'createdAt') paid_at
    from public.restaurant_app_state s
    cross join lateral jsonb_each(
      case when jsonb_typeof(s.payload->'employeePadSessionsByEmployee')='object'
        then s.payload->'employeePadSessionsByEmployee' else '{}'::jsonb end
    ) e
    cross join lateral (
      select value session from jsonb_array_elements(
        case when jsonb_typeof(e.value->'activeTables')='array'
          then e.value->'activeTables' else '[]'::jsonb end
      )
      union all
      select value from jsonb_array_elements(
        case when jsonb_typeof(e.value->'completedOrders')='array'
          then e.value->'completedOrders' else '[]'::jsonb end
      )
    ) sessions
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(sessions.session->'paymentData'->'transactions')='array'
        then sessions.session->'paymentData'->'transactions' else '[]'::jsonb end
    ) t
    where s.restaurant_id=p_restaurant_id
      and nullif(t->>'voidedAt','') is null
      and private.atlas_try_timestamptz(t->>'createdAt')>=p_period_start
      and private.atlas_try_timestamptz(t->>'createdAt')<p_period_end
      and coalesce(private.atlas_try_bigint(t->>'amountCents'),0)>=0
      and coalesce(private.atlas_try_bigint(t->>'tipCents'),0)>=0
    order by coalesce(t->>'id',md5(t::text)),private.atlas_try_timestamptz(t->>'createdAt') desc nulls last
  )
  select jsonb_build_object(
    'report_id','payments_employee',
    'rows',coalesce(jsonb_agg(to_jsonb(x) order by x.amount_cents desc),'[]'::jsonb)
  )
  into v_result
  from (
    select employee_name,payment_method,count(*) payment_count,
      sum(amount_cents) amount_cents,
      sum(tip_cents) tip_cents,
      sum(amount_cents) net_sales_cents,
      sum(amount_cents+tip_cents) gross_collected_cents
    from tx
    group by employee_name,payment_method
    order by sum(amount_cents) desc
    limit v_limit
  ) x;

  insert into public.restaurant_analytics_audit(
    restaurant_id,user_id,event_type,report_id,period_start,period_end
  ) values (
    p_restaurant_id,auth.uid(),'report_view','payments_employee',p_period_start,p_period_end
  );
  return coalesce(v_result,'{}'::jsonb);
end;
$function$;

revoke all on function public.atlas_analytics_get_payments_by_employee(uuid,timestamptz,timestamptz,integer) from public,anon;
grant execute on function public.atlas_analytics_get_payments_by_employee(uuid,timestamptz,timestamptz,integer) to authenticated;
