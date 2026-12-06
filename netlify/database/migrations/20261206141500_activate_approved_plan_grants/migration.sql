-- Set the approved monthly grants at existing prices, without changing features.
-- Do not overwrite a conflicting plan setting from an administrator.
DO $$
DECLARE
  mismatches integer;
BEGIN
  UPDATE subscription_plans AS plan
  SET monthly_credits = target.coins, updated_at = now()
  FROM (VALUES ('starter',15000,30), ('pro',50000,100), ('business',80000,160), ('unlimited',150000,300)) AS target(id, price, coins)
  WHERE plan.id = target.id AND plan.price_tzs = target.price
    AND plan.is_active IS TRUE AND plan.monthly_credits IS NULL;

  SELECT count(*) INTO mismatches
  FROM (VALUES ('starter',15000,30), ('pro',50000,100), ('business',80000,160), ('unlimited',150000,300)) AS target(id, price, coins)
  LEFT JOIN subscription_plans AS plan
    ON plan.id = target.id AND plan.price_tzs = target.price AND plan.monthly_credits = target.coins
    AND plan.is_active IS TRUE AND plan.daily_cap IS NULL AND plan.renewal_behavior = 'rollover'
  WHERE plan.id IS NULL;

  IF mismatches <> 0 THEN
    RAISE EXCEPTION 'A paid plan changed before applying its approved monthly grant';
  END IF;
END $$;
