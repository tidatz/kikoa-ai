-- AI usage is limited by the account balance, not by per-day or per-month spending caps.
-- Keep monthly grants, plan prices and all non-coin entitlements intact.
UPDATE subscription_plans
SET daily_cap = NULL, renewal_behavior = 'rollover', updated_at = now()
WHERE daily_cap IS NOT NULL OR renewal_behavior <> 'rollover';
