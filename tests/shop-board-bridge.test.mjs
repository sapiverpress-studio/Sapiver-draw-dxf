import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { workshopStoreFor } from '../netlify/lib/shop-board-storage.mjs';
import { analyseCustomerPhoto } from '../netlify/lib/shop-board-photo.mjs';
import { prepareCustomerBoard, confirmCustomerBoard, shopifyCheckout, acceptShopifyPaid } from '../netlify/lib/shop-board-bridge.mjs';

const shop='synthetic-test.myshopify.com';
const brand={id:'test-brand',shop,finishes:[{id:'coloured',thickness:4}],variants:[{finish:'coloured',width:800,height:600,merchandiseId:'gid://shopify/ProductVariant/123456'}]};
const qa={perimeter_traced:true,dimension_targets_followed:true,all_clear_figures_linked:true,square_markers_classified:true,perimeter_topology_closes:true,unsupported_geometry_present:false};
const extraction={units:'mm',parts:[{id:'p1',label:'Synthetic rectangle',profile:{type:'rectangle',width_mm:800,height_mm:600,width_dimension_id:'d1',height_dimension_id:'d2',corner_radii:[],boundary_segments:[]},features:[]}],dimensions:[{id:'d1',role:'overall',value:800,confidence:'high',target:'p1.profile.width'},{id:'d2',role:'overall',value:600,confidence:'high',target:'p1.profile.height'}],analysis_checks:qa,uncertainties:[]};
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(100)]);
let captures=0,posts=0;const active={id:'synthetic-session',brandId:brand.id};
const input={bytes:png,mime:'image/png',brand,finish:'coloured',quantity:2,session:active,apiKey:'synthetic-test-token',
 quota:{reserve:async ({brandId,maxOutputTokens})=>brandId===brand.id&&maxOutputTokens===5000},
 photoStore:{put:async (ref,bytes,meta)=>{assert.match(ref,/^private-drawings\//);assert.equal(meta.brandId,brand.id);assert.equal(meta.sessionId,active.id);assert.ok(bytes.equals(png));captures++}},
 fetcher:async (url,opt)=>{posts++;assert.equal(url,'https://api.openai.com/v1/responses');const requested=JSON.parse(opt.body);assert.equal(requested.max_output_tokens,5000);assert.equal(requested.text.format.strict,true);return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(extraction)}]}]})}
};
await assert.rejects(analyseCustomerPhoto({...input,quota:{reserve:async()=>false}}),/limit reached/);
await assert.rejects(analyseCustomerPhoto({...input,bytes:Buffer.alloc(60)}),/Upload/);
await assert.rejects(analyseCustomerPhoto({...input,session:{...active,brandId:'different'}}),/not configured/);
assert.equal(posts,0);
const reviewed=await analyseCustomerPhoto(input);
assert.equal(captures,1);assert.equal(posts,1);assert.equal(reviewed.route,'confirm');
const temp={extraction,photoRef:reviewed.spec.photoRef,brand,finish:'coloured',quantity:2};
assert.equal(prepareCustomerBoard({...temp,extraction:{...extraction,uncertainties:['unreadable']}}).route,'hold');
assert.equal(prepareCustomerBoard({...temp,extraction:{...extraction,dimensions:extraction.dimensions.slice(0,1)}}).route,'hold');
assert.equal(prepareCustomerBoard({...temp,extraction:{...extraction,parts:[{...extraction.parts[0],features:[{id:'hole',type:'circular_hole'}]}]}}).route,'hold');
const m=new Map();const approvalStore={insert:async x=>m.set(x.id,x),get:async x=>m.get(x)};
const p={reviewed,revision:reviewed.revision,brand,approvalStore};
await assert.rejects(confirmCustomerBoard({...p,accepted:false}),/confirm/);
await assert.rejects(confirmCustomerBoard({...p,accepted:true,reviewed:{...reviewed,spec:{...reviewed.spec,width:801}}}),/current revision/);
const approval=await confirmCustomerBoard({...p,accepted:true});
assert.equal(approval.route,'checkout');assert.equal(approval.workshopReleased,false);
const custom=prepareCustomerBoard({...temp,requestedHex:'#1A4442',ncsSuggestion:'S 5540-B30G'});
assert.equal((await confirmCustomerBoard({...p,reviewed:custom,revision:custom.revision,accepted:true})).route,'quote');
await assert.rejects(shopifyCheckout({approvalId:approval.id,approvalStore,shop:'other.myshopify.com',storefrontToken:'test'}),/No current/);
const result=await shopifyCheckout({approvalId:approval.id,approvalStore,shop,storefrontToken:'test',fetcher:async (u,opt)=>{
 assert.equal(u,`https://${shop}/api/2026-10/graphql.json`);
 const line=JSON.parse(opt.body).variables.input.lines[0];assert.equal(line.merchandiseId,approval.merchandiseId);
 assert.equal(line.quantity,2);assert.ok(!opt.body.includes(reviewed.spec.photoRef));assert.ok(!opt.body.includes('15000'));
 return Response.json({data:{cartCreate:{cart:{checkoutUrl:`https://${shop}/checkouts/test`},userErrors:[]}}});
}});
assert.ok(result.checkoutUrl.includes('/checkouts/test'));
const paid={admin_graphql_api_id:'gid://shopify/Order/1',financial_status:'paid',line_items:[{admin_graphql_api_id:'gid://shopify/LineItem/2',variant_id:123456,quantity:2,properties:[{name:'Drawing Desk reference',value:approval.id},{name:'Specification revision',value:approval.revision}]}]};
const jobs=new Map();const workshopStore={insertIfAbsent:async (key,value)=>{if(!jobs.has(key))jobs.set(key,value);return jobs.get(key)}};
function incoming(order,secret='test-signed-webhook'){
 const raw=Buffer.from(JSON.stringify(order));
 return {raw,headers:new Headers({'x-shopify-hmac-sha256':createHmac('sha256',secret).update(raw).digest('base64'),'x-shopify-shop-domain':shop,'x-shopify-topic':'orders/paid'}),shop,webhookSecret:'test-signed-webhook',approvalStore,workshopStore};
}
await assert.rejects(acceptShopifyPaid(incoming(paid,'wrong')),/Unverified/);
await assert.rejects(acceptShopifyPaid(incoming({...paid,financial_status:'pending'})),/No current paid/);
const altered=structuredClone(paid);altered.line_items[0].quantity=3;
await assert.rejects(acceptShopifyPaid(incoming(altered)),/does not match/);
assert.equal(jobs.size,0);
const [draft]=await acceptShopifyPaid(incoming(paid));
await acceptShopifyPaid(incoming(paid));
assert.equal(jobs.size,1);assert.equal(draft.status,'draft');assert.equal(draft.customerConfirmed,false);assert.deepEqual(draft.dxfFiles,[]);
assert.ok(draft.proposedDrawing.dimensions.every(d=>!d.confirmed));
const storage=new Map();
const blobs={
 get:async k=>storage.get(k)??null,
 setJSON:async(k,v,opt)=>{if(opt.onlyIfNew&&storage.has(k))return {modified:false};storage.set(k,structuredClone(v));return {modified:true};}
};
const realStore=workshopStoreFor(blobs);
const [persisted]=await acceptShopifyPaid({...incoming(paid),workshopStore:realStore});
const head='heads/'+persisted.id+'.json';
assert.equal(storage.get(head).sources.length,1);
assert.equal(storage.get(head).sources[0].glassThicknessMm,4);
assert.equal(storage.get(head).sources[0].toughened,null);
assert.equal(storage.get(head).sources[0].dimensions[0].confirmed,false);
storage.get(head).status='locked';
await acceptShopifyPaid({...incoming(paid),workshopStore:realStore});
assert.equal(storage.get(head).status,'locked','Replay cannot overwrite the existing workshop job.');
console.log('Pass: private upload → shared drawing analysis schema → signed revision → Shopify cart → authenticated paid webhook → one unapproved Drawing Desk draft.');
