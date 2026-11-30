-- Restore the public read views to run with their owner's rights (the Postgres default).
--
-- These views are the public face of private tables. Each one selects only published, safe
-- columns and rows (security_barrier stops filters being bypassed), and anon/authenticated are
-- granted SELECT on the view only, never on the underlying tables. With security_invoker = on
-- (as applied by Supabase's Security Advisor "Security Definer View" fix), Postgres checks the
-- visitor's rights on creator_storefronts, storefront_products and product_reviews instead,
-- which they deliberately don't have, so every public storefront and product page fails with
-- "permission denied" (42501).
--
-- Keep these views owner-rights. Dismiss the Security Advisor warning for them rather than
-- applying its fix.

alter view public.published_storefronts set (security_invoker = false);
alter view public.published_storefront_products set (security_invoker = false);
alter view public.product_review_summaries set (security_invoker = false);
alter view public.published_product_reviews set (security_invoker = false);
alter view public.plan_entitlements set (security_invoker = false);

-- Grants as defined by the original migrations (re-applied in case they were changed too).
grant select on public.published_storefronts to anon, authenticated;
grant select on public.published_storefront_products to anon, authenticated;
grant select on public.product_review_summaries to anon, authenticated, service_role;
grant select on public.published_product_reviews to anon, authenticated, service_role;
grant select on public.plan_entitlements to service_role;
