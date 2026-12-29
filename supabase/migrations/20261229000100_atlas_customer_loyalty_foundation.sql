-- ATLAS customer loyalty foundation
create table if not exists public.atlas_brands (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(btrim(name)) between 1 and 120),
 created_by uuid not null references auth.users(id) on delete restrict,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.atlas_brand_restaurants (
 brand_id uuid not null references public.atlas_brands(id) on delete cascade,
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 created_at timestamptz not null default now(), primary key(brand_id,restaurant_id), unique(restaurant_id)
);
create table if not exists public.atlas_loyalty_customers (
 id uuid primary key default gen_random_uuid(), brand_id uuid not null references public.atlas_brands(id) on delete restrict,
 first_name text not null default '', last_name text not null default '', phone text not null, phone_normalized text not null,
 email text, birth_date date, qr_token_hash text not null unique, preferences jsonb not null default '{}'::jsonb,
 consent_loyalty boolean not null default false, consent_marketing boolean not null default false,
 activated_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz,
 unique(brand_id,phone_normalized), check(length(phone_normalized) between 8 and 16)
);
create table if not exists public.atlas_loyalty_settings (
 restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
 points_per_euro numeric(8,4) not null default 1 check(points_per_euro>0 and points_per_euro<=100),
 reward_tiers jsonb not null default '[{"points":100,"reward_cents":500}]'::jsonb,
 points_expire boolean not null default false check(points_expire=false),
 birthday_enabled boolean not null default true,
 birthday_discount_percent numeric(5,2) not null default 15 check(birthday_discount_percent between 0 and 100),
 birthday_validity text not null default 'until_next_birthday' check(birthday_validity='until_next_birthday'),
 allow_birthday_reward_stack boolean not null default false, allow_points_reward_stack boolean not null default false,
 updated_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now()
);
create table if not exists public.atlas_loyalty_ledger (
 id uuid primary key default gen_random_uuid(), brand_id uuid not null references public.atlas_brands(id) on delete restrict,
 customer_id uuid not null references public.atlas_loyalty_customers(id) on delete restrict,
 restaurant_id uuid not null references public.restaurants(id) on delete restrict,
 entry_type text not null check(entry_type in ('earn','redeem','adjustment','refund_reversal','expiry')),
 points integer not null check(points<>0), source_payment_id text, source_payment_part text,
 amount_cents integer not null default 0, description text not null default '',
 created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
 unique(restaurant_id,source_payment_id,source_payment_part,entry_type)
);
create table if not exists public.atlas_loyalty_rewards (
 id uuid primary key default gen_random_uuid(), brand_id uuid not null references public.atlas_brands(id) on delete restrict,
 customer_id uuid not null references public.atlas_loyalty_customers(id) on delete restrict,
 restaurant_id uuid not null references public.restaurants(id) on delete restrict,
 reward_points integer not null check(reward_points>0), reward_cents integer not null check(reward_cents>0),
 status text not null default 'available' check(status in ('available','redeemed','cancelled')),
 issued_at timestamptz not null default now(), redeemed_at timestamptz, redeemed_payment_id text, created_at timestamptz not null default now()
);
create table if not exists public.atlas_loyalty_birthday_vouchers (
 id uuid primary key default gen_random_uuid(), brand_id uuid not null references public.atlas_brands(id) on delete restrict,
 customer_id uuid not null references public.atlas_loyalty_customers(id) on delete restrict,
 restaurant_id uuid not null references public.restaurants(id) on delete restrict, birthday_year integer not null,
 discount_percent numeric(5,2) not null check(discount_percent between 0 and 100),
 valid_from date not null, valid_until date not null,
 status text not null default 'available' check(status in ('available','used','expired','cancelled')),
 used_at timestamptz, used_payment_id text, created_at timestamptz not null default now(),
 unique(customer_id,restaurant_id,birthday_year)
);
create index if not exists atlas_loyalty_customers_phone_idx on public.atlas_loyalty_customers(brand_id,phone_normalized) where deleted_at is null;
create index if not exists atlas_loyalty_ledger_customer_idx on public.atlas_loyalty_ledger(customer_id,created_at desc);
create index if not exists atlas_loyalty_rewards_customer_idx on public.atlas_loyalty_rewards(customer_id,status);
create index if not exists atlas_loyalty_vouchers_customer_idx on public.atlas_loyalty_birthday_vouchers(customer_id,status);
create or replace function public.atlas_loyalty_is_restaurant_member(p_restaurant_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists(select 1 from public.restaurant_members m join public.atlas_brand_restaurants br on br.restaurant_id=m.restaurant_id where m.restaurant_id=p_restaurant_id and m.user_id=(select auth.uid()) and m.status='active') $$;
create or replace function public.atlas_loyalty_can_manage_brand(p_brand_id uuid)
returns boolean language sql stable security invoker set search_path=''
as $$ select exists(select 1 from public.atlas_brand_restaurants br join public.restaurant_members m on m.restaurant_id=br.restaurant_id where br.brand_id=p_brand_id and m.user_id=(select auth.uid()) and m.status='active' and 'owner'=any(m.roles)) $$;
alter table public.atlas_brands enable row level security;
alter table public.atlas_brand_restaurants enable row level security;
alter table public.atlas_loyalty_customers enable row level security;
alter table public.atlas_loyalty_settings enable row level security;
alter table public.atlas_loyalty_ledger enable row level security;
alter table public.atlas_loyalty_rewards enable row level security;
alter table public.atlas_loyalty_birthday_vouchers enable row level security;
revoke all on public.atlas_brands,public.atlas_brand_restaurants,public.atlas_loyalty_customers,public.atlas_loyalty_settings,public.atlas_loyalty_ledger,public.atlas_loyalty_rewards,public.atlas_loyalty_birthday_vouchers from anon,authenticated;
grant select,insert,update on public.atlas_brands to authenticated;
grant select,insert,update,delete on public.atlas_brand_restaurants to authenticated;
grant select,insert,update on public.atlas_loyalty_customers,public.atlas_loyalty_settings to authenticated;
grant select on public.atlas_loyalty_ledger,public.atlas_loyalty_rewards,public.atlas_loyalty_birthday_vouchers to authenticated;
drop policy if exists atlas_brands_select on public.atlas_brands;
create policy atlas_brands_select on public.atlas_brands for select to authenticated using(public.atlas_loyalty_can_manage_brand(id));
drop policy if exists atlas_brands_insert on public.atlas_brands;
create policy atlas_brands_insert on public.atlas_brands for insert to authenticated with check(created_by=(select auth.uid()));
drop policy if exists atlas_brands_update on public.atlas_brands;
create policy atlas_brands_update on public.atlas_brands for update to authenticated using(public.atlas_loyalty_can_manage_brand(id)) with check(public.atlas_loyalty_can_manage_brand(id));
drop policy if exists atlas_brand_restaurants_select on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_select on public.atlas_brand_restaurants for select to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id) or public.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy if exists atlas_brand_restaurants_insert on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_insert on public.atlas_brand_restaurants for insert to authenticated with check(exists(select 1 from public.atlas_brands b where b.id=brand_id and b.created_by=(select auth.uid())) and exists(select 1 from public.restaurant_members m where m.restaurant_id=restaurant_id and m.user_id=(select auth.uid()) and m.status='active' and 'owner'=any(m.roles)));
drop policy if exists atlas_brand_restaurants_delete on public.atlas_brand_restaurants;
create policy atlas_brand_restaurants_delete on public.atlas_brand_restaurants for delete to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_customers_select on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_select on public.atlas_loyalty_customers for select to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_customers_insert on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_insert on public.atlas_loyalty_customers for insert to authenticated with check(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_customers_update on public.atlas_loyalty_customers;
create policy atlas_loyalty_customers_update on public.atlas_loyalty_customers for update to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id)) with check(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_settings_select on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_select on public.atlas_loyalty_settings for select to authenticated using(public.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy if exists atlas_loyalty_settings_insert on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_insert on public.atlas_loyalty_settings for insert to authenticated with check(public.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy if exists atlas_loyalty_settings_update on public.atlas_loyalty_settings;
create policy atlas_loyalty_settings_update on public.atlas_loyalty_settings for update to authenticated using(public.atlas_loyalty_is_restaurant_member(restaurant_id)) with check(public.atlas_loyalty_is_restaurant_member(restaurant_id));
drop policy if exists atlas_loyalty_ledger_select on public.atlas_loyalty_ledger;
create policy atlas_loyalty_ledger_select on public.atlas_loyalty_ledger for select to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_rewards_select on public.atlas_loyalty_rewards;
create policy atlas_loyalty_rewards_select on public.atlas_loyalty_rewards for select to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id));
drop policy if exists atlas_loyalty_vouchers_select on public.atlas_loyalty_birthday_vouchers;
create policy atlas_loyalty_vouchers_select on public.atlas_loyalty_birthday_vouchers for select to authenticated using(public.atlas_loyalty_can_manage_brand(brand_id));
insert into public.atlas_brands(name,created_by) select r.name,r.created_by from public.restaurants r where not exists(select 1 from public.atlas_brand_restaurants br where br.restaurant_id=r.id) on conflict do nothing;
insert into public.atlas_brand_restaurants(brand_id,restaurant_id) select b.id,r.id from public.restaurants r join public.atlas_brands b on b.created_by=r.created_by and b.name=r.name where not exists(select 1 from public.atlas_brand_restaurants br where br.restaurant_id=r.id) on conflict do nothing;
