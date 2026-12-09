import { createHash,randomUUID } from 'node:crypto';
import { ANALYSIS_PROMPT,ANALYSIS_SCHEMA,enforceAnalysisChecks,linkExplicitDimensionTargets } from '../functions/_quick-dxf-analysis.mjs';
import { draftDrawing } from '../../dist/drawing.js';

const int=n=>Number.isSafeInteger(n)&&n>0&&n<=5000;
const fileHash=b=>createHash('sha256').update(b).digest('hex');
const hold=(reason,questions=[])=>({status:'hold',reason,questions});

function formatCheck(bytes,type){
 return type==='image/png'&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  ||type==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255
  ||type==='image/webp'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
}

export function customerProposal(raw){
 const a=enforceAnalysisChecks(linkExplicitDimensionTargets(structuredClone(raw)));
 const questions=[...new Set((a?.uncertainties||[]).filter(s=>typeof s==='string'))].slice(0,20);
 if(a?.units!=='mm'||a.parts?.length!==1||a.analysis_checks?.unsupported_geometry_present)
   return hold('This drawing needs an exact, single-board specification before it can be confirmed.',questions);
 const p=a.parts[0];
 if(p.profile?.type!=='rectangle'||p.profile.corner_radii?.length||p.profile.boundary_segments?.length)
   return hold('The outline needs a separate Drawing Desk review. It has not been flattened into a rectangle.',questions);
 const figs=new Map((a.dimensions||[]).map(v=>[v.id,v]));
 function number(id,roles){const d=figs.get(id);return roles.includes(d?.role)&&int(d.value)?d.value:null}
 const width=number(p.profile.width_dimension_id,['overall']),height=number(p.profile.height_dimension_id,['overall']);
 if(!width||!height)return hold('Give both overall sizes in millimetres; the photo is not a scale reference.',questions);
 const config={width,height,shape:'rectangle',notch:null,cuts:[]};
 for(const f of p.features||[]){
  if(f.quantity!==1||f.radius_mm||f.radius_dimension_id)return hold('Repeated or curved cut-outs need workshop geometry review.',questions);
  if(f.type==='edge_notch'){
   if(config.notch)return hold('Multiple edge notches need Drawing Desk review.',questions);
   const edge=f.touching_edge, offsetFig=figs.get(f.offset_dimension_id);
   const span=number(f.width_dimension_id,['size']),depth=number(f.depth_dimension_id,['size']),offset=number(f.offset_dimension_id,['position']);
   const vertical=edge==='left'||edge==='right';
   if(!span||!depth||!offset||!['left','right','bottom','top'].includes(edge)||
      offsetFig?.reference!=='edge'||offsetFig.from_edge!==(vertical?'bottom':'left'))
     return hold('The notch needs explicit span, depth and an unambiguous start measurement.',questions);
   config.shape='notched';config.notch={edge,span,depth,offset};continue;
  }
  if(!['circular_hole','rectangular_cutout'].includes(f.type)||config.cuts.length>=4)return hold('This cut-out needs Drawing Desk review.',questions);
  const xd=figs.get(f.x_dimension_id),yd=figs.get(f.y_dimension_id);
  const x=number(f.x_dimension_id,['position']),y=number(f.y_dimension_id,['position']);
  if(!x||!y||xd.reference!=='centre'||yd.reference!=='centre'||!['left','right'].includes(xd.from_edge)||yd.from_edge!=='bottom')
    return hold('Confirm clear centre measurements for every opening, including the measured edges.',questions);
  if(f.type==='circular_hole'){
   const diameter=number(f.diameter_dimension_id,['diameter']);
   if(!diameter)return hold('The hole diameter is missing or unclear.',questions);
   config.cuts.push({kind:'hole',diameter,x,y,xRef:xd.from_edge});
  }else{
   const w=number(f.width_dimension_id,['size']),h=number(f.height_dimension_id,['size']);
   if(!w||!h)return hold('The opening width and height are not both clear.',questions);
   config.cuts.push({kind:'opening',width:w,height:h,x,y,xRef:xd.from_edge});
  }
 }
 const shape=draftDrawing(config);
 if(shape.error)return hold(shape.error,questions);
 return {status:'review',config,svg:shape.svg,questions,
   needsWorkshopReview:config.shape!=='rectangle'||config.cuts.length>0||questions.length>0||a.production_ready!==true};
}
export function createBoardWorkflow({partition,repo,analyseBytes,authorize,maxBytes=4_000_000,clock=()=>new Date(),variants=[],startCheckout}){
 if(!partition||!repo||!analyseBytes||!authorize)throw TypeError('A private partition, authorization, storage and analysis are required.');
 return {
  async upload({actor,bytes,type}){
   if(!await authorize(actor))throw Error('Not authorised for private drawing analysis.');
   if(!Buffer.isBuffer(bytes)||bytes.length<24||bytes.length>maxBytes||!formatCheck(bytes,type))throw Error('Choose a PNG, JPEG or WebP drawing under 4 MB.');
   const id=randomUUID(),digest=fileHash(bytes);
   const result=await analyseBytes({bytes,type,digest});
   const proposal=customerProposal(result.extraction);
   await repo.putUpload({id,partition,actor,fileSHA256:digest,type,bytes,extraction:result.extraction,proposal,model:result.model,usage:result.usage});
   const {usage,...safe}=result;return {id,model:safe.model,...proposal};
  },
  async approveGeometry({actor,id,spec,checked}){
   if(!await authorize(actor))throw Error('Not authorised for private drawing analysis.');
   if(checked!==true||!/^[-a-f0-9]{36}$/i.test(id||''))throw Error('Review and confirm the current drawing.');
   const record=await repo.getUpload(id);
   if(!record||record.actor!==actor||record.partition!==partition||record.proposal?.status!=='review')throw Error('This drawing needs workshop review before online confirmation.');
   if(!spec||!['rectangle','notched'].includes(spec.shape)||!Array.isArray(spec.cuts)||spec.cuts.length>4)throw Error('Check the board outline and cut-outs.');
   const base={width:spec.width,height:spec.height,shape:spec.shape,
     cuts:spec.cuts.map(c=>({kind:c.kind,diameter:c.diameter,width:c.width,height:c.height,x:c.x,y:c.y,xRef:c.xRef})),
     notch:spec.shape==='notched'?{edge:spec.notch?.edge,span:spec.notch?.span,depth:spec.notch?.depth,offset:spec.notch?.offset}:null};
   const g=draftDrawing(base);if(g.error)throw Error(g.error);
   const canonical=x=>JSON.stringify(x,(_,v)=>v&&!Array.isArray(v)&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
   const ref=randomUUID(),approved={ref,actor,partition,uploadId:id,geometry:base,acceptedAt:clock().toISOString(),
    needsWorkshopReview:record.proposal.needsWorkshopReview||canonical(base)!==canonical(record.proposal.config)};
   await repo.saveDrawingApproval(approved);
   return {ref,svg:g.svg};
  },
  async confirm({actor,drawingRef,finish,hex,ncs,checked}){
   if(!await authorize(actor))throw Error('Not authorised for private drawing analysis.');
   if(checked!==true||!/^[-a-f0-9]{36}$/i.test(drawingRef||''))throw Error('Confirm the current finish and order.');
   const approved=await repo.getDrawingApproval(drawingRef);
   if(!approved||approved.actor!==actor||approved.partition!==partition)throw Error('Confirm the drawing before choosing the finish.');
   const id=approved.uploadId,record=await repo.getUpload(id);
   if(!record||record.actor!==actor||record.partition!==partition)throw Error('The drawing attachment is unavailable.');
   if(!['colour','sandblast'].includes(finish))throw Error('Choose an available finish.');
   const spec={...approved.geometry,finish,hex,ncs};
   const req={width:spec.width,height:spec.height,shape:spec.shape,finish:spec.finish,thickness:spec.finish==='colour'?4:6,
     cuts:spec.cuts.map(c=>({kind:c.kind,diameter:c.diameter,width:c.width,height:c.height,x:c.x,y:c.y,xRef:c.xRef})),
     notch:spec.shape==='notched'?{edge:spec.notch?.edge,span:spec.notch?.span,depth:spec.notch?.depth,offset:spec.notch?.offset}:null,
     hex:spec.finish==='colour'&&spec.hex?String(spec.hex).toUpperCase():null,ncs:spec.finish==='colour'&&spec.ncs?String(spec.ncs).trim().toUpperCase():null};
   if(req.hex&&!/^#[0-9A-F]{6}$/.test(req.hex)||req.ncs&&(!req.hex||!/^S \d{4}-(?:N|[YRGB](?:\d{2}[YRGB])?)$/.test(req.ncs)))throw Error('Check the requested Hex and optional NCS.');
   const output=draftDrawing(req);
   if(output.error)throw Error(output.error);
   const v=variants.find(x=>x.width===req.width&&x.height===req.height&&x.finish===req.finish);
   const bespoke=approved.needsWorkshopReview||req.shape!=='rectangle'||req.cuts.length>0||req.hex||!v;
   const ref=randomUUID(), digest=fileHash(JSON.stringify({id,spec:req,drawingSHA256:record.fileSHA256}));
   const confirmation={ref,partition,actor,drawingRef,uploadId:id,spec:req,digest,drawingSHA256:record.fileSHA256,acceptedAt:clock().toISOString(),release:false,svg:output.svg,status:bespoke?'quote':'checkout'};
   if(!bespoke&&!startCheckout)throw Error('Shopify is not connected. No order was submitted.');
   await repo.saveConfirmation(confirmation);
   if(bespoke)return {status:'quote',ref,spec:req};
   return {status:'checkout',ref,checkoutUrl:await startCheckout({variant:v,confirmation})};
  }
 };
}
export function realDrawingDeskAnalysis({apiKey,limit,fetcher=fetch}){
 return async ({bytes,type,digest})=>{
  if(!apiKey||!await limit(digest))throw Error('The bounded analysis budget is unavailable. No model request was made.');
  const model='gpt-5.6-sol';
  const r=await fetcher('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',signal:AbortSignal.timeout(125000),headers:{'content-type':'application/json',authorization:'Bearer '+apiKey},body:JSON.stringify({
   model,reasoning:{effort:'medium'},max_output_tokens:6000,store:false,
   input:[{role:'user',content:[{type:'input_text',text:ANALYSIS_PROMPT},{type:'input_text',text:'Extract only visible figured dimensions. Drawing is for review, not manufacture.'},{type:'input_image',detail:'high',image_url:'data:'+type+';base64,'+bytes.toString('base64')}]}],
   text:{format:{type:'json_schema',name:'quick_dxf_extraction',description:'Structured proposal of figured fabrication geometry for human review.',strict:true,schema:ANALYSIS_SCHEMA}}
  })});
  if(!r.ok)throw Error('Drawing Desk analysis failed with HTTP '+r.status+'. No retries requested.');
  const a=await r.json();
  const out=a.output?.flatMap(v=>v.content||[]).find(o=>o.type==='output_text');
  if(!out?.text||a.status!=='completed')throw Error('Drawing Desk did not return complete geometry. No order was submitted.');
  return {extraction:JSON.parse(out.text),usage:a.usage,model};
 };
}