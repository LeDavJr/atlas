create table if not exists public.atlas_intelligence_usage (
 id bigint generated always as identity primary key,
 restaurant_id uuid not null references public.restaurants(id) on delete cascade,
 user_id uuid references auth.users(id) on delete set null,
 provider text not null check (provider in ('atlas','restaurant')),
 model text not null,
 input_tokens integer not null default 0 check (input_tokens >= 0),
 output_tokens integer not null default 0 check (output_tokens >= 0),
 total_tokens integer not null default 0 check (total_tokens >= 0),
 created_at timestamptz not null default now()
);
create index if not exists atlas_intelligence_usage_restaurant_created_idx on public.atlas_intelligence_usage (restaurant_id, created_at desc);
alter table public.atlas_intelligence_usage enable row level security;
drop policy if exists "Owners can read Alia usage" on public.atlas_intelligence_usage;
create policy "Owners can read Alia usage" on public.atlas_intelligence_usage for select to authenticated using (
 exists (select 1 from public.restaurant_members rm where rm.restaurant_id = atlas_intelligence_usage.restaurant_id and rm.user_id = auth.uid() and rm.status = 'active' and rm.roles @> array['owner']::text[])
);
revoke all on public.atlas_intelligence_usage from anon, authenticated;
grant select on public.atlas_intelligence_usage to authenticated;
grant usage, select on sequence public.atlas_intelligence_usage_id_seq to service_role;
grant insert, select on public.atlas_intelligence_usage to service_role;
