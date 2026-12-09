import { timingSafeEqual } from 'node:crypto';

const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});

export function createBoardApi({workflow,matchNcs,actorFor}){
 return async request=>{
  const url=new URL(request.url),key=url.pathname.split('/').at(-1);
  if(request.method!=='POST')return json({error:'Method not allowed.'},405);
  if(request.headers.has('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Use the board site to submit this form.'},403);
  const actor=await actorFor(request);if(!actor)return json({error:'This intake is private.'},401);
  try{
   const length=+(request.headers.get('content-length')||0),max=key==='analyse'?4_000_000:20_000;
   if(!Number.isSafeInteger(length)||length<0||length>max)return json({error:'The upload is too large.'},413);
   const raw=await readBounded(request.body,max);
   if(key==='analyse') return json(await workflow.upload({actor,bytes:Buffer.from(raw),type:request.headers.get('content-type')}));
   const data=JSON.parse(Buffer.from(raw).toString('utf8'));
   if(!data||Array.isArray(data)||typeof data!=='object')throw Error('The request format is not valid.');
   if(key==='approve-drawing')return json(await workflow.approveGeometry({...data,actor}));
   if(key==='match')return json({ncs:await matchNcs(data.hex)});
   if(key==='confirm-order'){
     if(data.finish==='colour'&&data.hex){
       const expected=await matchNcs(data.hex);
       if(data.ncs!==expected)throw Error('The colour changed. Match it again before confirming.');
     }
     return json(await workflow.confirm({...data,actor}));
   }
   return json({error:'Unknown order step.'},404);
  }catch(e){return json({error:e instanceof SyntaxError?'The request format was invalid.':String(e.message).slice(0,200)},400)}
 };
}
async function readBounded(stream,max){
 if(!stream)return new Uint8Array();
 const reader=stream.getReader();let n=0;const chunks=[];
 while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max){await reader.cancel();throw Error('The upload is too large.')}chunks.push(value)}
 const out=new Uint8Array(n);let pos=0;for(const a of chunks){out.set(a,pos);pos+=a.byteLength}return out;
}

export function singleOwnerActor(secret){
 if(typeof secret!=='string'||secret.length<24)return ()=>null;
 const expected=Buffer.from('Basic '+Buffer.from('pilot:'+secret).toString('base64'));
 return req=>{const value=Buffer.from(req.headers.get('authorization')||'');return value.length===expected.length&&timingSafeEqual(value,expected)?'pilot-owner':null};
}
const ncsFmt=/^S \d{4}-(?:N|[YRGB](?:\d{2}[YRGB])?)$/;
const hexFmt=/^#[0-9A-F]{6}$/i;
function lab(hex){
 const [r,g,b]=hex.slice(1).match(/../g).map(a=>parseInt(a,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
 const f=t=>t>.008856?Math.cbrt(t):7.787*t+16/116;
 const [x,y,z]=[f((.4124*r+.3576*g+.1805*b)/.95047),f(.2126*r+.7152*g+.0722*b),f((.0193*r+.1192*g+.9505*b)/1.08883)];
 return [116*y-16,500*(x-y),200*(y-z)];
}
export function createNcsMatcher(palette,{exactOnly=false}={}){
 if(!Array.isArray(palette)||!palette.length||palette.length>5000||palette.some(r=>!hexFmt.test(r.hex)||!ncsFmt.test(r.ncs)))return ()=>{throw Error('The approved NCS palette is not configured. No colour match was assumed.')};
 const rows=palette.map(r=>({...r,hex:r.hex.toUpperCase(),lab:lab(r.hex)}));
 return hex=>{
  if(typeof hex!=='string'||!hexFmt.test(hex))throw Error('Enter a six-digit Hex code.');
  if(exactOnly){const exact=rows.find(x=>x.hex===hex.toUpperCase());if(!exact)throw Error('This test palette only contains the documented test swatch.');return exact.ncs;}
  const v=lab(hex);let best=null,d=Infinity;
  for(const row of rows){const a=row.lab.reduce((z,x,i)=>z+(x-v[i])**2,0);if(a<d){d=a;best=row}}
  return best.ncs;
 };
}