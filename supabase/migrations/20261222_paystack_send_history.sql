-- Admin → Agents → Payments → "Sent by you" → History (22 Dec 2026, owner: "the list is just going to keep going too
-- long ... a history page"). The card shows the latest 3 (admin_paystack_sends(4)); this feeds /admin/agents/payouts/sent:
-- every send from the Paystack balance, newest first, 30 a page (p_before = the last row's created_at), filtered by
-- state (all / paid / failed: failed or reversed), kind (all / supplier_topup / expense / bank: to_bank + to_bank2 /
-- owner_withdrawal) and a search on name, number (digits), reference, Paystack code or note. "month" is a database sum
-- over this Ghana month, never counted from the rows shown. Read-only; any admin.

create or replace function phase1.admin_paystack_send_history(
  p_state text default 'all', p_kind text default 'all', p_search text default null, p_before timestamptz default null, p_limit int default 30)
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_state text := coalesce(p_state, 'all');
  v_kind text := coalesce(p_kind, 'all');
  v_q text := lower(nullif(btrim(coalesce(p_search, '')), ''));
  v_digits text;
  v_rows jsonb;
  v_n int;
  v_from timestamptz := date_trunc('month', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra';
  v_month jsonb;
begin
  if not phase1.caller_is_admin() then raise exception 'not_allowed'; end if;
  if v_state not in ('all', 'paid', 'failed') or v_kind not in ('all', 'supplier_topup', 'expense', 'bank', 'owner_withdrawal') then
    raise exception 'bad_filter';
  end if;
  if v_q is not null and length(v_q) > 80 then v_q := left(v_q, 80); end if;
  v_digits := nullif(regexp_replace(coalesce(v_q, ''), '\D', '', 'g'), '');
  if v_digits is not null and length(v_digits) < 3 then v_digits := null; end if;

  with f as (
    select s.id, s.reference, s.transfer_code, s.momo_number, s.momo_network, s.amount, s.fee, s.purpose, sp.name as supplier_name,
           s.note, s.resolved_name, s.state, s.message, s.created_at, s.updated_at
    from phase1.paystack_sends s left join phase1.suppliers sp on sp.code = s.supplier_code
    where (p_before is null or s.created_at < p_before)
      and (v_state = 'all' or (v_state = 'paid' and s.state = 'success') or (v_state = 'failed' and s.state in ('failed', 'reversed')))
      and (v_kind = 'all' or (v_kind = 'bank' and s.purpose in ('to_bank', 'to_bank2')) or s.purpose = v_kind)
      and (v_q is null
           or position(v_q in lower(coalesce(s.resolved_name, ''))) > 0
           or position(v_q in lower(s.reference)) > 0
           or position(v_q in lower(coalesce(s.transfer_code, ''))) > 0
           or position(v_q in lower(coalesce(s.note, ''))) > 0
           or (v_digits is not null and position(v_digits in s.momo_number) > 0))
    order by s.created_at desc
    limit v_limit + 1)
  select coalesce(jsonb_agg(to_jsonb(r) - 'rn' order by r.created_at desc) filter (where r.rn <= v_limit), '[]'::jsonb), count(*)
    into v_rows, v_n -- one more row than the page asked for means there is an older page
  from (select f.*, row_number() over (order by f.created_at desc) as rn from f) r;

  select jsonb_build_object(
      'paid', coalesce(sum(s.amount) filter (where s.state = 'success'), 0),
      'count', count(*) filter (where s.state = 'success'),
      'charges', coalesce(sum(coalesce(s.fee, 1)) filter (where s.state = 'success'), 0),
      'failed', count(*) filter (where s.state in ('failed', 'reversed')))
    into v_month
  from phase1.paystack_sends s where s.created_at >= v_from;

  return jsonb_build_object('rows', v_rows, 'has_more', v_n > v_limit, 'month', v_month);
end $function$;

revoke all on function phase1.admin_paystack_send_history(text, text, text, timestamptz, int) from public, anon;
grant execute on function phase1.admin_paystack_send_history(text, text, text, timestamptz, int) to authenticated;
