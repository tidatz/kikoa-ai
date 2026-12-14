import { barazaPage, barazaClient } from "../../src/lib/baraza.ts";

export const barazaMigration = `
create table public.baraza_entries (
  id uuid primary key default gen_random_uuid(),
  sender uuid not null references auth.users(id) on delete cascade,
  recipient uuid references auth.users(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  check (recipient is null or recipient <> sender)
);
alter table public.baraza_entries enable row level security;
revoke all on public.baraza_entries from public, anon, authenticated;
grant select, insert (sender, recipient, body) on public.baraza_entries to authenticated;
create policy baraza_read on public.baraza_entries for select to authenticated
  using (recipient is null or sender = (select auth.uid()) or recipient = (select auth.uid()));
create policy baraza_send on public.baraza_entries for insert to authenticated
  with check (sender = (select auth.uid()));
create index baraza_feed on public.baraza_entries (created_at desc, id desc) where recipient is null;
create index baraza_dm on public.baraza_entries (sender, recipient, created_at desc, id desc);
`;

// Keep this separate so existing projects can opt in without altering migration 0001.
export const realtimeMigration = `
do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables)
    and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='baraza_entries')
    and pg_has_role(current_user,(select pubowner from pg_publication where pubname='supabase_realtime'),'USAGE')
  then
    alter publication supabase_realtime add table public.baraza_entries;
  end if;
end $$;
`;

export function barazaFiles(): Record<string,string> {
  return { "index.html": barazaPage(), "baraza.js": barazaClient(), "supabase/migrations/0001_baraza.sql": barazaMigration, "supabase/migrations/0002_realtime.sql": realtimeMigration };
}
