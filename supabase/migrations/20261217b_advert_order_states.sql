-- Every advert shows where its paid orders are (owner, 17 Dec 2026: "those orders that are MTN verification, delivered
-- and in progress", on every advert). admin_promo_tracking adds, per advert (and per unnamed link), for orders paid in
-- the period and not refunded: orders_delivered, orders_verifying (held for MTN verification:
-- admin_resolution_status awaiting_verification) and orders_in_progress (everything else still open). Text edits only;
-- each needle is checked first so a changed function is never half-edited.
do $$
declare d text := pg_get_functiondef('phase1.admin_promo_tracking(date,date,uuid)'::regprocedure);
  a1 text := 'o.status::text as status, o.payment_status::text as pay,';
  a2 text := '(select count(*) from paid p where p.visit_id = v.id and p.pay = ''refunded'') as refunded,';
  a3 text := 'coalesce(sum(x.orders_paid), 0) as orders_paid,';
begin
  if position('orders_verifying' in d) > 0 then return; end if;
  if position(a1 in d) = 0 or position(a2 in d) = 0 or position(a3 in d) = 0 then raise exception 'admin_promo_tracking changed: a needle is missing'; end if;
  d := replace(d, a1, a1 || ' coalesce(o.admin_resolution_status, '''') as resolution,');
  d := replace(d, a2, a2 || '
      (select count(*) from paid p where p.visit_id = v.id and p.pay = ''succeeded'' and p.status not in (''delivered'', ''refunded'', ''cancelled'') and p.resolution = ''awaiting_verification'') as verifying,
      (select count(*) from paid p where p.visit_id = v.id and p.pay = ''succeeded'' and p.status not in (''delivered'', ''refunded'', ''cancelled'') and p.resolution <> ''awaiting_verification'') as in_progress,');
  d := replace(d, a3, a3 || ' coalesce(sum(x.delivered), 0) as orders_delivered, coalesce(sum(x.verifying), 0) as orders_verifying, coalesce(sum(x.in_progress), 0) as orders_in_progress,');
  execute d;
end $$;
