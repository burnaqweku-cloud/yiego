-- The latest delivery customers see is the newest PAID order that has been delivered, not the order that landed last
-- (24 Dec 2026, owner: "delivery is kind of under 10 mins, we gotta do something about all this long delivery that
-- their status just getting delivered"). On 23 Dec 22:10-23:36 Lagos a backlog of MTN orders paid 2-5 hours earlier
-- landed in a rush, each becoming "the last delivery" (90-301 minutes), while an order paid at 23:34 took 5 minutes.
-- Picking by payment time shows how long the newest order took, so once deliveries are quick again an old order
-- landing late no longer replaces it. While orders paid after that one are still waiting more than 30 minutes longer
-- than it took, the network is slow now and the card keeps the order that landed last, as before. Manual deliveries
-- (20261223) and lone stragglers (20261221b) stay left out. admin_last_delivered still shows the order that landed last.

create or replace function phase1.public_latest_delivery()
returns jsonb language sql stable security definer set search_path to 'phase1', 'public' as $function$
  with c as (
    select n.id as net_id, n.name as network, dp.capacity_gb as gb, left(o.recipient_phone,3)||'*****'||right(o.recipient_phone,2) as phone,
           o.paid_at, d.at as delivered_at, extract(epoch from (d.at - o.paid_at)) as took
    from phase1.orders o join phase1.networks n on n.id=o.network_id join phase1.data_products dp on dp.id=o.product_id
      cross join lateral (select e.created_at as at, (e.created_by is not null or e.event_type like 'admin.%') as manual
                          from phase1.order_events e where e.order_id=o.id and e.to_status::text='delivered' order by e.created_at desc limit 1) d
    where o.status::text='delivered' and o.payment_status::text='succeeded' and o.paid_at is not null
      and o.updated_at > now()-interval '3 days' and d.at >= o.paid_at and not d.manual
      and coalesce(o.admin_resolution_status::text,'') not in ('awaiting_verification','wrong_network')
      and not exists (select 1 from phase1.order_events v where v.order_id=o.id and (v.message ilike '%verification%' or v.to_status::text='awaiting_verification'))
      and o.recipient_phone ~ '^0[0-9]{9}$' and dp.capacity_gb > 0),
  r as (select c.*, row_number() over (partition by c.net_id order by c.delivered_at desc, c.paid_at desc) as rn from c),
  m as (select r.net_id, percentile_cont(0.5) within group (order by r.took) as med from r where r.rn <= 20 group by r.net_id),
  -- newest paid order that was delivered (lone stragglers left out)
  xn as (select distinct on (r.net_id) r.* from r join m on m.net_id = r.net_id
         where r.took <= m.med + 7200
         order by r.net_id, r.paid_at desc, r.delivered_at desc),
  -- the order that landed last, as before
  xl as (select distinct on (r.net_id) r.* from r join m on m.net_id = r.net_id
         where r.took <= m.med + 7200
         order by r.net_id, r.delivered_at desc, r.paid_at desc),
  -- orders paid after the newest delivered one are still waiting much longer than it took: the network is slow now,
  -- so the card keeps showing what landed last instead of an older quick one
  stuck as (select xn.net_id from xn
            where exists (select 1 from phase1.orders p
                          where p.network_id = xn.net_id and p.payment_status::text = 'succeeded' and p.status::text in ('paid', 'processing')
                            and p.paid_at > xn.paid_at and extract(epoch from (now() - p.paid_at)) > xn.took + 1800
                            and coalesce(p.admin_resolution_status::text, '') not in ('awaiting_verification', 'wrong_network'))),
  x as (select xn.* from xn where xn.net_id not in (select net_id from stuck)
        union all select xl.* from xl where xl.net_id in (select net_id from stuck))
  select coalesce((select jsonb_object_agg(x.network, jsonb_build_object('gb', x.gb, 'phone', x.phone, 'paid_at', x.paid_at, 'delivered_at', x.delivered_at,
           'age_seconds', greatest(0, floor(extract(epoch from (now() - x.delivered_at))))::int)) from x), '{}'::jsonb)
  || jsonb_build_object('_rule', jsonb_build_object('always', coalesce((select (s.value->>'always')::boolean from phase1.site_settings s where s.key = 'latest_delivery'), false)),
                        '_speed', jsonb_build_object('enabled', coalesce((select (s.value->>'enabled')::boolean from phase1.site_settings s where s.key = 'delivery_speed'), true)));
$function$;
