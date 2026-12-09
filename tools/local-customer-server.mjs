import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname} from 'node:path';
import {createBoardWorkflow,realDrawingDeskAnalysis} from '../netlify/lib/customer-board-analysis.mjs';
import {createBoardApi,createNcsMatcher} from '../netlify/lib/customer-preview-api.mjs';
const root=resolve('dist'),dir=await mkdtemp(join(tmpdir(),'private-board-local-')),up=new Map(),approval=new Map();
const live=process.env.LIVE_SYNTHETIC==='1';
const expected='6382ad68fb7b33678b985adec823add5c93e0f21f2e7fc58139e5b3f58d1f7ad';
let attempts=0;
const fixture=live?null:JSON.parse(await readFile(process.env.FIXTURE_CAPTURE,'utf8'));
const runLive=realDrawingDeskAnalysis({apiKey:process.env.QUICK_DXF_API,limit:async hash=>hash===expected&&++attempts===1});
const analyse=async arg=>{if(!live)return {extraction:fixture,model:'local-recorded-qa'};const output=await runLive(arg);console.log('BROWSER_USAGE='+JSON.stringify(output.usage));return output};
const workflow=createBoardWorkflow({partition:'local-replay-test',authorize:actor=>actor==='local-test',analyseBytes:analyse,repo:{
 async putUpload(x){await writeFile(join(dir,x.id+'.png'),x.bytes,{flag:'wx'});up.set(x.id,x)},
 async getUpload(id){return up.get(id)},
 async saveDrawingApproval(x){approval.set(x.ref,x);await writeFile(join(dir,x.ref+'.drawing.json'),JSON.stringify(x),{flag:'wx'})},
 async getDrawingApproval(id){return approval.get(id)},
 async saveConfirmation(x){await writeFile(join(dir,x.ref+'.quote.json'),JSON.stringify(x),{flag:'wx'});
 if(live){const uploaded=await readFile(join(dir,x.uploadId+'.png'));if(createHash('sha256').update(uploaded).digest('hex')!==expected)throw Error('The saved quote attachment does not match the source.');
 console.log('BROWSER_QUOTE='+JSON.stringify({shape:x.spec.shape,finish:x.spec.finish,thickness:x.spec.thickness,hex:x.spec.hex,ncs:x.spec.ncs,attachment:true,status:x.status,release:x.release}));}}
}});
const api=createBoardApi({workflow,matchNcs:createNcsMatcher([{hex:'#1A4442',ncs:'S 5540-B30G'}],{exactOnly:true}),actorFor:async()=>'local-test'});
const server=createServer(async (req,res)=>{
 try{
 const url=new URL('http://'+req.headers.host+req.url);
 if(url.pathname.startsWith('/api/board/')){
  const response=await api(new Request(url,{method:req.method,headers:req.headers,body:Readable.toWeb(req),duplex:'half'}));
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
 }
 const path=resolve(root,'.'+url.pathname);
 if(!path.startsWith(root+'/')){res.writeHead(404).end();return}
 const f=await readFile(path);
 res.writeHead(200,{'content-type':{'.js':'text/javascript','.html':'text/html','.png':'image/png'}[extname(path)]||'application/octet-stream'});res.end(f);
 }catch(e){res.writeHead(404).end();}
});
server.listen(4189,'127.0.0.1',()=>console.log('Private synthetic QA server ready.'));