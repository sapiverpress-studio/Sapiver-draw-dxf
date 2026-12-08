import assert from 'node:assert/strict';
import { previewShopifyIntake } from '../tools/shopify-intake-preview.mjs';

const fixture = {
  shop: 'drawing-desk-test.myshopify.com', glassSkus: ['GLASS-CUSTOM'],
  order: {
    id: 'gid://shopify/Order/10001', displayFinancialStatus: 'PAID', cancelledAt: null,
    customer: { email: 'sample@example.invalid' },
    lineItems: { pageInfo: { hasNextPage: false }, nodes: [
      { id: 'gid://shopify/LineItem/101', sku: 'GLASS-CUSTOM', quantity: 3, currentQuantity: 2, customAttributes: [{key:'width',value:'900'}] },
      { id: 'gid://shopify/LineItem/102', sku: 'WALL-FIXINGS', currentQuantity: 6 },
      { id: 'gid://shopify/LineItem/103', sku: 'GLASS-CUSTOM', currentQuantity: 0 },
    ] },
  },
};
const initial = previewShopifyIntake(fixture);
assert.equal(initial.decision,'draft-only');
assert.deepEqual(initial.draft.items,[{lineItemId:'101',sku:'GLASS-CUSTOM',orderedQuantity:2}]);
assert.deepEqual(initial.draft.sources,[]);
assert.equal(initial.draft.customerConfirmed,false);
assert.equal(initial.draft.signedProof,null);
assert.deepEqual(initial.draft.dxfFiles,[]);
assert.doesNotMatch(JSON.stringify(initial),/sample@example|900|WALL-FIXINGS|customAttributes/);
assert.deepEqual(previewShopifyIntake(structuredClone(fixture)),initial);
assert.notEqual(previewShopifyIntake({...fixture,shop:'another-shop.myshopify.com'}).intakeKey,initial.intakeKey);
function changed(fields) { return previewShopifyIntake({...fixture,order:{...fixture.order,...fields}}); }
assert.equal(changed({ cancelledAt:'2026-12-08T12:00:00Z' }).decision,'ignore-cancelled');
assert.equal(changed({ displayFinancialStatus:'PARTIALLY_REFUNDED' }).decision,'hold-not-fully-paid');
assert.equal(changed({ displayFinancialStatus:'PENDING' }).decision,'hold-not-fully-paid');
assert.equal(changed({ lineItems:{pageInfo:{hasNextPage:false},nodes:[]} }).decision,'ignore-no-eligible-items');
assert.throws(()=>changed({lineItems:{...fixture.order.lineItems,pageInfo:{hasNextPage:true}}}),/every order line/);
assert.throws(()=>changed({lineItems:{...fixture.order.lineItems,nodes:Array(2).fill(fixture.order.lineItems.nodes[0])}}),/Duplicate line item/);
assert.throws(()=>changed({lineItems:{...fixture.order.lineItems,nodes:[{...fixture.order.lineItems.nodes[0],currentQuantity:-1}]}}),/Invalid current quantity/);
assert.throws(()=>previewShopifyIntake({...fixture,glassSkus:[]}),/allowlist/);
assert.throws(()=>previewShopifyIntake({...fixture,shop:'https://drawing-desk-test.myshopify.com'}),/canonical/);
console.log('Shopify synthetic intake: passed paid, incomplete, duplicate, cancelled, SKU and privacy checks.');
