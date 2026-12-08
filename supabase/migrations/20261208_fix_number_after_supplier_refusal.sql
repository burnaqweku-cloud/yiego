-- The customer corrects the number after the supplier refused it and took nothing (8 Dec 2026, owner: "for the guy who
-- mistakenly put a MTN number for Telecel ... if the money is not charged by our supplier ... they'll be able to put the
-- accurate number, then it will now go again"). YG-8DE1E4F071: Telecel 10GB to 0246541026 (an MTN prefix the customer
-- said was ported); DataSika answered dispatch_failed, "refunded in full", so it sat in Needs review.
--
-- 1. orders_flag_wrong_network also flags an order the supplier refused and refunded (supplier_status refunded/refund)
--    when the number's prefix is not on the order's network. Track shows the existing "Wrong network" box with the
--    number field (track-order: admin_resolution_status 'wrong_network').
-- 2. order_fix_recipient accepts those orders too, sends to the routed supplier (bundle's "Always via", else the
--    network's "Delivered by"; it used to pin DataBundlesHub), clears the old supplier attempt (references, status,
--    idempotency key so the supplier does not replay the refunded order), records the supplier's refund as
--    'supplier.refund_confirmed' (so the send guard knows the earlier purchase is closed), and wakes that supplier's sender.

create or replace function phase1.orders_flag_wrong_network()
returns trigger language plpgsql as $function$
declare v_entered text; v_wanted text; v_sup text;
begin
  if new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and (new.failure_reason like 'preflight_number_prefix_is_%' or new.failure_reason = 'preflight_unrecognised_number_prefix')
     and (old.status is distinct from new.status or old.failure_reason is distinct from new.failure_reason) then
    select n.name into v_wanted from phase1.networks n where n.id = new.network_id;
    new.admin_resolution_status := 'wrong_network';
    if new.failure_reason = 'preflight_unrecognised_number_prefix' then
      new.admin_resolution_reason := format('The number %s is not a Ghana mobile number on any network. Waiting for the customer to enter the correct %s number.', new.recipient_phone, coalesce(v_wanted,''));
    else
      v_entered := coalesce(phase1.network_for_prefix(new.recipient_phone), 'another network');
      new.admin_resolution_reason := format('The number %s is on %s, but this bundle is for %s. Waiting for the customer to enter the correct %s number.', new.recipient_phone, v_entered, coalesce(v_wanted,'the selected network'), coalesce(v_wanted,''));
    end if;
    new.admin_resolution_updated_at := now();
  elsif new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and lower(coalesce(new.supplier_status, '')) in ('refunded', 'refund')
     and new.admin_resolution_status is distinct from 'wrong_network'
     and (old.status is distinct from new.status or old.supplier_status is distinct from new.supplier_status) then
    -- 8 Dec 2026: the supplier refused it and refunded itself, and the number's prefix is on another network.
    select n.name into v_wanted from phase1.networks n where n.id = new.network_id;
    v_entered := phase1.network_for_prefix(new.recipient_phone);
    if v_entered is distinct from v_wanted then
      select s.name into v_sup from phase1.suppliers s where s.id = new.supplier_id;
      new.admin_resolution_status := 'wrong_network';
      new.admin_resolution_reason := format('%s could not deliver to %s (a %s number) and took nothing. Waiting for the customer to enter the correct %s number.',
        coalesce(v_sup, 'The supplier'), new.recipient_phone, coalesce(v_entered, 'unknown network'), coalesce(v_wanted, ''));
      new.admin_resolution_updated_at := now();
    end if;
  end if;
  return new;
end $function$;

create or replace function phase1.order_fix_recipient(p_reference text, p_phone text, p_email text default null)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare o phase1.orders%rowtype; v_ref text := upper(trim(coalesce(p_reference,''))); v_phone text; v_net text; v_entered text; v_attempts int;
  v_sup uuid; v_code text; v_refunded boolean;
begin
  v_phone := regexp_replace(coalesce(p_phone,''), '[^0-9]', '', 'g');
  if v_phone like '233%' then v_phone := '0' || substr(v_phone, 4); end if;
  if v_ref !~ '^(YG|AG)-[A-Z0-9]{6,16}$' then raise exception 'not_allowed'; end if;
  select * into o from phase1.orders where order_reference = v_ref for update;
  if o.id is null then raise exception 'not_allowed'; end if;
  if o.user_id is not null then
    if auth.uid() is null or auth.uid() <> o.user_id then raise exception 'not_allowed'; end if;
  else
    if nullif(lower(trim(coalesce(p_email,''))),'') is null or lower(trim(p_email)) <> lower(coalesce(o.guest_email,'')) then raise exception 'not_allowed'; end if;
  end if;
  -- Fixable: paid, held as wrong network, and either never sent or refused and refunded by the supplier (nothing charged).
  v_refunded := (o.supplier_purchase_id is not null or o.supplier_order_reference is not null);
  if o.payment_status <> 'succeeded' or o.status <> 'failed_needs_review' or o.admin_resolution_status is distinct from 'wrong_network'
     or (v_refunded and lower(coalesce(o.supplier_status, '')) not in ('refunded', 'refund'))
     or (o.send_lock_until is not null and o.send_lock_until > now()) then
    raise exception 'not_fixable';
  end if;
  select count(*) into v_attempts from phase1.order_events e where e.order_id = o.id and e.event_type like 'customer.recipient_fix%' and e.created_at > now() - interval '24 hours';
  if v_attempts >= 5 then raise exception 'too_many_attempts'; end if;
  select n.name into v_net from phase1.networks n where n.id = o.network_id;
  v_entered := phase1.network_for_prefix(v_phone);
  if length(v_phone) <> 10 or v_phone !~ '^0' then
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata) values (o.id, 'customer.recipient_fix_rejected', o.status, o.status, 'Customer entered an invalid number', jsonb_build_object('reason','invalid_phone'));
    raise exception 'invalid_phone';
  end if;
  if v_entered is distinct from v_net then
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata) values (o.id, 'customer.recipient_fix_rejected', o.status, o.status, format('Customer entered %s, which is on %s, not %s', v_phone, coalesce(v_entered,'an unknown network'), v_net), jsonb_build_object('reason','still_wrong_network','entered', v_phone));
    raise exception 'still_wrong_network';
  end if;
  if v_phone = regexp_replace(o.recipient_phone, '[^0-9]', '', 'g') then raise exception 'same_number'; end if;
  -- The supplier this order goes to: the bundle's pinned supplier, else the network's (never a stale default).
  select coalesce(p.forced_supplier_id, n.preferred_supplier_id) into v_sup
    from phase1.data_products p join phase1.networks n on n.id = p.network_id where p.id = o.product_id;
  v_sup := coalesce(v_sup, o.supplier_id);
  select code into v_code from phase1.suppliers where id = v_sup;
  if v_refunded then
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
      values (o.id, 'supplier.refund_confirmed', o.status, o.status,
        format('Supplier refunded its purchase %s in full (its own reply); nothing was charged', coalesce(o.supplier_order_reference, o.supplier_purchase_id)),
        jsonb_build_object('confirmedStatus', 'refunded', 'supplier_reference', coalesce(o.supplier_order_reference, o.supplier_purchase_id), 'source', 'supplier_reply'));
  end if;
  begin
    update phase1.orders set
      recipient_phone = v_phone, status = 'processing', failure_reason = null,
      admin_resolution_status = null, admin_resolution_reason = null, admin_resolution_updated_at = null,
      supplier_id = v_sup, supplier_purchase_id = null, supplier_order_reference = null, supplier_transaction_reference = null,
      supplier_status = null, supplier_idempotency_key = null,
      prefix_mismatch_confirmed = false, prefix_mismatch_confirmed_at = null,
      supplier_retry_after = now(), supplier_retry_count = 0, updated_at = now()
    where id = o.id;
  exception when unique_violation then
    raise exception 'number_has_open_order';
  end;
  insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (o.id, 'customer.recipient_fixed', o.status, 'processing', format('Customer corrected the number from %s to %s; sending to the supplier', o.recipient_phone, v_phone), jsonb_build_object('from', o.recipient_phone, 'to', v_phone, 'supplier', v_code));
  begin
    perform phase1.api_wake_sender(v_sup, phase1.supplier_sender(v_code));
  exception when others then null; -- the sender's own schedule picks it up anyway
  end;
  return jsonb_build_object('ok', true, 'recipient', v_phone);
end $function$;
