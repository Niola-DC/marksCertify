-- AbSTopiq connector, week 1: partners, per-school credentials, school
-- suspension, per-school Cert ID prefixes, approved teachers and a record
-- of who issued each certificate.
--
-- Every change is additive. Institutions that sign up directly keep
-- partner_id null, status 'active', cert_prefix null, so the dashboard,
-- plan limits and MC- Cert IDs behave exactly as before.

-- ── partners — a platform (AbSTopiq) that provisions schools ──
-- Only a SHA-256 hash of the partner secret is stored. Create a partner
-- with scripts/create_partner.mjs, which prints the secret once.
create table if not exists partners (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null,
  secret_hash text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ── institutions: partner link, suspension, Cert ID prefix ──
alter table institutions
  add column if not exists partner_id uuid references partners(id),
  add column if not exists partner_school_ref text,
  add column if not exists status text not null default 'active'
    check (status in ('active', 'suspended')),
  add column if not exists suspended_at timestamptz,
  add column if not exists cert_prefix text
    check (cert_prefix is null or (cert_prefix ~ '^[A-Z]{2,6}$' and cert_prefix <> 'MC'));

-- One institution per partner school; one school per prefix.
create unique index if not exists idx_institutions_partner_school
  on institutions(partner_id, partner_school_ref) where partner_id is not null;
create unique index if not exists idx_institutions_cert_prefix
  on institutions(cert_prefix) where cert_prefix is not null;

-- ── school_credentials — what AbSTopiq sends on a school's behalf ──
-- Hash only; the plain credential is returned once at provisioning or
-- rotation. key_hint (last 4 chars) lets people tell keys apart.
create table if not exists school_credentials (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  partner_id uuid not null references partners(id),
  key_hash text not null unique,
  key_hint text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index if not exists idx_school_credentials_institution on school_credentials(institution_id);

-- ── school_members — partner users allowed to act for a school ──
-- partner_user_ref is the partner's own user ID (AbSTopiq user ID).
-- Only status 'approved' may issue, revoke or send. Unknown users who
-- call in are recorded as 'pending' for the school admin to approve.
create table if not exists school_members (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  partner_user_ref text not null,
  name text,
  email text,
  role text not null default 'teacher' check (role in ('admin', 'teacher')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'removed')),
  approved_by uuid references school_members(id),
  approved_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (institution_id, partner_user_ref)
);

-- ── certificates: who issued it ──
-- Dashboard issues set issued_by_user_id (Supabase Auth user); partner
-- issues set issued_by_member_id. Older rows keep both null.
alter table certificates
  add column if not exists issued_by_user_id uuid references auth.users(id) on delete set null,
  add column if not exists issued_by_member_id uuid references school_members(id) on delete set null;

-- ── Cert IDs with a school prefix: KC-2026-00042 ──
-- Shares cert_id_seq with generate_cert_id() so every Cert ID stays
-- unique across prefixes and the MC- series.
create or replace function generate_school_cert_id(p_prefix text)
returns text
language plpgsql
as $$
declare
  next_val bigint;
begin
  if p_prefix is null or p_prefix !~ '^[A-Z]{2,6}$' then
    raise exception 'invalid cert prefix: %', p_prefix;
  end if;
  next_val := nextval('cert_id_seq');
  return p_prefix || '-' || to_char(current_date, 'YYYY') || '-' || lpad(next_val::text, 5, '0');
end;
$$;

-- No direct client access to the new tables; all access is through the
-- service-role key in API routes.
alter table partners enable row level security;
alter table school_credentials enable row level security;
alter table school_members enable row level security;
