import { templateStaffSql } from "./shared.ts";

export function paylineSql(ownerEmail: string) { return `begin;
select pg_advisory_xact_lock(hashtextextended('kikoa.payline.v1',0));
${templateStaffSql(ownerEmail)}
create table if not exists public.payline_invoices (
 id uuid primary key, public_token uuid not null unique default gen_random_uuid(),
 title text not null check(length(title) between 1 and 160),
 amount integer not null check(amount between 500 and 100000000), currency text not null default 'TZS' check(currency='TZS'),
 status text not null default 'open' check(status in ('open','paid','void')),
 created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), paid_at timestamptz
);
create table if not exists public.payline_attempts (
 id uuid primary key, invoice_id uuid not null references public.payline_invoices(id),
 phone text not null, first_name text not null, last_name text not null, email text not null,
 provider_ref text unique, status text not null default 'initiating' check(status in ('initiating','pending','completed','failed')),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
-- A late verified completion must still be recorded after an earlier failure allowed
-- a replacement attempt. Invoice locking prevents new attempts once money is paid.
drop index if exists public.payline_one_active_attempt;
create unique index payline_one_active_attempt on public.payline_attempts(invoice_id) where status in ('initiating','pending');
create index if not exists payline_attempt_invoice on public.payline_attempts(invoice_id,created_at desc);
create table if not exists public.payline_events (
 id text primary key, attempt_id uuid not null references public.payline_attempts(id),
 provider_ref text not null, status text not null, amount integer not null, currency text not null,
 received_at timestamptz not null default now()
);
alter table public.payline_invoices enable row level security;
alter table public.payline_attempts enable row level security;
alter table public.payline_events enable row level security;
revoke all on public.payline_invoices,public.payline_attempts,public.payline_events from public,anon,authenticated;
revoke all(id,public_token,title,amount,currency,status,created_by,created_at,paid_at) on public.payline_invoices from public,anon,authenticated;
revoke all(id,invoice_id,phone,first_name,last_name,email,provider_ref,status,created_at,updated_at) on public.payline_attempts from public,anon,authenticated;
revoke all(id,attempt_id,provider_ref,status,amount,currency,received_at) on public.payline_events from public,anon,authenticated;
do $policies$ begin
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='payline_invoices' and policyname='payline_staff_invoices') then
  create policy payline_staff_invoices on public.payline_invoices for select to authenticated using((select public.kikoa_is_staff()));
 end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='payline_attempts' and policyname='payline_staff_attempts') then
  create policy payline_staff_attempts on public.payline_attempts for select to authenticated using((select public.kikoa_is_staff()));
 end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='payline_events' and policyname='payline_staff_events') then
  create policy payline_staff_events on public.payline_events for select to authenticated using((select public.kikoa_is_staff()));
 end if;
end $policies$;
grant select on public.payline_invoices,public.payline_attempts,public.payline_events to authenticated;

create or replace function public.payline_create_invoice(p_id uuid,p_title text,p_amount integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare invoice public.payline_invoices%rowtype;
begin
 if public.kikoa_is_staff() is not true then raise exception 'Staff access required' using errcode='42501'; end if;
 if p_id is null or p_title is null or length(trim(p_title)) not between 1 and 160 or p_amount is null or p_amount not between 500 and 100000000 then
  raise exception 'Enter a title and an amount from 500 to 100,000,000 TZS' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into invoice from public.payline_invoices where id=p_id;
 if found then
  if invoice.title<>trim(p_title) or invoice.amount<>p_amount or invoice.created_by<>auth.uid() then raise exception 'Invoice request conflicts' using errcode='22023'; end if;
  return to_jsonb(invoice);
 end if;
 insert into public.payline_invoices(id,title,amount,created_by) values(p_id,trim(p_title),p_amount,auth.uid()) returning * into invoice;
 return to_jsonb(invoice);
end; $$;

create or replace function public.payline_void_invoice(p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare invoice public.payline_invoices%rowtype;
begin
 if public.kikoa_is_staff() is not true then raise exception 'Staff access required' using errcode='42501'; end if;
 select * into invoice from public.payline_invoices where id=p_id for update;
 if not found then raise exception 'Invoice not found' using errcode='22023'; end if;
 if invoice.status='paid' or exists(select 1 from public.payline_attempts where invoice_id=p_id and status in ('initiating','pending','completed')) then
  raise exception 'An active or paid invoice cannot be voided' using errcode='22023'; end if;
 update public.payline_invoices set status='void' where id=p_id;return true;
end; $$;

create or replace function public.payline_get_invoice(p_token uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('title',title,'amount',amount,'currency',currency,'status',status,'paid_at',paid_at)
 from public.payline_invoices where public_token=p_token;
$$;
create or replace function public.payline_payment_status(p_token uuid,p_request_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('request_id',a.id,'status',a.status,'invoice_status',i.status,'paid_at',i.paid_at)
 from public.payline_attempts a join public.payline_invoices i on i.id=a.invoice_id where i.public_token=p_token and a.id=p_request_id;
$$;

create or replace function public.payline_begin_attempt(p_token uuid,p_request_id uuid,p_phone text,p_first_name text,p_last_name text,p_email text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare invoice public.payline_invoices%rowtype; attempt public.payline_attempts%rowtype;
begin
 if p_request_id is null or p_phone is null or p_phone !~ '^255[67][0-9]{8}$'
  or p_first_name is null or length(trim(p_first_name)) not between 1 and 80 or p_last_name is null or length(trim(p_last_name)) not between 1 and 80
  or p_email is null or length(p_email)>254 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
  raise exception 'Invalid payment details' using errcode='22023'; end if;
 select * into invoice from public.payline_invoices where public_token=p_token for update;
 if not found then raise exception 'Invoice unavailable' using errcode='22023'; end if;
 select * into attempt from public.payline_attempts where id=p_request_id;
 if found then
  if attempt.invoice_id<>invoice.id or attempt.phone<>p_phone or attempt.first_name<>trim(p_first_name) or attempt.last_name<>trim(p_last_name) or attempt.email<>lower(trim(p_email)) then
   raise exception 'Payment request conflicts' using errcode='22023'; end if;
 else
  if invoice.status<>'open' then raise exception 'Invoice is not open' using errcode='22023'; end if;
  if exists(select 1 from public.payline_attempts where invoice_id=invoice.id and status in ('initiating','pending','completed')) then
   raise exception 'This invoice already has an active payment. Check its status before starting another.' using errcode='22023'; end if;
  insert into public.payline_attempts(id,invoice_id,phone,first_name,last_name,email)
   values(p_request_id,invoice.id,p_phone,trim(p_first_name),trim(p_last_name),lower(trim(p_email))) returning * into attempt;
 end if;
 return to_jsonb(attempt)||jsonb_build_object('amount',invoice.amount,'currency',invoice.currency,'title',invoice.title);
end; $$;

create or replace function public.payline_record_provider(p_request_id uuid,p_reference text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare attempt public.payline_attempts%rowtype;
begin
 if p_reference is null or p_reference !~ '^[A-Za-z0-9_-]{1,160}$' then raise exception 'Invalid provider reference'; end if;
 select * into attempt from public.payline_attempts where id=p_request_id for update;
 if not found or (attempt.provider_ref is not null and attempt.provider_ref<>p_reference) then raise exception 'Provider reference conflicts'; end if;
 update public.payline_attempts set provider_ref=p_reference,status=case when status='initiating' then 'pending' else status end,updated_at=now()
 where id=p_request_id returning * into attempt;
 return jsonb_build_object('request_id',attempt.id,'status',attempt.status);
end; $$;

create or replace function public.payline_webhook_attempt(p_request_id uuid,p_reference text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',a.id,'reference',a.provider_ref,'amount',i.amount,'currency',i.currency,'status',a.status)
 from public.payline_attempts a join public.payline_invoices i on i.id=a.invoice_id
 where ((p_request_id is not null and a.id=p_request_id) or (p_request_id is null and a.provider_ref=p_reference))
 and (a.provider_ref is null or a.provider_ref=p_reference);
$$;

create or replace function public.payline_lookup_attempt(p_token uuid,p_request_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',a.id,'reference',a.provider_ref,'amount',i.amount,'currency',i.currency,'status',a.status)
 from public.payline_attempts a join public.payline_invoices i on i.id=a.invoice_id
 where i.public_token=p_token and a.id=p_request_id;
$$;

create or replace function public.payline_reconcile(p_request_id uuid,p_reference text,p_event_id text,p_status text,p_amount integer,p_currency text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare attempt public.payline_attempts%rowtype; invoice public.payline_invoices%rowtype; event public.payline_events%rowtype;
begin
 if p_reference is null or p_reference !~ '^[A-Za-z0-9_-]{1,160}$' or p_event_id is null or length(p_event_id) not between 1 and 200
  or p_status is null or p_status not in ('pending','completed','failed') then raise exception 'Invalid reconciliation'; end if;
 -- Lock the invoice before its attempt in every path, including a webhook racing a retry.
 select i.* into invoice from public.payline_invoices i join public.payline_attempts a on a.invoice_id=i.id where a.id=p_request_id for update of i;
 if not found then raise exception 'Payment unavailable'; end if;
 select * into attempt from public.payline_attempts where id=p_request_id for update;
 if p_amount is distinct from invoice.amount or p_currency is distinct from invoice.currency
  or (attempt.provider_ref is not null and attempt.provider_ref<>p_reference) then raise exception 'Payment verification mismatch'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_event_id,1));
 select * into event from public.payline_events where id=p_event_id;
 if found then
  if event.attempt_id<>p_request_id or event.provider_ref<>p_reference or event.status<>p_status or event.amount<>p_amount or event.currency<>p_currency then raise exception 'Webhook identity conflicts'; end if;
 else
  insert into public.payline_events(id,attempt_id,provider_ref,status,amount,currency) values(p_event_id,p_request_id,p_reference,p_status,p_amount,p_currency);
  -- Paid receipts never regress. A terminal failure also cannot become pending
  -- again after a replacement attempt starts, but a late verified charge is kept.
  -- Multiple completed attempts remain visible for manual duplicate-payment review.
  update public.payline_attempts set provider_ref=p_reference,status=case
    when status='completed' then status
    when status='failed' and p_status='pending' then status
    else p_status end,updated_at=now() where id=p_request_id returning * into attempt;
  if attempt.status='completed' then update public.payline_invoices set status='paid',paid_at=coalesce(paid_at,now()) where id=invoice.id; end if;
 end if;
 return jsonb_build_object('request_id',attempt.id,'status',attempt.status);
end; $$;
create or replace function public.payline_health() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.kikoa_template_owner where singleton)
  and to_regclass('public.payline_invoices') is not null and to_regclass('public.payline_attempts') is not null and to_regclass('public.payline_events') is not null;
$$;
revoke all on function public.payline_create_invoice(uuid,text,integer),public.payline_void_invoice(uuid),public.payline_get_invoice(uuid),public.payline_payment_status(uuid,uuid),
 public.payline_begin_attempt(uuid,uuid,text,text,text,text),public.payline_record_provider(uuid,text),public.payline_webhook_attempt(uuid,text),public.payline_lookup_attempt(uuid,uuid),public.payline_reconcile(uuid,text,text,text,integer,text),public.payline_health() from public,anon,authenticated;
grant execute on function public.payline_create_invoice(uuid,text,integer),public.payline_void_invoice(uuid) to authenticated;
grant execute on function public.payline_get_invoice(uuid),public.payline_payment_status(uuid,uuid) to anon,authenticated;
grant execute on function public.payline_begin_attempt(uuid,uuid,text,text,text,text),public.payline_record_provider(uuid,text),public.payline_webhook_attempt(uuid,text),public.payline_lookup_attempt(uuid,uuid),public.payline_reconcile(uuid,text,text,text,integer,text),public.payline_health() to service_role;
notify pgrst,'reload schema';
commit;
`; }
