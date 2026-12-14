-- 14 Dec 2026 (owner). The project was paused (unpaid invoice) and could not be restored on the Free plan: the database
-- was 1.1 GB, about 80% logs. cron.job_run_details held every run of every scheduled job since 31 Jul (530 MB) and
-- phase1.supplier_api_logs every supplier call since 13 Aug (345 MB). The organization moved to Pro.
-- One-off cleanup done the same day (data, not repeated by this file): job history older than 3 days removed (kept rows
-- copied, table truncated, rows put back: 530 MB -> 16 MB); 281,340 supplier_api_logs rows removed (non-purchase, older
-- than 14 days, order not open). Scheduled once for 15 Dec 02:07 UTC: VACUUM FULL phase1.supplier_api_logs
-- (jobs shrink-supplier-logs-once / shrink-supplier-logs-tidy, the second unschedules both).
-- The DBH and InstantData status checkers (cron jobs 4 and 8, every minute, ~2,900 calls a day) were paused: every
-- network is delivered by DataSika.

-- Nightly retention (cron 'nightly-log-cleanup', 13 1 * * * UTC = 02:13 Lagos).
create or replace function phase1.cleanup_old_logs()
returns jsonb language plpgsql security definer set search_path to ''
as $$
declare a int; b int;
begin
  delete from cron.job_run_details d
   where d.runid in (select x.runid from cron.job_run_details x where x.start_time < now() - interval '3 days' limit 100000);
  get diagnostics a = row_count;
  delete from phase1.supplier_api_logs l
   where l.id in (
     select x.id from phase1.supplier_api_logs x
      where x.action <> 'purchase' and x.created_at < now() - interval '14 days'
        and not exists (select 1 from phase1.orders o where o.id = x.order_id
                         and o.status::text in ('processing', 'pending_supplier', 'failed_needs_review', 'paid'))
      limit 100000);
  get diagnostics b = row_count;
  return jsonb_build_object('job_history_deleted', a, 'supplier_logs_deleted', b);
end $$;
revoke all on function phase1.cleanup_old_logs() from public, anon, authenticated;
-- select cron.schedule('nightly-log-cleanup', '13 1 * * *', 'select phase1.cleanup_old_logs()');

-- Unused supplier checkers stay off; on again within 10 minutes once the supplier is used (cron 'supplier-checker-switch').
create or replace function phase1.toggle_unused_supplier_checkers()
returns jsonb language plpgsql security definer set search_path to ''
as $$
declare r record; v_used boolean; v_out jsonb := '{}'::jsonb;
begin
  for r in select * from (values ('databundleshub', 'sync-dbh-order-status'), ('instantdatagh', 'sync-instantdata-order-status')) as v(code, job) loop
    select exists (select 1 from phase1.networks n join phase1.suppliers s on s.id in (n.preferred_supplier_id, n.fallback_supplier_id) where s.code = r.code)
        or exists (select 1 from phase1.data_products p join phase1.suppliers s on s.id in (p.forced_supplier_id, p.forced_fallback_supplier_id) where s.code = r.code)
        or exists (select 1 from phase1.orders o join phase1.suppliers s on s.id = o.supplier_id where s.code = r.code
                    and (o.status::text in ('processing', 'pending_supplier')
                         or (o.status::text = 'failed_needs_review' and o.supplier_purchase_id is not null and o.supplier_status in ('failed', 'rejected', 'skipped'))))
      into v_used;
    perform cron.alter_job(j.jobid, active := v_used) from cron.job j where j.jobname = r.job and j.active is distinct from v_used;
    v_out := v_out || jsonb_build_object(r.code, v_used);
  end loop;
  return v_out;
end $$;
revoke all on function phase1.toggle_unused_supplier_checkers() from public, anon, authenticated;
-- select cron.schedule('supplier-checker-switch', '*/10 * * * *', 'select phase1.toggle_unused_supplier_checkers()');