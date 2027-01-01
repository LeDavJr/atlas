-- Enforce that loyalty records can only reference customers from the same brand.
-- Existing data was checked before applying: no cross-brand references were found.
ALTER TABLE public.atlas_loyalty_customers
  ADD CONSTRAINT atlas_loyalty_customers_brand_id_id_key UNIQUE (brand_id, id);

ALTER TABLE public.atlas_loyalty_ledger
  ADD CONSTRAINT atlas_loyalty_ledger_customer_brand_fkey
  FOREIGN KEY (brand_id, customer_id)
  REFERENCES public.atlas_loyalty_customers (brand_id, id)
  NOT VALID;

ALTER TABLE public.atlas_loyalty_rewards
  ADD CONSTRAINT atlas_loyalty_rewards_customer_brand_fkey
  FOREIGN KEY (brand_id, customer_id)
  REFERENCES public.atlas_loyalty_customers (brand_id, id)
  NOT VALID;

ALTER TABLE public.atlas_loyalty_birthday_vouchers
  ADD CONSTRAINT atlas_loyalty_birthday_customer_brand_fkey
  FOREIGN KEY (brand_id, customer_id)
  REFERENCES public.atlas_loyalty_customers (brand_id, id)
  NOT VALID;

ALTER TABLE public.atlas_loyalty_ledger
  VALIDATE CONSTRAINT atlas_loyalty_ledger_customer_brand_fkey;
ALTER TABLE public.atlas_loyalty_rewards
  VALIDATE CONSTRAINT atlas_loyalty_rewards_customer_brand_fkey;
ALTER TABLE public.atlas_loyalty_birthday_vouchers
  VALIDATE CONSTRAINT atlas_loyalty_birthday_customer_brand_fkey;
