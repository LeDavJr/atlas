
create table if not exists public.alexa_account_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  encrypted_access_token text not null,
  encrypted_refresh_token text not null,
  access_expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, restaurant_id)
);
create table if not exists public.alexa_oauth_codes (
  code_hash text primary key,
  link_id uuid not null references public.alexa_account_links(id) on delete cascade,
  redirect_uri text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists public.alexa_oauth_tokens (
  token_hash text primary key,
  link_id uuid not null references public.alexa_account_links(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.alexa_account_links enable row level security;
alter table public.alexa_oauth_codes enable row level security;
alter table public.alexa_oauth_tokens enable row level security;
revoke all on public.alexa_account_links, public.alexa_oauth_codes, public.alexa_oauth_tokens from anon, authenticated;
