-- Cash-register amountCents is the settled bill amount; card tips are recorded separately.
create or replace function public.atlas_analytics_get_cash_report(
  p_restaurant_id uuid,p_period_start timestamptz,p_period_end timestamptz
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_analytics_permission(p_restaurant_id,'analytics.cash') then
    raise exception 'Accès aux encaissements refusé.' using errcode='42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end<=p_period_start
     or p_period_end-p_period_start>interval '731 days' then
    raise exception 'Période invalide.' using errcode='22023';
  end if;
  select jsonb_build_object(
    'payment_count',count(*),
    'gross_collected_cents',coalesce(sum(amount_cents+tip_cents),0),
    'net_sales_cents',coalesce(sum(amount_cents),0),
    'tips_cents',coalesce(sum(tip_cents),0),
    'by_method',coalesce((select jsonb_agg(to_jsonb(x) order by x.amount_cents desc) from (
      select payment_method,count(*) as payment_count,sum(amount_cents) as amount_cents,
        sum(tip_cents) as tips_cents,sum(amount_cents) as net_sales_cents,
        sum(amount_cents+tip_cents) as gross_collected_cents
      from public.restaurant_analytics_payments
      where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end
      group by payment_method
    ) x),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(to_jsonb(y) order by y.paid_at desc) from (
      select transaction_id,paid_at,table_name,payment_method,amount_cents,tip_cents,
        amount_cents as net_sales_cents,amount_cents+tip_cents as gross_collected_cents
      from public.restaurant_analytics_payments
      where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end
      order by paid_at desc limit 500
    ) y),'[]'::jsonb),
    'amount_semantics','cash_register_transactions_amount_excludes_explicit_card_tip'
  ) into v_result
  from public.restaurant_analytics_payments
  where restaurant_id=p_restaurant_id and paid_at>=p_period_start and paid_at<p_period_end;
  return coalesce(v_result,'{}'::jsonb);
end;
$$;
revoke all on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.atlas_analytics_get_cash_report(uuid,timestamptz,timestamptz) to authenticated;
