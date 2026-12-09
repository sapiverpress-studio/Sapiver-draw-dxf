// Server-only bridge. Store approvals privately; never publish this as a browser script.
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { compileSourceGeometry } from '../../core/geometry.js';
import { enforceAnalysisChecks, linkExplicitDimensionTargets } from '../functions/_quick-dxf-analysis.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive = n => Number.isSafeInteger(n) && n > 0;
const cleanId = x => typeof x==='string' && /^[a-z0-9_-]{1,70}$/i.test(x);
const goodAsset = x => typeof x==='string' && /^private-drawings\/[a-z0-9/_-]{5,160}$/i.test(x);
const shopDomain = x => typeof x==='string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(x);
const hold = reason => ({route:'hold',reason});

export function prepareCustomerBoard({ extraction, photoRef, brand, finish, quantity, requestedHex=null, ncsSuggestion=null }) {
  if(!goodAsset(photoRef)||!cleanId(brand?.id)||!positive(quantity)||quantity>100)return hold('Select a valid uploaded drawing and quantity.');
  const f=brand.finishes?.find(x=>x.id===finish);
  if(!f||!positive(f.thickness))return hold('Finish is not available.');
  if(requestedHex!=null&&!/^#[\da-f]{6}$/i.test(requestedHex))return hold('Use a six-digit Hex colour.');
  if(ncsSuggestion!=null&&(!requestedHex||!/^S \d{4}-(?:N|[YRGB](?:\d{2}[YRGB])?)$/i.test(ncsSuggestion)))return hold('Check the suggested NCS reference.');
  const checked=enforceAnalysisChecks(linkExplicitDimensionTargets(structuredClone(extraction)));
  if(!checked||checked.analysis_checks?.unsupported_geometry_present)return hold('This drawing needs an exact outline or workshop review.');
  const part=checked.parts?.[0];
  if(checked.units!=='mm'||checked.parts?.length!==1||part?.profile?.type!=='rectangle'||part.features?.length||part.profile.corner_radii?.length)return hold('Only one plain rectangular board can use this ordering path.');
  const figures=new Map((checked.dimensions||[]).map(x=>[x.id,x]));
  const width=figures.get(part.profile.width_dimension_id),height=figures.get(part.profile.height_dimension_id);
  if(![width,height].every(d=>d&&d.role==='overall'&&d.confidence==='high'&&positive(d.value))||width.id===height.id)return hold('Both overall sizes must be clearly written. Do not measure from the photo.');
  // Do not allow table, label or radius omissions to become a regular rectangular order.
  const checks=checked.analysis_checks||{};
  if(!['perimeter_traced','dimension_targets_followed','all_clear_figures_linked','perimeter_topology_closes','square_markers_classified'].every(k=>checks[k]===true)||(checked.uncertainties||[]).length)return hold('The drawing has a question that must be resolved before ordering.');
  const spec={brandId:brand.id,shop:brand.shop,width:width.value,height:height.value,finish:f.id,thickness:f.thickness,quantity,photoRef,requestedHex:requestedHex?.toUpperCase()??null,ncsSuggestion:ncsSuggestion?.toUpperCase()??null};
  const geometry=compileSourceGeometry(toDrawingDeskSource(spec));
  if(!geometry.ok)return hold('The confirmed figure links do not compile into a safe outline.');
  return {route:'confirm',spec,revision:digest(spec)};
}

export function toDrawingDeskSource(spec) {
  const dimensions=[['width',spec.width],['height',spec.height]].map(([id,valueMm])=>({id,valueMm,role:'overall',reference:'size',fromEdge:'unknown',confirmed:true}));
  return {kind:'manual',glassThicknessMm:spec.thickness,analysis:{units:'mm',dimensions:[],parts:[{id:'board',label:'Online order: rectangular board',profile:{type:'rectangle',width_mm:spec.width,height_mm:spec.height,width_dimension_id:'width',height_dimension_id:'height'},features:[]}]},dimensions};
}

export async function confirmCustomerBoard({ reviewed, revision, accepted, brand, approvalStore, now = new Date() }) {
  if(accepted!==true||reviewed?.route!=='confirm'||reviewed.revision!==revision||digest(reviewed.spec)!==revision)throw Error('The customer must confirm the current revision.');
  const spec=reviewed.spec;
  const finish=brand.finishes?.find(x=>x.id===spec.finish);
  if(spec.brandId!==brand.id||spec.shop!==brand.shop||!shopDomain(brand.shop)||finish?.thickness!==spec.thickness)throw Error('Specification or store rules changed. Review again.');
  const variant=brand.variants?.find(v=>v.width===spec.width&&v.height===spec.height&&v.finish===spec.finish);
  const merchandiseId=variant?.merchandiseId;
  const route=spec.requestedHex||!/^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/.test(merchandiseId||'')?'quote':'checkout';
  const approval={id:randomUUID(),revision,spec,customerAcceptedAt:now.toISOString(),route,merchandiseId:route==='checkout'?merchandiseId:null,shop:brand.shop,workshopReleased:false};
  if(!approvalStore?.insert)throw Error('Private approval storage is not configured.');
  await approvalStore.insert(approval);
  return approval;
}

export async function shopifyCheckout({ approvalId, approvalStore, shop, storefrontToken, fetcher=fetch }) {
  const rec=await approvalStore.get(approvalId);
  if(!rec||rec.shop!==shop||!shopDomain(shop)||rec.route!=='checkout'||!rec.customerAcceptedAt||digest(rec.spec)!==rec.revision)throw Error('No current checkout approval for this shop.');
  if(!storefrontToken)throw Error('Shopify test connection is not configured.');
  const query='mutation CartCreate($input: CartInput!){cartCreate(input:$input){cart{checkoutUrl} userErrors{message}}}';
  const attributes=[{key:'Drawing Desk reference',value:rec.id},{key:'Specification revision',value:rec.revision}];
  const response=await fetcher(`https://${shop}/api/2026-10/graphql.json`,{method:'POST',redirect:'error',headers:{'content-type':'application/json','Shopify-Storefront-Private-Token':storefrontToken},body:JSON.stringify({query,variables:{input:{lines:[{merchandiseId:rec.merchandiseId,quantity:rec.spec.quantity,attributes}]}}})});
  if(!response.ok)throw Error('Shopify could not start checkout.');
  const json=await response.json();
  const cart=json.data?.cartCreate;
  if(json.errors?.length||cart?.userErrors?.length||!cart?.cart?.checkoutUrl)throw Error('Shopify could not price this exact variant.');
  const target=new URL(cart.cart.checkoutUrl);
  if(target.protocol!=='https:'||target.username||target.password||![shop,'www.simplyglasswipeboards.co.uk','shops.myshopify.com','checkout.shopify.com','shop.app'].includes(target.hostname))throw Error('Unexpected Shopify checkout URL.');
  return {checkoutUrl:target.href};
}

export async function acceptShopifyPaid({ raw, headers, shop, webhookSecret, approvalStore, workshopStore }) {
  if(!shopDomain(shop)||!webhookSecret||!Buffer.isBuffer(raw)||raw.length>1024*1024)throw Error('Order webhook is not configured.');
  const got=Buffer.from(headers.get('x-shopify-hmac-sha256')||'','base64');
  const expected=createHmac('sha256',webhookSecret).update(raw).digest();
  if(got.length!==expected.length||!timingSafeEqual(got,expected)||headers.get('x-shopify-shop-domain')!==shop||headers.get('x-shopify-topic')!=='orders/paid')throw Error('Unverified Shopify delivery.');
  const order=JSON.parse(raw.toString('utf8'));
  const orderId=String(order.admin_graphql_api_id||'').match(/^gid:\/\/shopify\/Order\/(\d{1,20})$/)?.[1];
  if(!orderId||order.cancelled_at||order.financial_status!=='paid')throw Error('No current paid order.');
  const pending=[];
  for(const line of order.line_items||[]){
    const attr=name=>line.properties?.find(x=>x.name===name)?.value;
    const id=attr('Drawing Desk reference');if(!id)continue;
    const approved=await approvalStore.get(id);
    if(!approved||approved.shop!==shop||approved.route!=='checkout'||attr('Specification revision')!==approved.revision||digest(approved.spec)!==approved.revision||String(line.variant_id)!==approved.merchandiseId.split('/').at(-1)||line.quantity!==approved.spec.quantity)throw Error('Paid line does not match the confirmed drawing.');
    const lineId=String(line.admin_graphql_api_id||'').match(/^gid:\/\/shopify\/LineItem\/(\d{1,20})$/)?.[1];
    if(!lineId)throw Error('Paid line identifier is missing.');
    const key=`shopify:${shop}:${orderId}:${lineId}`;
    // adapter must perform an atomic create-if-absent; must never overwrite a reviewed job.
    const proposedDrawing=toDrawingDeskSource(approved.spec);
    proposedDrawing.dimensions.forEach(d=>{d.confirmed=false;});
    pending.push([key,{id:`web-${digest(key).slice(0,20)}`,jobRef:`Shopify ${orderId} / ${lineId}`,status:'draft',revision:1,customerConfirmed:false,signedProof:null,dxfFiles:[],approvalId:id,shop,photoRef:approved.spec.photoRef,orderedQuantity:approved.spec.quantity,sources:[],proposedDrawing}]);
  }
  const output=[];
  for(const [key,draft] of pending)output.push(await workshopStore.insertIfAbsent(key,draft));
  return output;
}
