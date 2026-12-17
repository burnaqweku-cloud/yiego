-- Pin adverts to the top of Admin → Promotions → Adverts (owner, 17 Dec 2026: "pin some advert to the top ... I want to
-- be checking how [it converts], if it's good or not"). promotion_adverts.pinned_at; admin_promo_tracking returns it with
-- every advert; the page shows pinned ones first (newest pin on top) with a visitor funnel.
alter table phase1.promotion_adverts add column if not exists pinned_at timestamptz;

create or replace function phase1.admin_promo_advert_pin(p_id uuid, p_pinned boolean)
returns boolean language plpgsql security definer set search_path to '' as $$
begin
  if coalesce(phase1.admin_role(auth.uid()), '') not in ('admin', 'master') then raise exception 'admin_required'; end if;
  update phase1.promotion_adverts set pinned_at = case when coalesce(p_pinned, true) then coalesce(pinned_at, now()) end where id = p_id;
  if not found then raise exception 'advert_not_found'; end if;
  return true;
end $$;
revoke execute on function phase1.admin_promo_advert_pin(uuid, boolean) from public, anon;
grant execute on function phase1.admin_promo_advert_pin(uuid, boolean) to authenticated;

-- admin_promo_tracking: the adverts list carries pinned_at (one column added to its "adv" step; nothing else changes).
do $$
declare d text := pg_get_functiondef('phase1.admin_promo_tracking(date,date,uuid)'::regprocedure);
  old text := 'select a.id, a.name, a.place, a.source, a.campaign, a.cost, a.note, a.created_at, a.ended_at,';
begin
  if position('a.pinned_at' in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'admin_promo_tracking changed: adv step not found'; end if;
  execute replace(d, old, 'select a.id, a.name, a.place, a.source, a.campaign, a.cost, a.note, a.created_at, a.ended_at, a.pinned_at,');
end $$;

-- The owner's first pin: the WhatsApp advert (wa7dec) that Mr Larbi posts from 17 Dec.
update phase1.promotion_adverts set pinned_at = coalesce(pinned_at, now()) where lower(campaign) = 'wa7dec';
