-- The latest-delivery card and the slow range's "From" figure showed "Last MTN order took 35 hr 42 min" on 21 Dec 2026
-- 21:04 Lagos (YG-5BD1E9421E: DataSika held it "Processing" from 20 Dec 09:22), while MTN orders that evening took a
-- median of 7 minutes and the latest-delivery switch was on "Always show". Owner, 21 Dec 2026: orders like that
-- "shouldn't be appearing ... they will not know maybe the delivery is fast". Same rule as delivery_speed_by_network
-- (20 Nov 2026): a delivery is left out when it took more than 2 hours longer than the median of that network's last
-- 20 deliveries. A real slowdown raises the median, so it still shows. Admin → Orders "Last delivered"
-- (admin_last_delivered) is unchanged and still shows every delivery.

create or replace function phase1.public_latest_delivery()
returns jsonb language sql stable security definer set search_path to 'phase1', 'public' as $function$
  with c as (
    select n.id as net_id, n.name as network, dp.capacity_gb as gb, left(o.recipient_phone,3)||'*****'||right(o.recipient_phone,2) as phone,
           o.paid_at, d.at as delivered_at, extract(epoch from (d.at - o.paid_at)) as took
    from phase1.orders o join phase1.networks n on n.id=o.network_id join phase1.data_products dp on dp.id=o.product_id
      cross join lateral (select max(e.created_at) as at from phase1.order_events e where e.order_id=o.id and e.to_status::text='delivered') d
    where o.status::text='delivered' and o.payment_status::text='succeeded' and o.paid_at is not null
      and o.updated_at > now()-interval '3 days' and d.at >= o.paid_at
      and coalesce(o.admin_resolution_status::text,'') not in ('awaiting_verification','wrong_network')
      and not exists (select 1 from phase1.order_events v where v.order_id=o.id and (v.message ilike '%verification%' or v.to_status::text='awaiting_verification'))
      and o.recipient_phone ~ '^0[0-9]{9}$' and dp.capacity_gb > 0),
  r as (select c.*, row_number() over (partition by c.net_id order by c.delivered_at desc, c.paid_at desc) as rn from c),
  m as (select r.net_id, percentile_cont(0.5) within group (order by r.took) as med from r where r.rn <= 20 group by r.net_id),
  x as (select distinct on (r.net_id) r.* from r join m on m.net_id = r.net_id
        where r.took <= m.med + 7200
        order by r.net_id, r.delivered_at desc, r.paid_at desc)
  select coalesce((select jsonb_object_agg(x.network, jsonb_build_object('gb', x.gb, 'phone', x.phone, 'paid_at', x.paid_at, 'delivered_at', x.delivered_at,
           'age_seconds', greatest(0, floor(extract(epoch from (now() - x.delivered_at))))::int)) from x), '{}'::jsonb)
  || jsonb_build_object('_rule', jsonb_build_object('always', coalesce((select (s.value->>'always')::boolean from phase1.site_settings s where s.key = 'latest_delivery'), false)),
                        '_speed', jsonb_build_object('enabled', coalesce((select (s.value->>'enabled')::boolean from phase1.site_settings s where s.key = 'delivery_speed'), true)));
$function$;
