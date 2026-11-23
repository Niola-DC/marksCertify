-- AbSTopiq connector, week 2: usage ledger for partner invoicing,
-- idempotent certificate issuing, and webhooks.
--
-- Additive. Direct schools gain ledger rows too (partner_id null), which
-- nothing bills yet; their monthly caps are unchanged.

-- ── usage_ledger — one row per billable thing ────────────────
-- Never updated or deleted by the app. A certificate row is written by
-- a trigger in the same transaction as the certificate itself, so a
-- certificate can't exist without its charge or be charged twice.
create table if not exists usage_ledger (
  id bigserial primary key,
  institution_id uuid not null references institutions(id) on delete cascade,
  partner_id uuid references partners(id),
  kind text not null check (kind in ('certificate', 'whatsapp')),
  quantity int not null default 1 check (quantity > 0),
  certificate_id uuid references certificates(id) on delete set null,
  member_id uuid references school_members(id) on delete set null,
  user_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists idx_usage_partner_time on usage_ledger(partner_id, created_at);
create index if not exists idx_usage_institution_time on usage_ledger(institution_id, created_at);
create unique index if not exists idx_usage_one_charge_per_cert
  on usage_ledger(certificate_id) where kind = 'certificate';

-- Fill partner_id from the institution, so callers can't get it wrong.
create or replace function usage_ledger_fill_partner()
returns trigger
language plpgsql
as $$
begin
  if new.partner_id is null then
    select partner_id into new.partner_id from institutions where id = new.institution_id;
  end if;
  return new;
end;
$$;
drop trigger if exists usage_ledger_fill_partner on usage_ledger;
create trigger usage_ledger_fill_partner
  before insert on usage_ledger
  for each row execute function usage_ledger_fill_partner();

create or replace function record_certificate_usage()
returns trigger
language plpgsql
as $$
begin
  insert into usage_ledger (institution_id, kind, certificate_id, member_id, user_id)
  values (new.institution_id, 'certificate', new.id, new.issued_by_member_id, new.issued_by_user_id);
  return new;
end;
$$;
drop trigger if exists certificates_record_usage on certificates;
create trigger certificates_record_usage
  after insert on certificates
  for each row execute function record_certificate_usage();

-- Totals per school and kind for one partner and period (usage export).
create or replace function partner_usage(p_partner_id uuid, p_from timestamptz, p_to timestamptz)
returns table (institution_id uuid, kind text, total bigint)
language sql
stable
as $$
  select institution_id, kind, sum(quantity)::bigint
  from usage_ledger
  where partner_id = p_partner_id and created_at >= p_from and created_at < p_to
  group by institution_id, kind
$$;

-- ── Idempotent issuing ────────────────────────────────────────
-- A retried POST /api/v1/certificates with the same Idempotency-Key
-- returns the first certificate instead of issuing (and billing) again.
alter table certificates add column if not exists idempotency_key text;
create unique index if not exists idx_certificates_idempotency
  on certificates(institution_id, idempotency_key) where idempotency_key is not null;

-- ── Webhooks ──────────────────────────────────────────────────
-- webhook_secret signs payloads (HMAC-SHA256), so it is stored as-is;
-- it can't call our API.
alter table partners
  add column if not exists webhook_url text,
  add column if not exists webhook_secret text;

-- Outbox: events are written here first, then delivered with retries.
create table if not exists webhook_events (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references partners(id) on delete cascade,
  institution_id uuid references institutions(id) on delete cascade,
  type text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_status int,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_webhook_events_due
  on webhook_events(next_attempt_at) where status = 'pending';

-- Hands out up to p_limit due events, locking each for 60 seconds so
-- two dispatchers never send the same event at once.
create or replace function claim_webhook_events(p_limit int)
returns setof webhook_events
language sql
as $$
  update webhook_events
  set locked_until = now() + interval '60 seconds'
  where id in (
    select id from webhook_events
    where status = 'pending'
      and next_attempt_at <= now()
      and (locked_until is null or locked_until < now())
    order by next_attempt_at
    limit p_limit
    for update skip locked
  )
  returning *
$$;

alter table usage_ledger enable row level security;
alter table webhook_events enable row level security;
