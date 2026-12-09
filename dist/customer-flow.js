import {draftDrawing} from './drawing.js';
const el=id=>document.getElementById(id), value=id=>el(id).value;
let originalUrl,uploadId,drawingRef,requestId=0,colourId=0,ncs=null, busy=false, matches=false;
function message(id,s){el(id).textContent=s}
async function api(path,body,type='application/json'){
 const r=await fetch('/api/board/'+path,{method:'POST',headers:{'Content-Type':type},body:type==='application/json'?JSON.stringify(body):body});
 let data;try{data=await r.json()}catch{throw Error('This site is not connected to the Drawing Desk service. No order is submitted.')}
 if(!r.ok)throw Error(data.error||'The service did not complete.');return data;
}
function resetOrder(){
 drawingRef=null;el('order').hidden=true;el('orderChecked').checked=false;el('checkout').hidden=true;message('summary','');
}
el('upload').onchange=()=>{
 requestId++;uploadId=null;ncs=null;resetOrder();el('review').hidden=true;el('analysisSection').hidden=true;
 if(originalUrl)URL.revokeObjectURL(originalUrl);
 const f=el('upload').files[0];el('sourceImg').hidden=!f;el('analyse').disabled=!f||busy;
 if(f){originalUrl=URL.createObjectURL(f);el('sourceImg').src=originalUrl}
};
const number=(label,id,v)=>`<label>${label}<input inputmode="numeric" type="number" id="${id}" value="${Number(v)||''}" min="1" max="5000" step="1"></label>`;
const n=id=>Number(value(id));
function drawingForm(c){
 el('measurements').innerHTML='<div class=grid>'+number('Width (mm)','w',c.width)+number('Height (mm)','h',c.height)+'</div>'+
 (c.notch?'<div class=feature><strong>Edge notch: '+c.notch.edge+'</strong><div class=grid>'+number('Span (mm)','span',c.notch.span)+number('Depth (mm)','depth',c.notch.depth)+number('Start (mm from '+(['left','right'].includes(c.notch.edge)?'bottom':'left')+')','offset',c.notch.offset)+'</div></div>':'')+
 c.cuts.map((f,i)=>'<div class=feature><strong>'+(i+1)+'. '+(f.kind==='hole'?'Round hole':'Rectangular opening')+'</strong><div class=grid>'+(f.kind==='hole'?number('Diameter (mm)','dia'+i,f.diameter):number('Opening width (mm)','cw'+i,f.width)+number('Opening height (mm)','ch'+i,f.height))+number('Centre (mm from '+f.xRef+')','x'+i,f.x)+number('Centre (mm from bottom)','y'+i,f.y)+'</div></div>').join('');
 const config=()=>({width:n('w'),height:n('h'),shape:c.shape,
     notch:c.notch?{edge:c.notch.edge,span:n('span'),depth:n('depth'),offset:n('offset')}:null,
     cuts:c.cuts.map((f,i)=>({kind:f.kind,...(f.kind==='hole'?{diameter:n('dia'+i)}:{width:n('cw'+i),height:n('ch'+i)}),x:n('x'+i),y:n('y'+i),xRef:f.xRef}))});
 function render(){
  const d=draftDrawing(config());el('preview').innerHTML=d.svg||'';message('drawStatus',d.error||'Check the outline and cut-out positions before confirming.');
  el('approve').disabled=!!d.error||!el('checked').checked;
 }
 el('measurements').oninput=()=>{requestId++;resetOrder();el('checked').checked=false;render()};
 el('checked').onchange=()=>{requestId++;resetOrder();render()};
 el('approve').onclick=async()=>{
  const incoming=uploadId,revision=++requestId;
  try{
   el('approve').disabled=true;
   const ok=await api('approve-drawing',{id:incoming,spec:config(),checked:el('checked').checked});
   if(revision!==requestId||incoming!==uploadId)return;
   drawingRef=ok.ref;el('order').hidden=false;document.querySelector('#order h2').scrollIntoView({block:'start'});updateOrder();
  }catch(e){if(revision===requestId)message('drawStatus',e.message)}
  finally{if(revision===requestId)render()}
 };
 el('checked').checked=false;render();
}
el('analyse').onclick=async()=>{
 const f=el('upload').files[0];if(!f||busy)return;
 if(f.size>4_000_000){el('analysisSection').hidden=false;message('analysisStatus','Choose a drawing under 4 MB.');return;}
 const key=++requestId;
 busy=true;el('analyse').disabled=true;el('analysisSection').hidden=false;el('review').hidden=true;resetOrder();el('questions').replaceChildren();
 message('analysisStatus','Reading the figured dimensions with Drawing Desk…');
 try {
  const r=await api('analyse',f,f.type);if(requestId!==key)return;
  if(r.status!=='review'){message('analysisStatus',r.reason||'The drawing needs workshop review.');return}
  uploadId=r.id;message('analysisStatus','Analysis returned. Check all dimensions against the source drawing.');
  for(const q of r.questions||[]){const li=document.createElement('li');li.textContent=q;el('questions').append(li)}
  drawingForm(r.config);el('review').hidden=false;document.querySelector('#review h2').scrollIntoView({block:'start'});
 }catch(e){if(requestId===key)message('analysisStatus',e.message)}
 finally{busy=false;el('analyse').disabled=!el('upload').files.length}
};
function updateOrder(){
 const colour=value('finish')==='colour',custom=colour&&value('colourMode')==='custom';
 el('colourControls').hidden=!colour;el('custom').hidden=!custom;
 el('confirmOrder').disabled=!drawingRef||!value('finish')||!el('orderChecked').checked||(custom&&!matches);
}
function invalidate(){el('orderChecked').checked=false;el('checkout').hidden=true;message('summary','');updateOrder()}
async function matchColour(hex){
 const token=++colourId;matches=false;ncs=null;updateOrder();
 if(!/^#[0-9a-f]{6}$/i.test(hex)){message('colourResult','Enter a six-digit Hex code.');return}
 message('colourResult','Finding the nearest NCS…');
 try{const m=await api('match',{hex});if(token!==colourId)return;ncs=m.ncs;matches=true;message('colourResult',`Requested ${hex.toUpperCase()} · suggested NCS ${ncs}`)}
 catch(e){if(token===colourId)message('colourResult',e.message)}
 updateOrder();
}
el('finish').onchange=()=>{invalidate();if(value('finish')==='colour'&&value('colourMode')==='custom')matchColour(value('hex').trim())};
el('colourMode').onchange=()=>{invalidate();if(value('colourMode')==='custom')matchColour(value('hex').trim())};
let timer;
el('hex').oninput=()=>{
 clearTimeout(timer);++colourId;matches=false;ncs=null;invalidate();const h=value('hex').trim();
 if(/^#[0-9a-f]{6}$/i.test(h))el('swatch').value=h;
 timer=setTimeout(()=>matchColour(h),300);
};
el('swatch').oninput=()=>{el('hex').value=value('swatch').toUpperCase();el('hex').dispatchEvent(new Event('input'))};
const can=el('colourCanvas'),ctx=can.getContext('2d',{willReadFrequently:true});let sx=0,sy=0,load=0;
el('colourFile').onchange=async()=>{
 const f=el('colourFile').files[0],key=++load;can.hidden=true;invalidate();if(!f)return;
 if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>20_000_000){message('colourResult','Choose a PNG, JPEG or WebP under 20 MB.');return}
 const uri=URL.createObjectURL(f);
 try{const i=new Image();i.src=uri;await i.decode();if(load!==key)return;
 const scale=Math.min(1,1200/Math.max(i.naturalWidth,i.naturalHeight));can.width=Math.max(1,Math.round(i.naturalWidth*scale));can.height=Math.max(1,Math.round(i.naturalHeight*scale));ctx.drawImage(i,0,0,can.width,can.height);sx=can.width>>1;sy=can.height>>1;can.hidden=false;}
 catch{if(load===key)message('colourResult','That colour photo could not be opened.')}
 finally{URL.revokeObjectURL(uri)}
};
function sample(){
 sx=Math.max(0,Math.min(can.width-1,sx));sy=Math.max(0,Math.min(can.height-1,sy));
 const x=Math.max(0,sx-2),y=Math.max(0,sy-2),data=ctx.getImageData(x,y,Math.min(5,can.width-x),Math.min(5,can.height-y)).data;
 let total=0,rgb=[0,0,0];for(let i=0;i<data.length;i+=4){if(data[i+3]<240)continue;total++;rgb=rgb.map((v,j)=>v+data[i+j])}
 if(!total){message('colourResult','Choose a non-transparent patch.');return}
 el('hex').value='#'+rgb.map(v=>Math.round(v/total).toString(16).padStart(2,'0')).join('').toUpperCase();el('hex').dispatchEvent(new Event('input'));
}
can.onclick=e=>{const b=can.getBoundingClientRect();sx=Math.floor((e.clientX-b.left)*can.width/b.width);sy=Math.floor((e.clientY-b.top)*can.height/b.height);sample()};
can.onkeydown=e=>{const k={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(k){e.preventDefault();sx+=k[0]*5;sy+=k[1]*5}else if(e.key==='Enter'||e.key===' '){e.preventDefault();sample()}};
el('orderChecked').onchange=updateOrder;
el('confirmOrder').onclick=async()=>{
 const current=drawingRef,custom=value('finish')==='colour'&&value('colourMode')==='custom';
 try{
 el('confirmOrder').disabled=true;
 const r=await api('confirm-order',{drawingRef:current,finish:value('finish'),hex:custom?value('hex').trim():null,ncs:custom?ncs:null,checked:el('orderChecked').checked});
 if(current!==drawingRef)return;
 message('summary',r.status==='quote'?'Quote request saved · '+r.ref+'\nYour confirmed specification and source drawing are attached to the quote record.':'Checkout ready · '+r.ref+'\nPayment has not yet been taken.');
 if(r.status==='checkout'&&r.checkoutUrl){el('checkout').href=r.checkoutUrl;el('checkout').hidden=false}
 }catch(e){if(current===drawingRef)message('summary',e.message)}finally{if(current===drawingRef)updateOrder()}
};