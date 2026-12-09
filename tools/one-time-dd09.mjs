import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ANALYSIS_PROMPT, ANALYSIS_SCHEMA, linkExplicitDimensionTargets, enforceAnalysisChecks } from '../netlify/functions/_quick-dxf-analysis.mjs';
import { panelQuantity } from '../core/analysis-integrity.js';
import { materialiseDerivedDimensions, dimensionForSlot, geometrySlots } from '../core/review-model.js';

const checks = [['DD-09','532cd3b80cc4a1c6b85632199d2a9855c0ae129b9b377b096e4a43ce9cd74de2']];
const key = process.env.OPENAI_API_KEY?.trim();
if (!key) throw new Error('The existing Drawing Desk test API credential is not available.');
const failures = [];
for (const [name, hash] of checks) {
  const image = readFileSync(new URL(`../test-assets/synthetic/${name}.png`, import.meta.url));
  assert.equal(createHash('sha256').update(image).digest('hex'), hash, 'Only the approved synthetic fixture bytes can be sent');
  const response = await fetch('https://api.openai.com/v1/responses', {
    method:'POST',
    redirect:'error',
    signal:AbortSignal.timeout(160000),
    headers:{ authorization:`Bearer ${key}`, 'content-type':'application/json' },
    body:JSON.stringify({
      model:'gpt-5.6-sol', reasoning:{effort:'medium'}, max_output_tokens:7500,
      store:false, input:[{role:'user',content:[
        {type:'input_text',text:ANALYSIS_PROMPT},
        {type:'input_text',text:'Manufacturing context supplied by the operator: toughened-glass checks are not selected for this drawing. Extract geometry normally.'},
        {type:'input_image',image_url:`data:image/png;base64,${image.toString('base64')}`,detail:'high'},
      ]}],
      text:{format:{type:'json_schema',name:'quick_dxf_extraction',description:'Structured proposal of simple fabrication geometry and figured dimensions for mandatory human review.',strict:true,schema:ANALYSIS_SCHEMA}},
    }),
  });
  if (!response.ok) throw new Error(`${name}: API returned HTTP ${response.status}. Stopping without retries.`);
  const result = await response.json();
  const usage=result.usage;
  if (!usage || usage.input_tokens > 25000 || usage.output_tokens > 7500) throw new Error(`${name}: Usage limit not verified. Stopping without retries.`);
  console.log(`${name} usage ${JSON.stringify(usage)}; status: ${result.status}`);
  try {
    assert.equal(result.status,'completed','The response must complete inside the output cap.');
    const content=result.output?.flatMap(item=>item.content||[]).find(item=>item.type==='output_text');
    assert.ok(content?.text,'The model did not return structured output.');
    const received=JSON.parse(content.text);
    const extraction=enforceAnalysisChecks(linkExplicitDimensionTargets(received));
    const parts=extraction.parts;
    const dims=new Map(extraction.dimensions.map(d=>[d.id,d]));
    const dimensions=extraction.dimensions.map(d=>({id:d.id,valueMm:d.value,role:d.role,analysisTarget:d.target,rawText:d.raw_text,reference:d.reference,fromEdge:d.from_edge,confirmed:false}));
    const source={analysis:extraction,dimensions};
    materialiseDerivedDimensions(source);
    if (name==='DD-09') {
      assert.equal(parts.length,2);
      const [a,b]=parts;
      console.log('DD-09 readback:', JSON.stringify(parts.map(p=>({label:p.label,count:panelQuantity(p).count,width:p.profile.width_mm,height:p.profile.height_mm,radii:p.profile.corner_radii,holes:p.features.map(f=>({type:f.type,diameter:f.diameter_mm,x:f.x_mm,y:f.y_mm,xEdge:f.x_from_edge,yEdge:f.y_from_edge}))}))));
      assert.equal(extraction.units,'mm');
      assert.deepEqual([a.profile.width_mm,a.profile.height_mm,b.profile.width_mm,b.profile.height_mm],[610,530,770,580]);
      assert.deepEqual([panelQuantity(a).count,panelQuantity(b).count],[2,1]);
      assert.equal(a.features.length,1);
      assert.equal(a.features[0].type,'circular_hole');
      assert.deepEqual([a.features[0].x_reference,a.features[0].y_reference],['centre','centre']);
      assert.deepEqual([a.features[0].diameter_mm,a.features[0].x_mm,a.features[0].y_mm],[34,275,215]);
      assert.deepEqual([a.features[0].x_from_edge,a.features[0].y_from_edge],['left','bottom']);
      assert.equal(a.profile.corner_radii.length,0);
      assert.equal(b.features.length,0);
      const slots=geometrySlots(source).filter(s=>s.ownerType==='corner-radius');
      assert.equal(slots.length,4);
      assert.ok(slots.every(s=>s.partIndex===1&&dimensionForSlot(source,s)?.valueMm===40));
      assert.equal(new Set(b.profile.corner_radii.map(r=>r.corner)).size,4);
      assert.ok(b.profile.corner_radii.every(r=>r.radius_mm===40&&dims.get(r.radius_dimension_id)?.role==='radius'));
    } else {
      assert.equal(parts.length,1);
      const hole=parts[0].features.find(f=>f.type==='circular_hole');
      assert.ok(hole);
      assert.deepEqual([hole.diameter_mm,hole.y_mm,hole.y_from_edge],[36,180,'bottom']);
      assert.equal(hole.x_mm,null,'The missing X coordinate must not be invented.');
      assert.equal(hole.x_dimension_id,null);
      assert.equal(extraction.production_ready,false);
      const xSlot=geometrySlots(source).find(s=>s.kind==='position'&&s.axis==='x');
      assert.ok(xSlot);
      assert.equal(dimensionForSlot(source,xSlot),null,'Missing X must remain unlinked in review.');
    }
    console.log(`${name} PASS: fresh synthetic model result matches the expected gate.`);
  } catch (error) {
    const message=`${name} FAIL: ${error.message}`;
    console.log(message);
    failures.push(message);
  }
}
if (failures.length) process.exitCode=1;
