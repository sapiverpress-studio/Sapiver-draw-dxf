// Local preview only. This tool does not contact Shopify or save/release a job.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function numericGid(id, kind) {
  const match = typeof id === 'string' && id.match(new RegExp(`^gid://shopify/${kind}/([1-9][0-9]{0,29})$`));
  if (!match) throw new Error(`Invalid Shopify ${kind} ID.`);
  return match[1];
}
function allowedSkus(skus) {
  if (!Array.isArray(skus) || !skus.length || skus.some(sku => typeof sku !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(sku))) {
    throw new Error('An explicit allowlist of eligible glass SKUs is required.');
  }
  return new Set(skus);
}

export function previewShopifyIntake({ shop, order, glassSkus } = {}) {
  if (typeof shop !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop)) {
    throw new Error('Use the configured canonical myshopify.com shop domain.');
  }
  const allow = allowedSkus(glassSkus);
  const orderId = numericGid(order?.id, 'Order');
  const stableKey = 'shopify-' + createHash('sha256').update(`${shop}/${orderId}`).digest('hex').slice(0, 32);
  if (order.cancelledAt) return { intakeKey: stableKey, decision: 'ignore-cancelled' };
  if (order.displayFinancialStatus !== 'PAID') return { intakeKey: stableKey, decision: 'hold-not-fully-paid' };
  if (order.lineItems?.pageInfo?.hasNextPage !== false || !Array.isArray(order.lineItems.nodes)) {
    throw new Error('Need every order line before suggesting a draft.');
  }
  const items = [];
  const seen = new Set();
  for (const line of order.lineItems.nodes) {
    if (!allow.has(line?.sku)) continue;
    const id = numericGid(line.id, 'LineItem');
    if (seen.has(id)) throw new Error('Duplicate line item; reload the full order.');
    seen.add(id);
    if (!Number.isSafeInteger(line.currentQuantity) || line.currentQuantity < 0) throw new Error('Invalid current quantity on an eligible line.');
    if (line.currentQuantity === 0) continue;
    items.push({ lineItemId: id, sku: line.sku, orderedQuantity: line.currentQuantity });
  }
  if (!items.length) return { intakeKey: stableKey, decision: 'ignore-no-eligible-items' };
  // Copy only data needed for intake. No names, addresses, emails, order notes,
  // custom properties, remote drawing URLs or inferred fabrication measurements.
  return {
    intakeKey: stableKey, decision: 'draft-only',
    draft: {
      jobRef: `Shopify ${orderId}`, status: 'draft',
      sourceOrder: { channel: 'shopify', shop, orderId },
      items, sources: [],
      customerConfirmed: false, confirmationPdf: null, signedProof: null, dxfFiles: [],
      holdReason: 'Attach the drawing and confirm dimensions and panel counts in Drawing Desk.',
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node tools/shopify-intake-preview.mjs <synthetic-order.json>');
    const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(previewShopifyIntake(input), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
