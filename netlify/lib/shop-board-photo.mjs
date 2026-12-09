import { createHash, randomUUID } from 'node:crypto';
import { ANALYSIS_PROMPT, ANALYSIS_SCHEMA } from '../functions/_quick-dxf-analysis.mjs';
import { prepareCustomerBoard } from './shop-board-bridge.mjs';

function sniff(bytes,mime) {
  if(mime==='image/png')return bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(mime==='image/jpeg')return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  if(mime==='image/webp')return bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  return false;
}

export async function analyseCustomerPhoto({ bytes, mime, brand, finish, quantity, requestedHex, ncsSuggestion, session, photoStore, quota, apiKey, fetcher=fetch }) {
  // HTTP callers must provide an authenticated, rate-limited shop session.
  if(!session?.id||session.brandId!==brand.id||!apiKey||!quota?.reserve||!photoStore?.put)throw Error('Private intake is not configured for this shop.');
  if(!Buffer.isBuffer(bytes)||bytes.length<24||bytes.length>6_000_000||!sniff(bytes,mime))throw Error('Upload a JPEG, PNG or WebP drawing under 6 MB.');
  if(!brand.finishes?.some(f=>f.id===finish)||!Number.isInteger(quantity)||quantity<1||quantity>100)throw Error('Choose a supported finish and quantity before analysing.');
  if(!await quota.reserve({brandId:brand.id,sessionId:session.id,maxOutputTokens:5000}))throw Error('Analysis limit reached. No model request was made.');
  const photoRef=`private-drawings/${randomUUID()}`;
  const sha256=createHash('sha256').update(bytes).digest('hex');
  await photoStore.put(photoRef,bytes,{brandId:brand.id,sessionId:session.id,mime,sha256});
  const result=await fetcher('https://api.openai.com/v1/responses',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
    headers:{'content-type':'application/json',authorization:`Bearer ${apiKey}`},
    body:JSON.stringify({model:'gpt-5.6-sol',reasoning:{effort:'medium'},max_output_tokens:5000,store:false,
      input:[{role:'user',content:[
        {type:'input_text',text:ANALYSIS_PROMPT+'\nThis is a customer drawing. Only extract figured measurements. Never infer dimensions or missing shape details from a photo.'},
        {type:'input_image',detail:'high',image_url:`data:${mime};base64,${bytes.toString('base64')}`}
      ]}],text:{format:{type:'json_schema',name:'quick_dxf_extraction',strict:true,schema:ANALYSIS_SCHEMA}}
    })
  });
  if(!result.ok)throw Error('The drawing analysis did not finish. No order was created.');
  const payload=await result.json();
  const item=payload.output?.flatMap(o=>o.content||[]).find(c=>c.type==='output_text');
  if(payload.status!=='completed'||!item?.text)return {route:'hold',reason:'The drawing could not be read reliably.'};
  return prepareCustomerBoard({extraction:JSON.parse(item.text),photoRef,brand,finish,quantity,requestedHex,ncsSuggestion});
}
