-- Paystack charges that are not DataYego's (e.g. Accra Life, al_ references, paid into its own subaccount):
-- a charge.success with no payment intent of ours. Paystack's account-wide pending_transfers includes them
-- until they are settled, so Finance subtracts them (net of Paystack's fee) from "Not yet scheduled".
create or replace function phase1.admin_paystack_foreign_pending(p_cutoff timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path to 'phase1','public' as $$
declare v_cut timestamptz; v jsonb;
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  v_cut := coalesce(p_cutoff, (select max(settlement_date) from phase1.paystack_settlements), now() - interval '2 days');
  select jsonb_build_object('cutoff', v_cut, 'count', count(*),
    'gross', round(coalesce(sum((payload->'data'->>'amount')::numeric),0)/100, 2),
    'fees', round(coalesce(sum(coalesce((payload->'data'->>'fees')::numeric,0)),0)/100, 2),
    'net', round(coalesce(sum((payload->'data'->>'amount')::numeric - coalesce((payload->'data'->>'fees')::numeric,0)),0)/100, 2))
  into v
  from phase1.payment_events e
  where e.provider::text = 'paystack' and e.event_type = 'charge.success'
    and coalesce(e.payload->'data'->>'currency','GHS') = 'GHS'
    and coalesce((e.payload->'data'->>'paid_at')::timestamptz, e.received_at) >= v_cut
    and not exists (select 1 from phase1.payment_intents pi where pi.provider_reference = e.provider_reference);
  return v;
end $$;
revoke all on function phase1.admin_paystack_foreign_pending(timestamptz) from public, anon;
grant execute on function phase1.admin_paystack_foreign_pending(timestamptz) to authenticated;
