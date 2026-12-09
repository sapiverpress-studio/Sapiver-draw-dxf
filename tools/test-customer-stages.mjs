import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createBoardWorkflow,realDrawingDeskAnalysis} from '../netlify/lib/customer-board-analysis.mjs';
import {createBoardApi,createNcsMatcher} from '../netlify/lib/customer-preview-api.mjs';

const file=new URL('../test-assets/DD-10.png',import.meta.url),src=await readFile(file);
const expected='6382ad68fb7b33678b985adec823add5c93e0f21f2e7fc58139e5b3f58d1f7ad';
assert.equal(createHash('sha256').update(src).digest('hex'),expected);
const tmp=await mkdtemp(join(tmpdir(),'board-qa-'));
const held=new Map(),approvals=new Map(),quotes=new Map();
let calls=0,usage;
const matcher=createNcsMatcher([{hex:'#1A4442',ncs:'S 5540-B30G'}],{exactOnly:true});
const actorFor=r=>r.headers.get('x-fixture-owner')==='true'?'synthetic-fixture-owner':null;
const ownership=a=>a==='synthetic-fixture-owner';
const real=process.argv.includes('--real');
const analyseBytes=real?realDrawingDeskAnalysis({apiKey:process.env.QUICK_DXF_API,limit:async hash=>hash===expected&&++calls===1}):async()=>({extraction:JSON.parse(await readFile(process.env.FIXTURE_CAPTURE,'utf8')),model:'captured-response-test'});
const workflow=createBoardWorkflow({partition:'synthetic-staged-test',authorize:ownership,analyseBytes:async args=>{const r=await analyseBytes(args);usage=r.usage;return r;},repo:{
 async putUpload(x){await writeFile(join(tmp,x.id+'.png'),x.bytes,{flag:'wx'});held.set(x.id,x)},
 async getUpload(id){return held.get(id)},
 async saveDrawingApproval(x){await writeFile(join(tmp,x.ref+'.approved.json'),JSON.stringify(x),{flag:'wx'});approvals.set(x.ref,x)},
 async getDrawingApproval(ref){return approvals.get(ref)},
 async saveConfirmation(x){await writeFile(join(tmp,x.ref+'.quote.json'),JSON.stringify(x),{flag:'wx'});quotes.set(x.ref,x)}
}});
const api=createBoardApi({workflow,actorFor,matchNcs:matcher});
const req=async (path,body,{owner=true,type='application/json'}={})=>{
 const r=await api(new Request('http://localhost/api/board/'+path,{method:'POST',headers:{'content-type':type,...(owner?{'x-fixture-owner':'true'}:{})},body:type==='application/json'?JSON.stringify(body):body}));
 return [r.status,await r.json()];
};
assert.equal((await req('analyse',src,{owner:false,type:'image/png'}))[0],401);
assert.equal((await req('confirm-order',{drawingRef:crypto.randomUUID(),checked:true,finish:'colour'}))[0],400);
const [code,p]=await req('analyse',src,{type:'image/png'});
assert.equal(code,200,p.error);
if(usage)console.log('BOARD_USAGE='+JSON.stringify(usage));
assert.equal(p.status,'review',JSON.stringify(p));
assert.equal(p.config.width,1180);assert.equal(p.config.height,740);
assert.deepEqual(p.config.notch,{edge:'left',span:145,depth:90,offset:210});
assert.deepEqual(p.config.cuts,[{kind:'hole',diameter:28,x:490,y:495,xRef:'left'},{kind:'hole',diameter:36,x:285,y:215,xRef:'right'}]);
assert.ok(p.svg.includes('<circle cx="895"'));assert.ok(p.svg.includes('L90 385'));
await writeFile(join(tmp,'preview.svg'),p.svg);
const drawing=await req('approve-drawing',{id:p.id,checked:true,spec:p.config});assert.equal(drawing[0],200,JSON.stringify(drawing[1]));
const ncs=await req('match',{hex:'#1A4442'});assert.deepEqual(ncs,[200,{ncs:'S 5540-B30G'}]);
const body={drawingRef:drawing[1].ref,finish:'colour',hex:'#1A4442',ncs:ncs[1].ncs};
assert.equal((await req('confirm-order',{...body,checked:false}))[0],400);
assert.equal((await req('confirm-order',{...body,ncs:'S 2000-N',checked:true}))[0],400);
const [resultCode,result]=await req('confirm-order',{...body,checked:true});
assert.equal(resultCode,200,JSON.stringify(result));assert.equal(result.status,'quote');
const saved=JSON.parse(await readFile(join(tmp,result.ref+'.quote.json'),'utf8'));
assert.equal(saved.spec.thickness,4);assert.equal(saved.spec.hex,'#1A4442');assert.equal(saved.spec.ncs,'S 5540-B30G');
assert.equal(saved.uploadId,p.id);assert.equal(saved.drawingRef,drawing[1].ref);assert.equal(saved.drawingSHA256,expected);
assert.equal(saved.release,false);assert.deepEqual(await readFile(join(tmp,p.id+'.png')),src);
assert.equal(quotes.size,1);
console.log('PASS: exact original drawing saved, real '+(real?'live':'replayed')+' Drawing Desk figures reviewed, drawing approved before finish, NCS test swatch verified, final quote stored with original under one reference. No payments or workshop releases.');
console.log('BOARD_PROOF='+JSON.stringify({sourceHash:expected,status:saved.status,spec:saved.spec,approvalAndAttachment:true,release:false}));