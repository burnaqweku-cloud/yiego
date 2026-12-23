-- A delivery marked by hand never shows as "the last delivery" (23 Dec 2026, owner: "remove the current last delivery
-- that was manually done. Don't remove it from delivered ... use the previous one"). AG-9CE24236CF (paid 11:26 Lagos,
-- DataSika still "processing") was set to Delivered by the owner at 18:19 (admin.display_status.set), and Admin →
-- Orders "Last delivered" showed it as a 6 hr 53 min MTN delivery. Both choices of "last delivery" now read each order's
-- latest move to delivered and skip the order when a person made it (created_by set, or an admin.* event). The order
-- stays delivered; only the cards pass it over. public_latest_delivery keeps its straggler rule (20261221b).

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
  x as (select distinct on (r.net_id) r.* from r join m on m.net_id = r.net_id
        where r.took <= m.med + 7200
        order by r.net_id, r.delivered_at desc, r.paid_at desc)
  select coalesce((select jsonb_object_agg(x.network, jsonb_build_object('gb', x.gb, 'phone', x.phone, 'paid_at', x.paid_at, 'delivered_at', x.delivered_at,
           'age_seconds', greatest(0, floor(extract(epoch from (now() - x.delivered_at))))::int)) from x), '{}'::jsonb)
  || jsonb_build_object('_rule', jsonb_build_object('always', coalesce((select (s.value->>'always')::boolean from phase1.site_settings s where s.key = 'latest_delivery'), false)),
                        '_speed', jsonb_build_object('enabled', coalesce((select (s.value->>'enabled')::boolean from phase1.site_settings s where s.key = 'delivery_speed'), true)));
$function$;

create or replace function phase1.admin_last_delivered()
 returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $function$
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  return coalesce((select jsonb_object_agg(x.network, jsonb_build_object('id', x.id, 'reference', x.order_reference, 'gb', x.gb, 'phone', x.recipient_phone,
      'paid_at', x.paid_at, 'delivered_at', x.delivered_at, 'supplier', x.supplier, 'store', x.store, 'api', x.api, 'amount', x.amount))
    from (select distinct on (n.id) n.name as network, o.id, o.order_reference, dp.capacity_gb as gb, o.recipient_phone, o.paid_at, d.at as delivered_at, o.amount,
            (select s.name from phase1.suppliers s where s.id = o.supplier_id) as supplier,
            (select a.store_name from phase1.agents a where a.id = o.agent_id) as store, o.api_client_id is not null as api
          from phase1.orders o join phase1.networks n on n.id = o.network_id join phase1.data_products dp on dp.id = o.product_id
            cross join lateral (select e.created_at as at, (e.created_by is not null or e.event_type like 'admin.%') as manual
                                from phase1.order_events e where e.order_id = o.id and e.to_status::text = 'delivered' order by e.created_at desc limit 1) d
          where o.status::text = 'delivered' and o.payment_status::text = 'succeeded' and o.paid_at is not null
            and o.updated_at > now() - interval '3 days' and d.at >= o.paid_at and not d.manual
            and coalesce(o.admin_resolution_status::text, '') not in ('awaiting_verification', 'wrong_network')
            and not exists (select 1 from phase1.order_events v where v.order_id = o.id and (v.message ilike '%verification%' or v.to_status::text = 'awaiting_verification'))
            and dp.capacity_gb > 0
          order by n.id, d.at desc, o.paid_at desc) x), '{}'::jsonb);
end $function$;
