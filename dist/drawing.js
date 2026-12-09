import { compileSourceGeometry } from './core/geometry.js';
import { buildDxf } from './core/dxf.js';

export function draftDrawing(spec){
  const {width:w,height:h,shape}=spec||{};
  const fail=error=>({error});
  if(![w,h].every(n=>Number.isSafeInteger(n)&&n>0&&n<=5000))return fail('Enter a width and height from 1 to 5,000 mm.');
  if(shape==='other')return fail('A different outline needs an exact drawing and a workshop quote. No outline or DXF is generated.');
  const dimensions=[], features=[], voids=[];
  const rect=(x,y,x2,y2)=>({x,y,x2,y2});
  const overlaps=(a,b)=>a.x<=b.x2&&a.x2>=b.x&&a.y<=b.y2&&a.y2>=b.y;
  function addDim(id,value,fromEdge){
    dimensions.push({id,valueMm:value,confirmed:true,reference:fromEdge?'centre':'size',...(fromEdge?{fromEdge}:{} )});
    return id;
  }
  if(shape==='notched'){
    const {edge,span,depth,offset}=spec.notch||{};
    const vertical=edge==='left'||edge==='right';
    const along=vertical?h:w, across=vertical?w:h;
    if(!['left','right','top','bottom'].includes(edge)||![span,depth,offset].every(n=>Number.isSafeInteger(n)&&n>0)||offset+span>=along||depth>=across)return fail('Enter a notch that fits fully along one edge without touching a corner.');
    const box=vertical?rect(edge==='left'?0:w-depth,offset,edge==='left'?depth:w,offset+span):rect(offset,edge==='bottom'?0:h-depth,offset+span,edge==='bottom'?depth:h);
    voids.push(box);
    features.push({id:'edge-notch',type:'edge_notch',touching_edge:edge,width_mm:span,depth_mm:depth,offset_mm:offset,width_dimension_id:addDim('notch-span',span),depth_dimension_id:addDim('notch-depth',depth),offset_dimension_id:addDim('notch-offset',offset)});
  }
  for (let i=0;i<(spec.cuts||[]).length;i++){
    const {kind,x,y,diameter,width,height,xRef}=spec.cuts[i]||{};
    const round=kind==='hole'; if(!round&&kind!=='opening')return fail('Choose a hole or rectangular opening.');
    const dw=round?diameter:width, dh=round?diameter:height;
    const ref=xRef==='right'?'right':'left'; const cx=ref==='right'?w-x:x;
    if(![x,y,dw,dh].every(n=>Number.isSafeInteger(n)&&n>0))return fail('Enter the size and both centre measurements for every cut-out.');
    const box=rect(cx-dw/2,y-dh/2,cx+dw/2,y+dh/2);
    if(box.x<=0||box.y<=0||box.x2>=w||box.y2>=h||voids.some(b=>overlaps(box,b)))return fail('A cut-out touches an edge, the notch, or another cut-out. Check the centre and size.');
    voids.push(box);
    const k='cut'+i;
    features.push({id:k,type:round?'circular_hole':'rectangular_cutout',x_dimension_id:addDim(k+'x',x,ref),y_dimension_id:addDim(k+'y',y,'bottom'),...(round?{diameter_dimension_id:addDim(k+'dia',diameter)}:{width_dimension_id:addDim(k+'w',width),height_dimension_id:addDim(k+'h',height)})});
  }
  const result=compileSourceGeometry({analysis:{dimensions:[],parts:[{id:'test-board',label:'Board preview',features,profile:{type:'rectangle',width_mm:w,height_mm:h,width_dimension_id:addDim('w',w),height_dimension_id:addDim('h',h)}}]},dimensions});
  if(!result.ok||result.parts.length!==1)return fail('This geometry could not be drawn. Check the measurements.');
  const part=result.parts[0];
  return {svg:previewSvg(part.entities,w,h,spec.hex),dxf:buildDxf(part.entities,{layer:'TEST_ONLY_NOT_FOR_CUTTING'}),bounds:part.bounds,entities:part.entities};
}

function previewSvg(entities,w,h,requestedHex){
 const pad=Math.max(w,h)*.12, s=Math.max(w,h)*.003;
 const fill=/^#[0-9a-f]{6}$/i.test(requestedHex||'')?requestedHex:'#d5eae4';
 const path=pts=>pts.map(({x,y},i)=>(i?'L':'M')+x+' '+(h-y)).join(' ')+' Z';
 const pts=entities.find(e=>e.role==='outer').points;
 let body='<path d="'+path(pts)+'" fill="'+fill+'" stroke="#173532" stroke-width="'+s+'"/>';
 for (const e of entities.filter(e=>e.role==='cut')){
   body+=e.type==='circle'?'<circle cx="'+e.cx+'" cy="'+(h-e.cy)+'" r="'+e.r+'" fill="white" stroke="#173532" stroke-width="'+s+'"/>':'<path d="'+path(e.points)+'" fill="white" stroke="#173532" stroke-width="'+s+'"/>';
 }
 const dims='<text x="'+w/2+'" y="'+(h+pad*.6)+'" text-anchor="middle">'+w+' mm</text><text x="'+(w+pad*.42)+'" y="'+h/2+'" dominant-baseline="middle" text-anchor="start">'+h+' mm</text>';
 return '<svg viewBox="'+[-pad,-pad,w+pad*2.4,h+pad*2].join(' ')+'" role="img" aria-label="Dimensioned glass board preview, '+w+' by '+h+' millimetres"><g font-family="system-ui" font-size="'+pad*.25+'" fill="#173532">'+body+dims+'</g></svg>';
}