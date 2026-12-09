# Board ordering ↔ Drawing Desk bridge

This branch adds server-side components; it is not a live storefront deployment. Simulated Shopify and vision replies are used in the regression test. Do not mount a public analysis route without a genuine tenant-bound customer session, atomic per-shop spend limits, and private upload storage. Drawing Desk's existing authenticated job flow and signed-release checks stay in place.

1. The customer configurator authenticates and rate-limits a shop-bound session. It supplies an approved server-side shop catalogue and calls `analyseCustomerPhoto`. That function sniffs image headers, reserves budget before any model request, saves a private image reference, and uses the Drawing Desk model prompt, schema, links and compiler.
2. The first supported priced case is one dimensioned rectangular board. Missing measurements, holes/cut-outs and unsupported or uncertain shapes are held. The configurator must serve a fresh preview and link its review record to the same shop/session. Post a specific approved revision, not editable prices or dimensions from the browser.
3. `confirmCustomerBoard` records the explicitly accepted and timestamped specification. Standard configured sizes use a Shopify-issued hosted checkout URL; bespoke Hex/NCS or no approved variant takes the quote path. The Shopify cart line contains only the opaque approval ID and revision, not the source image URL or a client-calculated price.
4. Subscribe a merchant-approved app to `orders/paid` once a development-store round trip has passed. The `shopify-paid-board` function checks the raw-body HMAC and configured shop, reconciles the paid variant and count against the private approval, and creates a normal but unapproved Drawing Desk draft without replacing a previously reviewed job. The geometry is proposed, not signed by a staff member or released to manufacture. The original attached image is a private reference; the production viewer still needs authorized access to display it.
5. An online customer confirmation is not the workshop’s signed release. Keep the existing mechanism for signed proof and DXF release.

## Needed before enabling

- Approved Shopify test shop, Storefront API credentials and variant IDs, plus a merchant-approved paid-order webhook secret. No existing production checkout actions are required for staging.
- Deploy a tenant-bound storefront server route and the paid-order route, with both using the same private approval store. Set `SIMPLY_GLASS_SHOP_DOMAIN`, `SIMPLY_GLASS_BRAND_ID`, and `SIMPLY_GLASS_WEBHOOK_SECRET` only as server secrets. Keep the analysis key server-side. Wire the customer UI and its private reference viewer; don't point the protected demo or customer storefront at the original sign-in cookie.
- Test a supported drawing to hosted checkout, test payment, confirm a single workshop draft, repeat the delivery, and repeat with missing or altered details. Add order-edit, cancellation and refund reconciliation before live rollout. Then install an approved link/app block in the original Shopify theme.
- Use an approved NCS source before automatic lookup or public launch. The bridge records the customer Hex and suggested NCS separately and routes a bespoke match to review.

Run `node tests/shop-board-bridge.test.mjs` for the synthetic end-to-end integration check. No customer accounts, paid calls, live orders or real job changes.
