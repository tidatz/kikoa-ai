-- Top-ups are payments in their own right; they do not purchase a subscription plan.
ALTER TABLE "payments" ALTER COLUMN "plan_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "coin_quantity" integer;
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purchase_shape" CHECK (
  (
    "purpose" = 'coin_topup' AND "plan_id" IS NULL AND "coin_quantity" IS NOT NULL
    AND "coin_quantity" BETWEEN 1 AND 1000 AND "amount" > 0
    AND "provider" = 'snippe' AND "method" = 'checkout' AND "currency" = 'TZS'
  )
  OR (
    "purpose" <> 'coin_topup' AND "plan_id" IS NOT NULL AND "coin_quantity" IS NULL
  )
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kikoa_keep_topup_terms() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.purpose = 'coin_topup' OR NEW.purpose = 'coin_topup') AND
     ROW(OLD.user_id, OLD.plan_id, OLD.provider, OLD.method, OLD.purpose,
         OLD.amount, OLD.currency, OLD.coin_quantity, OLD.idempotency_key)
     IS DISTINCT FROM
     ROW(NEW.user_id, NEW.plan_id, NEW.provider, NEW.method, NEW.purpose,
         NEW.amount, NEW.currency, NEW.coin_quantity, NEW.idempotency_key)
  THEN
    RAISE EXCEPTION 'Coin top-up checkout terms are immutable';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER kikoa_payment_topup_terms_immutable
BEFORE UPDATE ON "payments" FOR EACH ROW EXECUTE FUNCTION kikoa_keep_topup_terms();
