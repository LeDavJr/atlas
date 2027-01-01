
create table if not exists public.atlas_intelligence_conversations (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Nouvelle conversation',
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint atlas_intelligence_messages_array check (jsonb_typeof(messages) = 'array'),
  constraint atlas_intelligence_messages_size check (pg_column_size(messages) <= 262144)
);
create index if not exists atlas_intelligence_conversations_owner_updated_idx
  on public.atlas_intelligence_conversations (restaurant_id, user_id, updated_at desc);
alter table public.atlas_intelligence_conversations enable row level security;
grant select, insert, update, delete on public.atlas_intelligence_conversations to authenticated;
drop policy if exists "atlas intelligence owner reads own conversations" on public.atlas_intelligence_conversations;
create policy "atlas intelligence owner reads own conversations"
on public.atlas_intelligence_conversations for select to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.restaurant_members rm
    where rm.restaurant_id = atlas_intelligence_conversations.restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and 'owner' = any(rm.roles)
  )
);
drop policy if exists "atlas intelligence owner creates own conversations" on public.atlas_intelligence_conversations;
create policy "atlas intelligence owner creates own conversations"
on public.atlas_intelligence_conversations for insert to authenticated
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.restaurant_members rm
    where rm.restaurant_id = atlas_intelligence_conversations.restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and 'owner' = any(rm.roles)
  )
);
drop policy if exists "atlas intelligence owner updates own conversations" on public.atlas_intelligence_conversations;
create policy "atlas intelligence owner updates own conversations"
on public.atlas_intelligence_conversations for update to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.restaurant_members rm
    where rm.restaurant_id = atlas_intelligence_conversations.restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and 'owner' = any(rm.roles)
  )
)
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.restaurant_members rm
    where rm.restaurant_id = atlas_intelligence_conversations.restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and 'owner' = any(rm.roles)
  )
);
drop policy if exists "atlas intelligence owner deletes own conversations" on public.atlas_intelligence_conversations;
create policy "atlas intelligence owner deletes own conversations"
on public.atlas_intelligence_conversations for delete to authenticated
using (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.restaurant_members rm
    where rm.restaurant_id = atlas_intelligence_conversations.restaurant_id
      and rm.user_id = (select auth.uid())
      and rm.status = 'active'
      and 'owner' = any(rm.roles)
  )
);
