-- Customer accounts for the public ATLAS loyalty portal.
-- Passwords remain exclusively in Supabase Auth; this table only links identities to loyalty records.
create table if not exists public.atlas_loyalty_accounts (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.atlas_brands(id) on delete cascade,
  customer_id uuid not null references public.atlas_loyalty_customers(id) on delete cascade,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, customer_id),
  unique (brand_id, auth_user_id)
);
create index if not exists atlas_loyalty_accounts_auth_user_idx
  on public.atlas_loyalty_accounts(auth_user_id);
create unique index if not exists atlas_loyalty_customers_brand_email_unique
  on public.atlas_loyalty_customers(brand_id, lower(email))
  where email is not null and deleted_at is null;
alter table public.atlas_loyalty_accounts enable row level security;
revoke all on public.atlas_loyalty_accounts from public, anon, authenticated;
