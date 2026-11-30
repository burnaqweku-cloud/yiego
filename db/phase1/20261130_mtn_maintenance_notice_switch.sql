-- Admin → Operations → Status: the special MTN portal-maintenance banner, WhatsApp invitation and shop panels.
-- This is deliberately separate from network availability: switching this notice off never resumes MTN purchases.
-- Missing settings and older servers default to On, preserving the notice already published.

create or replace function phase1.public_mtn_maintenance_enabled() returns boolean
language sql stable security definer set search_path to 'phase1', 'public' as $$
  select coalesce((select (s.value->>'enabled')::boolean from phase1.site_settings s where s.key = 'mtn_maintenance_notice'), true);
$$;

create or replace function phase1.admin_mtn_maintenance_rule() returns jsonb
language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  return coalesce((select jsonb_build_object('enabled', coalesce((s.value->>'enabled')::boolean, true), 'updated_at', s.updated_at,
            'updated_by', (select coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), u.email) from auth.users u where u.id = s.updated_by))
          from phase1.site_settings s where s.key = 'mtn_maintenance_notice'), jsonb_build_object('enabled', true, 'updated_at', null, 'updated_by', null));
end $$;

create or replace function phase1.admin_set_mtn_maintenance_rule(p_enabled boolean) returns void
language plpgsql security definer set search_path to 'phase1', 'public' as $$
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'admin_required'; end if;
  insert into phase1.site_settings (key, value, updated_by) values ('mtn_maintenance_notice', jsonb_build_object('enabled', coalesce(p_enabled, true)), auth.uid())
  on conflict (key) do update set value = jsonb_build_object('enabled', coalesce(p_enabled, true)), updated_at = now(), updated_by = auth.uid();
end $$;

revoke all on function phase1.public_mtn_maintenance_enabled() from public;
grant execute on function phase1.public_mtn_maintenance_enabled() to anon, authenticated, service_role;
revoke all on function phase1.admin_mtn_maintenance_rule() from public, anon;
revoke all on function phase1.admin_set_mtn_maintenance_rule(boolean) from public, anon;
grant execute on function phase1.admin_mtn_maintenance_rule() to authenticated, service_role;
grant execute on function phase1.admin_set_mtn_maintenance_rule(boolean) to authenticated, service_role;
