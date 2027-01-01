ALTER TABLE public.alexa_account_links
  ADD COLUMN IF NOT EXISTS refresh_token_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS alexa_account_links_refresh_token_hash_uidx
  ON public.alexa_account_links (refresh_token_hash)
  WHERE refresh_token_hash IS NOT NULL;
