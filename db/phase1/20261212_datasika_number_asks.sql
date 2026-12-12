-- When each held number was last asked about at DataSika, answered or not (12 Dec 2026). The sweep asks the
-- least recently asked numbers first; without this, a number DataSika never answers kept its place at the front
-- of every run and numbers behind it could wait forever. last_error keeps the reason of the last failed ask.
create table if not exists phase1.datasika_number_asks (
  msisdn text primary key check (msisdn ~ '^0[0-9]{9}$'),
  asked_at timestamptz not null default now(),
  last_error text
);
alter table phase1.datasika_number_asks enable row level security;
create policy datasika_number_asks_admin_read on phase1.datasika_number_asks for select using (phase1.caller_is_admin());
revoke all on phase1.datasika_number_asks from anon, authenticated;
grant select on phase1.datasika_number_asks to authenticated;
grant all on phase1.datasika_number_asks to service_role;
