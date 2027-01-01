create table if not exists public.alexa_oauth_states (
 state_hash text primary key,
 redirect_uri text not null,
 expires_at timestamptz not null,
 created_at timestamptz not null default now()
);
alter table public.alexa_oauth_states enable row level security;
revoke all on public.alexa_oauth_states from anon, authenticated;