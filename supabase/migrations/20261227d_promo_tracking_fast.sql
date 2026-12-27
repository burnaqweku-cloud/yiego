-- Admin → Promotions → Adverts "All time" failed (27 Dec 2026, owner's screenshot: "Couldn't load the adverts"): admin_promo_tracking took
-- 12 s for all time (2,177 visits × 21,263 events: every per-visit fact was a lookup scanning the whole event list) and
-- the API's 8-second limit cut it off. Same report, same numbers: the per-visit facts are worked out once per visit
-- (evagg, ordagg, paidagg, spagg, depagg) and joined.
CREATE OR REPLACE FUNCTION phase1.admin_promo_tracking(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_advert uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare starts timestamptz; ends timestamptz; report jsonb;
begin
  if coalesce(phase1.admin_role(auth.uid()), '') not in ('admin', 'master') then raise exception 'admin_required'; end if;
  if p_from is not null and p_to is not null and p_from > p_to then raise exception 'invalid_date_range'; end if;
  starts := coalesce(p_from::timestamp at time zone 'Africa/Accra', '-infinity'::timestamptz);
  ends := coalesce((p_to + 1)::timestamp at time zone 'Africa/Accra', 'infinity'::timestamptz);

  with vis as (
    select v.*, phase1.promotion_advert_of(v.source, v.campaign) as advert_id from phase1.promotion_visits v
  ), pick as (
    select * from vis where p_advert is null or advert_id = p_advert
  ), ord as (
    select l.visit_id, l.via, o.id, o.order_reference, o.amount, coalesce(o.cost_amount, 0) as cost, o.status::text as status, o.payment_status::text as pay, coalesce(o.admin_resolution_status, '') as resolution,
      o.created_at, o.paid_at, p.name as bundle, r.id is not null as promo_price, greatest(0, coalesce(r.normal_price - r.price, 0)) as discount
    from phase1.promotion_order_links() l join pick k on k.id = l.visit_id join phase1.orders o on o.id = l.order_id
      left join phase1.data_products p on p.id = o.product_id
      left join phase1.promotion_redemptions r on r.order_id = o.id
  ), paid as (
    select * from ord where pay in ('succeeded', 'refunded') and paid_at >= starts and paid_at < ends
  ), spaid as (
    select l.visit_id, s.id, s.amount, s.cost_amount, s.status, s.paid_at
    from phase1.promotion_service_links() l join pick k on k.id = l.visit_id join phase1.service_orders s on s.id = l.service_order_id
    where s.paid_at is not null and s.paid_at >= starts and s.paid_at < ends
  ), dep as (
    select l.visit_id, pi.id, pi.amount, pi.status::text as status, pi.created_at, coalesce(pi.verified_at, pi.updated_at) as done_at
    from phase1.promotion_deposit_links() l join pick k on k.id = l.visit_id join phase1.payment_intents pi on pi.id = l.intent_id
  ), ev as (
    select e.* from phase1.promotion_events e join pick k on k.id = e.visit_id where e.at >= starts and e.at < ends
  ), mtn as (
    select distinct on (visit_id) visit_id, data->>'status' as status from ev where kind = 'mtn_check' order by visit_id, at desc
  ), evagg as (
    -- Per-visit facts, worked out once (27 Dec 2026: the per-visit lookups below scanned every event for every visit, so
    -- "All time" took 12 s and the page's 8-second limit cut it off).
    select e.visit_id,
      bool_or(e.kind in ('flow_opened', 'network_selected', 'bundle_selected', 'checkout_clicked')) as opened_buy,
      bool_or(e.kind = 'bundle_selected') as picked, bool_or(e.kind = 'checkout_clicked') as entered_number,
      bool_or(e.kind = 'review_shown') as reached_pay, bool_or(e.kind in ('pay_tapped', 'payment_started')) as pay_tapped,
      bool_or(e.kind in ('topup_opened', 'topup_started', 'topup_payment_started')) as topup_started
    from ev e group by e.visit_id
  ), ordagg as (
    select o.visit_id, bool_or(o.created_at >= starts and o.created_at < ends) as ord_started,
      count(*) filter (where o.pay in ('succeeded', 'refunded') and o.paid_at < ends) as orders_ever
    from ord o group by o.visit_id
  ), paidagg as (
    select p.visit_id, count(*) as orders_paid, count(*) filter (where p.status = 'delivered') as delivered, count(*) filter (where p.pay = 'refunded') as refunded,
      count(*) filter (where p.pay = 'succeeded' and p.status not in ('delivered', 'refunded', 'cancelled') and p.resolution = 'awaiting_verification') as verifying,
      count(*) filter (where p.pay = 'succeeded' and p.status not in ('delivered', 'refunded', 'cancelled') and p.resolution <> 'awaiting_verification') as in_progress,
      count(*) filter (where p.promo_price) as promo_orders,
      coalesce(sum(p.amount) filter (where p.pay = 'succeeded'), 0) as sales, coalesce(sum(p.amount - p.cost) filter (where p.pay = 'succeeded'), 0) as profit,
      coalesce(sum(p.discount) filter (where p.pay = 'succeeded'), 0) as discount, max(p.paid_at) as last_paid
    from paid p group by p.visit_id
  ), spagg as (
    select s.visit_id, count(*) as service_paid, coalesce(sum(s.amount) filter (where s.status <> 'refunded'), 0) as service_sales,
      coalesce(sum(s.amount - s.cost_amount) filter (where s.status = 'delivered' and s.cost_amount is not null), 0) as service_profit, max(s.paid_at) as last_paid
    from spaid s group by s.visit_id
  ), depagg as (
    select d.visit_id, bool_or(d.done_at >= starts and d.done_at < ends) as in_range,
      count(*) filter (where d.status = 'succeeded' and d.done_at >= starts and d.done_at < ends) as topups_paid,
      coalesce(sum(d.amount) filter (where d.status = 'succeeded' and d.done_at >= starts and d.done_at < ends), 0) as topup_amount
    from dep d group by d.visit_id
  ), act as (
    select v.id, v.advert_id, v.created_at, v.created_at >= starts and v.created_at < ends as landed,
      coalesce(v.platform, case when v.source ilike '%facebook%' or v.source ilike '%instagram%' or v.source in ('fb', 'ig', 'meta') then 'meta'
        when v.source ilike '%tiktok%' then 'tiktok' when v.source ilike '%google%' then 'google' when v.source = 'direct' then 'direct' else 'other' end) as platform,
      v.campaign, coalesce(v.country, 'Unknown') as country, coalesce(v.device, 'Unknown') as device, v.source, v.click_id, v.sessions, v.os, v.browser, v.region, v.city,
      v.signup_started_at >= starts and v.signup_started_at < ends as signup_started,
      v.account_created_at >= starts and v.account_created_at < ends as account_created,
      coalesce(v.user_id, v.new_account_id) as uid,
      coalesce(ea.opened_buy, false) as opened_buy,
      coalesce(ea.picked, false) as picked,
      coalesce(ea.entered_number, false) as entered_number,
      coalesce(ea.reached_pay, false) as reached_pay,
      coalesce(ea.pay_tapped, false) or coalesce(oa.ord_started, false) as started_payment,
      coalesce(ea.topup_started, false) as topup_started,
      m.status as mtn_status,
      coalesce(pa.orders_paid, 0) as orders_paid,
      coalesce(pa.delivered, 0) as delivered,
      coalesce(pa.refunded, 0) as refunded,
      coalesce(pa.verifying, 0) as verifying,
      coalesce(pa.in_progress, 0) as in_progress,
      coalesce(pa.promo_orders, 0) as promo_orders,
      coalesce(pa.sales, 0) as sales,
      coalesce(pa.profit, 0) as profit,
      coalesce(pa.discount, 0) as discount,
      coalesce(oa.orders_ever, 0) as orders_ever,
      coalesce(sa.service_paid, 0) as service_paid,
      coalesce(sa.service_sales, 0) as service_sales,
      coalesce(sa.service_profit, 0) as service_profit,
      coalesce(da.topups_paid, 0) as topups_paid,
      coalesce(da.topup_amount, 0) as topup_amount,
      greatest(v.created_at, coalesce(v.last_activity_at, v.created_at), coalesce(pa.last_paid, v.created_at), coalesce(sa.last_paid, v.created_at)) as last_at,
      coalesce(v.user_id, v.new_account_id) is not null and exists (select 1 from phase1.orders x where x.user_id = coalesce(v.user_id, v.new_account_id)
        and x.payment_status::text in ('succeeded', 'refunded') and x.paid_at < v.created_at) as existing_customer
    from pick v
      left join evagg ea on ea.visit_id = v.id
      left join ordagg oa on oa.visit_id = v.id
      left join paidagg pa on pa.visit_id = v.id
      left join spagg sa on sa.visit_id = v.id
      left join depagg da on da.visit_id = v.id
      left join mtn m on m.visit_id = v.id
    where (v.created_at >= starts and v.created_at < ends)
      or ea.visit_id is not null
      or pa.visit_id is not null
      or sa.visit_id is not null
      or coalesce(da.in_range, false)
      or (v.signup_started_at >= starts and v.signup_started_at < ends) or (v.account_created_at >= starts and v.account_created_at < ends)
  ), tot as (
    select count(*) as active, count(*) filter (where landed) as landed, coalesce(sum(sessions) filter (where landed), 0) as sessions,
      count(*) filter (where opened_buy) as opened_buy, count(*) filter (where picked) as picked, count(*) filter (where entered_number) as entered_number,
      count(*) filter (where reached_pay) as reached_pay, count(*) filter (where started_payment) as started_payment,
      count(*) filter (where orders_paid > 0 or service_paid > 0) as buyers, count(*) filter (where delivered > 0) as got_delivery,
      count(*) filter (where signup_started) as signup_started, count(*) filter (where account_created) as accounts,
      count(*) filter (where mtn_status = 'approved') as mtn_approved, count(*) filter (where mtn_status = 'not_approved') as mtn_not_approved,
      count(*) filter (where mtn_status = 'unapproved') as mtn_waiting, count(*) filter (where mtn_status is not null) as mtn_checked,
      count(*) filter (where topup_started or topups_paid > 0) as topup_started, count(*) filter (where topups_paid > 0) as topup_payers,
      coalesce(sum(topups_paid), 0) as topups_paid, coalesce(sum(topup_amount), 0) as topup_amount,
      coalesce(sum(orders_paid), 0) as orders_paid, coalesce(sum(delivered), 0) as delivered, coalesce(sum(refunded), 0) as refunded,
      coalesce(sum(promo_orders), 0) as promo_orders, coalesce(sum(sales), 0) as sales, coalesce(sum(profit), 0) as profit, coalesce(sum(discount), 0) as discount,
      coalesce(sum(service_paid), 0) as service_orders, coalesce(sum(service_sales), 0) as service_sales, coalesce(sum(service_profit), 0) as service_profit,
      count(*) filter (where orders_paid > 0 and orders_ever > 1) as repeat_buyers,
      count(*) filter (where orders_paid > 0 and existing_customer) as existing_buyers
    from act
  ), dims as (
    select 'platform' as dim, a.platform as label, a.landed, a.entered_number, a.started_payment, a.orders_paid, a.sales, a.profit, a.topup_amount, a.service_paid, a.service_sales, a.service_profit from act a union all
    select 'campaign', a.campaign, a.landed, a.entered_number, a.started_payment, a.orders_paid, a.sales, a.profit, a.topup_amount, a.service_paid, a.service_sales, a.service_profit from act a union all
    select 'country', a.country, a.landed, a.entered_number, a.started_payment, a.orders_paid, a.sales, a.profit, a.topup_amount, a.service_paid, a.service_sales, a.service_profit from act a union all
    select 'device', a.device, a.landed, a.entered_number, a.started_payment, a.orders_paid, a.sales, a.profit, a.topup_amount, a.service_paid, a.service_sales, a.service_profit from act a
  ), grouped as (
    select dim, label, count(*) filter (where landed) as visitors, count(*) filter (where entered_number) as entered_number,
      count(*) filter (where started_payment) as started_payment, count(*) filter (where orders_paid > 0 or service_paid > 0) as buyers,
      coalesce(sum(orders_paid), 0) as orders_paid, coalesce(sum(sales), 0) as sales, coalesce(sum(profit), 0) as profit, coalesce(sum(topup_amount), 0) as topup_amount,
      coalesce(sum(service_paid), 0) as service_orders, coalesce(sum(service_sales), 0) as service_sales, coalesce(sum(service_profit), 0) as service_profit
    from dims group by dim, label
  ), adv as (
    select a.id, a.name, a.place, a.source, a.campaign, a.cost, a.note, a.created_at, a.ended_at, a.pinned_at,
      count(x.id) filter (where x.landed) as visitors, count(x.id) filter (where x.entered_number) as entered_number, count(x.id) filter (where x.started_payment) as started_payment,
      count(x.id) filter (where x.orders_paid > 0 or x.service_paid > 0) as buyers,
      coalesce(sum(x.orders_paid), 0) as orders_paid, coalesce(sum(x.delivered), 0) as orders_delivered, coalesce(sum(x.verifying), 0) as orders_verifying, coalesce(sum(x.in_progress), 0) as orders_in_progress, coalesce(sum(x.sales), 0) as sales, coalesce(sum(x.profit), 0) as profit, coalesce(sum(x.topup_amount), 0) as topup_amount,
      coalesce(sum(x.service_paid), 0) as service_orders, coalesce(sum(x.service_sales), 0) as service_sales, coalesce(sum(x.service_profit), 0) as service_profit,
      (select min(v.created_at) from vis v where v.advert_id = a.id) as first_visit, (select max(v.created_at) from vis v where v.advert_id = a.id) as last_visit
    from phase1.promotion_adverts a left join act x on x.advert_id = a.id
    where p_advert is null or a.id = p_advert
    group by a.id
  ), loose as (
    select x.source, x.campaign, count(*) filter (where x.landed) as visitors, count(*) filter (where x.entered_number) as entered_number,
      count(*) filter (where x.started_payment) as started_payment, count(*) filter (where x.orders_paid > 0 or x.service_paid > 0) as buyers,
      coalesce(sum(x.orders_paid), 0) as orders_paid, coalesce(sum(x.delivered), 0) as orders_delivered, coalesce(sum(x.verifying), 0) as orders_verifying, coalesce(sum(x.in_progress), 0) as orders_in_progress, coalesce(sum(x.sales), 0) as sales, coalesce(sum(x.profit), 0) as profit, coalesce(sum(x.topup_amount), 0) as topup_amount,
      coalesce(sum(x.service_paid), 0) as service_orders, coalesce(sum(x.service_sales), 0) as service_sales, coalesce(sum(x.service_profit), 0) as service_profit,
      min(x.created_at) as first_visit, max(x.created_at) as last_visit
    from act x where x.advert_id is null group by x.source, x.campaign
  ), days as (
    select day, sum(visitors) as visitors, sum(entered_number) as entered_number, sum(started_payment) as started_payment, sum(buyers) as buyers,
      sum(orders_paid) as orders_paid, sum(sales) as sales, sum(profit) as profit, sum(topup_amount) as topup_amount, sum(service_orders) as service_orders, sum(service_sales) as service_sales
    from (
      select (v.created_at at time zone 'Africa/Accra')::date as day, count(*)::bigint as visitors, 0::bigint as entered_number, 0::bigint as started_payment, 0::bigint as buyers, 0::bigint as orders_paid, 0::numeric as sales, 0::numeric as profit, 0::numeric as topup_amount, 0::bigint as service_orders, 0::numeric as service_sales
        from pick v where v.created_at >= starts and v.created_at < ends group by 1
      union all
      select (e.at at time zone 'Africa/Accra')::date, 0, count(distinct e.visit_id) filter (where e.kind = 'checkout_clicked'), count(distinct e.visit_id) filter (where e.kind in ('pay_tapped', 'payment_started')), 0, 0, 0, 0, 0, 0, 0
        from ev e group by 1
      union all
      select (p.paid_at at time zone 'Africa/Accra')::date, 0, 0, 0, count(distinct p.visit_id), count(*), coalesce(sum(p.amount) filter (where p.pay = 'succeeded'), 0), coalesce(sum(p.amount - p.cost) filter (where p.pay = 'succeeded'), 0), 0, 0, 0
        from paid p group by 1
      union all
      select (d.done_at at time zone 'Africa/Accra')::date, 0, 0, 0, 0, 0, 0, 0, coalesce(sum(d.amount), 0), 0, 0
        from dep d where d.status = 'succeeded' and d.done_at >= starts and d.done_at < ends group by 1
      union all
      select (s.paid_at at time zone 'Africa/Accra')::date, 0, 0, 0, count(distinct s.visit_id), 0, 0, 0, 0, count(*), coalesce(sum(s.amount) filter (where s.status <> 'refunded'), 0)
        from spaid s group by 1
    ) x group by day
  ), bundles as (
    select label, sum(picked) as picked, sum(paid_orders) as paid_orders, sum(sales) as sales from (
      select coalesce(nullif(e.data->>'bundle', ''), 'Unknown') as label, count(distinct e.visit_id)::bigint as picked, 0::bigint as paid_orders, 0::numeric as sales from ev e where e.kind = 'bundle_selected' group by 1
      union all
      select coalesce(p.bundle, 'Unknown'), 0, count(*), coalesce(sum(p.amount) filter (where p.pay = 'succeeded'), 0) from paid p group by 1
    ) b group by label
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'started_at', (select min(created_at) from phase1.promotion_visits),
    'detail_since', (select min(at) from phase1.promotion_events),
    'advert', (select to_jsonb(a) from phase1.promotion_adverts a where a.id = p_advert),
    'totals', (select to_jsonb(t) from tot t),
    'adverts', coalesce((select jsonb_agg(to_jsonb(a) order by (a.ended_at is not null), a.buyers desc, a.visitors desc, a.created_at) from adv a), '[]'::jsonb),
    'unnamed', coalesce((select jsonb_agg(to_jsonb(l) order by l.visitors desc, l.buyers desc) from loose l), '[]'::jsonb),
    'platforms', coalesce((select jsonb_agg(to_jsonb(g) - 'dim' order by g.visitors desc, g.buyers desc) from grouped g where g.dim = 'platform'), '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(to_jsonb(g) - 'dim' order by g.visitors desc, g.buyers desc) from grouped g where g.dim = 'campaign'), '[]'::jsonb),
    'countries', coalesce((select jsonb_agg(to_jsonb(g) - 'dim' order by g.visitors desc, g.buyers desc) from grouped g where g.dim = 'country'), '[]'::jsonb),
    'devices', coalesce((select jsonb_agg(to_jsonb(g) - 'dim' order by g.visitors desc, g.buyers desc) from grouped g where g.dim = 'device'), '[]'::jsonb),
    'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day desc) from days d), '[]'::jsonb),
    'bundles', coalesce((select jsonb_agg(to_jsonb(b) order by b.paid_orders desc, b.picked desc) from bundles b), '[]'::jsonb),
    'visitor_count', (select count(*) from act),
    'visitors', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (
      select a.id, a.created_at, a.last_at, a.landed, a.platform, a.source, a.campaign, a.click_id, a.country, a.region, a.city, a.device, a.os, a.browser, a.sessions,
        a.uid is not null as has_account, a.account_created, a.existing_customer, a.mtn_status, a.orders_paid, a.delivered, a.sales, a.profit, a.topup_amount,
        a.service_paid as service_orders, a.service_sales,
        case when a.orders_paid > 0 or a.service_paid > 0 then 'Paid' when a.started_payment then 'Started payment' when a.reached_pay then 'Reached pay screen'
          when a.entered_number then 'Entered number' when a.picked then 'Picked a bundle' when a.opened_buy then 'Opened buy'
          when a.topups_paid > 0 then 'Topped up wallet' when a.account_created then 'Created account' when a.signup_started then 'Started sign-up' else 'Looked only' end as furthest
      from act a order by a.last_at desc limit 300) x), '[]'::jsonb)
  ) into report;
  return report;
end $function$
;
