-- AFA orders are never turned away because OtessData's wallet is low (22 Dec 2026, owner: "let's say the supplier
-- balance low, we should still be able to take orders ... just like for the data"). The site already sells AFA
-- whatever the wallet holds (service_catalog: AFA is always in stock), and a paid registration that OtessData refuses
-- for money (HTTP 402, or "insufficient" / "low balance" / "not enough") already waits as 'queued' and is sent again
-- every 15 minutes with the same Idempotency-Key until a top-up lets it through. We have never seen OtessData's own
-- wording for an empty wallet, so this also catches other wordings ("balance too low", "not sufficient", "top up",
-- "fund your wallet") and, as a fallback, any 400/422 refusal while our books say OtessData holds less than one
-- registration (GH₵10, finance account float_otessdata): such a refusal waits instead of being marked refused. Once
-- the wallet is topped up, a genuinely wrong form is refused as before. Everything else is unchanged.

create or replace function phase1.service_registration_result(p_order uuid, p_outcome text, p_cost numeric DEFAULT NULL::numeric, p_supplier_reference text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_reply jsonb DEFAULT NULL::jsonb, p_balance numeric DEFAULT NULL::numeric)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
declare r phase1.service_registrations; o phase1.service_orders; v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 300);
  v_said text; v_http int; v_float numeric;
begin
  select * into r from phase1.service_registrations where order_id = p_order for update;
  if r.order_id is null then return 'missing'; end if;
  if r.status not in ('sending','submitted') then return r.status; end if;
  select * into o from phase1.service_orders where id = p_order;
  update phase1.service_registrations set last_reply = coalesce(p_reply, last_reply), supplier_reference = coalesce(p_supplier_reference, supplier_reference), updated_at = now() where order_id = p_order;
  if p_balance is not null then perform phase1.finance_note_supplier_balance('otessdata', p_balance, now(), 'afa_register', null, false); end if;
  -- A refusal that is really about OtessData's wallet waits for a top-up instead of being refused.
  if p_outcome = 'rejected' then
    v_said := left(coalesce(p_reply->'body'->>'message', p_reply->'body'->'error'->>'message', p_reply->'body'->>'error', ''), 160);
    v_http := case when coalesce(p_reply->>'http', '') ~ '^\d{3}$' then (p_reply->>'http')::int end;
    select fb.balance into v_float from phase1.finance_balances fb where fb.code = 'float_otessdata';
    if v_said ~* '(insufficient|low balance|balance (is )?(too )?low|not enough|not sufficient|top ?up|fund (your|the) (wallet|account))'
       or (v_http in (400, 422) and coalesce(v_float, 0) < 10) then
      p_outcome := 'no_funds';
      v_note := left('OtessData refused it while its wallet was low' || case when v_said <> '' then ' ("' || v_said || '")' else '' end
                     || '. It waits and goes by itself after a top-up.', 300);
    end if;
  end if;
  if p_outcome = 'done' then
    if p_cost is null or p_cost <= 0 then
      update phase1.service_registrations set status = 'unclear', note = 'Registered, but OtessData did not say what it charged. Check it and mark it done with the cost.' where order_id = p_order;
      perform phase1.service_alert_admins('afa-cost:' || o.reference, 'AFA registered, cost missing', o.reference || ' went through but the charge was not in the reply. Open DY Services to finish it.');
      return 'unclear';
    end if;
    update phase1.service_registrations set submitted_at = coalesce(submitted_at, now()), note = null where order_id = p_order;
    return phase1.service_registration_done(p_order, p_cost, 'float_otessdata', 'otessdata', p_supplier_reference, null);
  elsif p_outcome = 'no_funds' then
    update phase1.service_registrations set status = 'queued', note = coalesce(v_note, 'The OtessData wallet is too low. Top it up and this goes by itself.') where order_id = p_order;
    perform phase1.service_alert_admins('afa-funds:' || to_char(now(), 'YYYYMMDDHH24'), 'AFA registrations are waiting', coalesce(v_note, 'The OtessData wallet is too low. Top it up and they go by themselves.'));
    return 'queued';
  elsif p_outcome = 'submitted' then
    update phase1.service_registrations set status = 'submitted', submitted_at = coalesce(submitted_at, now()), note = coalesce(v_note, 'Sent. Waiting for OtessData to finish it.') where order_id = p_order;
    return 'submitted';
  elsif p_outcome = 'rejected' then
    update phase1.service_registrations set status = 'rejected', note = coalesce(v_note, 'OtessData refused this registration. Nothing was charged.') where order_id = p_order;
    perform phase1.service_alert_admins('afa-rejected:' || o.reference, 'AFA registration refused', o.reference || ': ' || coalesce(v_note, 'OtessData refused it') || '. Try again or refund the buyer.');
    return 'rejected';
  end if;
  update phase1.service_registrations set status = 'unclear', note = coalesce(v_note, 'No clear answer from OtessData. Check it there before trying again.') where order_id = p_order;
  perform phase1.service_alert_admins('afa-unclear:' || o.reference, 'AFA registration needs checking', o.reference || ' was sent but the answer was not clear. Check it on OtessData.');
  return 'unclear';
end $function$;
