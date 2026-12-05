-- Money leaving the Moolre wallet (5 Dec 2026, owner: other people can log in to the Moolre account; "anytime money
-- was sent out of it ... I should get notified"). Every 2 minutes the database asks Moolre for the wallet's successful
-- transactions of the last 6 hours (List Transactions: POST /open/account/status type 2, PRIVATE key, which never leaves
-- the database) and every money-out one (txtype 2: payouts, transfers, settlements, whoever made them, from the
-- dashboard or the API) is kept once in phase1.moolre_outflows and sent as one phone notification to the master
-- account(s) only. Moolre's list gives the receiving number, not a name or which Moolre login sent it.

create table if not exists phase1.moolre_tx_reads (
  id bigserial primary key,
  request_id bigint,
  requested_at timestamptz not null default now(),
  read_at timestamptz,
  ok boolean,
  seen int,
  note text
);
alter table phase1.moolre_tx_reads enable row level security;
revoke all on phase1.moolre_tx_reads from public, anon, authenticated;

create table if not exists phase1.moolre_outflows (
  transactionid text primary key,
  created_at timestamptz,
  amount numeric,
  value numeric,
  payee text,
  thirdpartyref text,
  raw jsonb,
  seen_at timestamptz not null default now(),
  alerted_at timestamptz,
  quiet boolean not null default false
);
alter table phase1.moolre_outflows enable row level security;
revoke all on phase1.moolre_outflows from public, anon, authenticated;

create or replace function phase1.moolre_watch_run()
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare
  -- Payouts before the watch started are known (the owner's GH₵200 to DataSika at 16:33 UTC): kept, never alerted.
  v_since constant timestamptz := '2026-12-05 18:00:00+00';
  r record; t jsonb; v_status int; v_content text; v jsonb; v_new int := 0; v_alerts int := 0; v_id bigint; v_account text;
  o record; m record; v_bal numeric; v_bal_at timestamptz; v_body text; v_ts timestamptz;
begin
  -- 1. Read the answers that have arrived (the balance first, so an alert can say what is left).
  perform phase1.moolre_balance_collect();
  for r in select id, request_id, requested_at from phase1.moolre_tx_reads where read_at is null order by id limit 5 loop
    select h.status_code, h.content into v_status, v_content from net._http_response h where h.id = r.request_id;
    if not found then
      if r.requested_at < now() - interval '5 minutes' then update phase1.moolre_tx_reads set read_at = now(), ok = false, note = 'no answer' where id = r.id; end if;
      continue;
    end if;
    begin v := v_content::jsonb; exception when others then v := null; end;
    if v_status = 200 and v->>'status' = '1' and jsonb_typeof(v->'data'->'transactions') = 'array' then
      for t in select * from jsonb_array_elements(v->'data'->'transactions') loop
        if coalesce(t->>'txtype', '') = '2' and coalesce(t->>'txstatus', '') = '1' and coalesce(t->>'transactionid', '') <> '' then
          begin v_ts := nullif(t->>'created_at', '')::timestamptz; exception when others then v_ts := null; end;
          insert into phase1.moolre_outflows (transactionid, created_at, amount, value, payee, thirdpartyref, raw, quiet)
          values (t->>'transactionid', v_ts,
            case when t->>'amount' ~ '^[0-9]+(\.[0-9]+)?$' then (t->>'amount')::numeric end,
            case when t->>'value' ~ '^[0-9]+(\.[0-9]+)?$' then (t->>'value')::numeric end,
            left(coalesce(t->>'payee', ''), 60), left(coalesce(t->>'thirdpartyref', ''), 60), t,
            coalesce(v_ts, now()) < v_since)
          on conflict (transactionid) do nothing;
          if found then v_new := v_new + 1; end if;
        end if;
      end loop;
      update phase1.moolre_tx_reads set read_at = now(), ok = true, seen = jsonb_array_length(v->'data'->'transactions') where id = r.id;
    else
      update phase1.moolre_tx_reads set read_at = now(), ok = false,
        note = left(coalesce(v->>'code', '') || ' ' || coalesce(v->>'message', 'http ' || coalesce(v_status::text, '?')), 200) where id = r.id;
    end if;
  end loop;

  -- 2. One phone notification per money-out, to the master account(s) only.
  for o in select * from phase1.moolre_outflows where alerted_at is null and not quiet order by created_at loop
    -- A balance asked for after the payout already has it taken off.
    select b.balance, b.read_at into v_bal, v_bal_at from phase1.moolre_balance_reads b
      where b.ok and b.requested_at >= coalesce(o.created_at, now()) order by b.read_at desc limit 1;
    v_body := 'GH₵' || to_char(coalesce(o.amount, 0), 'FM999999990.00') || ' sent to ' || coalesce(nullif(o.payee, ''), 'an unknown number')
      || ' at ' || lower(to_char(coalesce(o.created_at, now()) at time zone 'Africa/Lagos', 'FMHH12:MIam'))
      || case when o.value is not null and o.value <> o.amount then ' (GH₵' || to_char(o.value, 'FM999999990.00') || ' left the wallet, fee included)' else '' end
      || '.' || case when v_bal_at is not null then ' Moolre balance now GH₵' || to_char(v_bal, 'FM999999990.00') || '.' else '' end
      || ' Moolre ref ' || o.transactionid || '.';
    for m in select u.user_id from phase1.admin_users u where u.role = 'master' and u.is_active loop
      perform phase1.push_enqueue('alert', 'moolre_out:' || o.transactionid || ':' || m.user_id, 'Money left Moolre', v_body, '/admin/finance', null, null, m.user_id);
    end loop;
    update phase1.moolre_outflows set alerted_at = now() where transactionid = o.transactionid;
    v_alerts := v_alerts + 1;
  end loop;

  -- 3. Ask again (answers are read on the next run), and ask for the balance so the next alert can say it.
  v_account := phase1.moolre_credentials()->>'account';
  if v_account is not null and not exists (select 1 from phase1.moolre_tx_reads where requested_at > now() - interval '60 seconds') then
    v_id := net.http_post('https://api.moolre.com/open/account/status',
      jsonb_build_object('type', 2, 'accountnumber', v_account, 'status', 1, 'limit', 1000,
        'from', to_char((now() - interval '6 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), '{}'::jsonb,
      jsonb_build_object('Content-Type', 'application/json',
        'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
        'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PRIVATE_KEY')), 20000);
    insert into phase1.moolre_tx_reads (request_id) values (v_id);
    perform phase1.moolre_balance_request();
  end if;
  delete from phase1.moolre_tx_reads where requested_at < now() - interval '3 days';
  return jsonb_build_object('new_outflows', v_new, 'alerted', v_alerts);
end $fn$;
revoke all on function phase1.moolre_watch_run() from public, anon, authenticated;

select cron.schedule('moolre-watch', '*/2 * * * *', $$select phase1.moolre_watch_run()$$);
