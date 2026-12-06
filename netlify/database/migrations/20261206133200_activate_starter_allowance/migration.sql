-- Activate the approved Starter allowance. Leave all other plans and pricing unchanged.
-- An unexpected existing configuration must be reviewed, not silently overwritten.
DO $$
BEGIN
  UPDATE subscription_plans
  SET monthly_credits = 30, daily_cap = 6, updated_at = now()
  WHERE id = 'starter'
    AND is_active IS TRUE
    AND price_tzs = 15000
    AND monthly_credits IS NULL
    AND daily_cap IS NULL;

  IF NOT EXISTS (
    SELECT 1 FROM subscription_plans
    WHERE id = 'starter' AND is_active IS TRUE AND price_tzs = 15000
      AND monthly_credits = 30 AND daily_cap = 6
  ) THEN
    RAISE EXCEPTION 'Starter configuration changed before applying approved allowances';
  END IF;
END $$;
