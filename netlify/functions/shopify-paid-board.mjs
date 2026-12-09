import { json, store } from './_quick-dxf-store.mjs';
import { acceptShopifyPaid } from '../lib/shop-board-bridge.mjs';
import { approvalStoreFor, workshopStoreFor } from '../lib/shop-board-storage.mjs';

export default async (request, context) => {
  if (request.method !== 'POST') return json({error:'Method not allowed.'},405);
  const env=k=>Netlify.env.get(k);
  const shop=env('SIMPLY_GLASS_SHOP_DOMAIN'), webhookSecret=env('SIMPLY_GLASS_WEBHOOK_SECRET');
  const brandId=env('SIMPLY_GLASS_BRAND_ID');
  if (!shop||!webhookSecret||!/^[a-z0-9_-]{1,70}$/i.test(brandId||'')) return json({error:'Not configured.'},503);
  const size=Number(request.headers.get('content-length'));
  if (size>1_048_576) return json({error:'Order payload too large.'},413);
  const reader=request.body?.getReader();
  const buffers=[];let received=0;
  if(!reader)return json({error:'Missing delivery.'},400);
  while(true){
    const {done,value}=await reader.read();if(done)break;
    received+=value.byteLength;
    if(received>1_048_576){await reader.cancel();return json({error:'Order payload too large.'},413);}
    buffers.push(Buffer.from(value));
  }
  try{
    const blobs=store(context);
    const result=await acceptShopifyPaid({raw:Buffer.concat(buffers),headers:request.headers,shop,webhookSecret,
      approvalStore:approvalStoreFor(blobs,brandId),workshopStore:workshopStoreFor(blobs)});
    return json({ok:true,draftCount:result.length});
  }catch(error){
    if (error.message==='Unverified Shopify delivery.') return json({error:'Unverified delivery.'},401);
    // Do not echo customer or order details. Shopify can retry an unacknowledged delivery.
    return json({error:'Could not reconcile the paid order with its customer-approved specification.'},422);
  }
};
