import assert from 'node:assert/strict';
import { compileSourceGeometry } from '../core/geometry.js';
import { buildDxf } from '../core/dxf.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ANALYSIS_PROMPT, ANALYSIS_SCHEMA, linkExplicitDimensionTargets, enforceAnalysisChecks } from '../netlify/functions/_quick-dxf-analysis.mjs';
import { materialiseDerivedDimensions } from '../core/review-model.js';

const checks = [['DD-06','36f5a80eadc20a3ca00be10851ec3c035f89b117d4f90d5e33601fae6c14a506']];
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
    assert.equal(parts.length,1, 'The drawing contains exactly one panel.');
    assert.equal(extraction.units,'mm');
    const part=parts[0];
    assert.equal(part.features.length,0,'The horizontal chord line is not a cut-out.');
    assert.equal(part.profile.type,'path','The curved top must be a constrained path.');
    const boundary=part.profile.boundary_segments;
    console.log('DD-06 structured boundary:', JSON.stringify(boundary.map(s=>({
      kind:s.kind,direction:s.direction,length:dims.get(s.dimension_id)?.value,
      chord:dims.get(s.chord_dimension_id)?.value,rise:dims.get(s.rise_dimension_id)?.value,
      radius:dims.get(s.radius_dimension_id)?.value,bulge:s.bulge_side,extent:s.arc_extent
    }))));
    assert.ok(boundary.some(s=>['arc','connect_arc'].includes(s.kind) && dims.get(s.rise_dimension_id)?.value===250),
      'The 250 mm rise must be linked to the arch.');
    for(const dimension of source.dimensions) dimension.confirmed=true;
    const shape=compileSourceGeometry(source);
    assert.ok(shape.ok,shape.errors.join(' / '));
    const compiled=shape.parts[0];
    const arcs=compiled.entities.filter(e=>e.type==='arc'&&e.role==='outer');
    assert.equal(arcs.length,1);
    const arc=arcs[0];
    const near=(actual,expected,tol=0.5)=>assert.ok(Math.abs(actual-expected)<tol,`Expected ${expected}, got ${actual}`);
    near(arc.r,530);
    near(compiled.bounds.width,900);
    near(compiled.bounds.height,750);
    const edgeY=compiled.bounds.minY+500;
    for (const deg of [arc.travelStartDeg,arc.travelStartDeg+arc.travelSweepDeg]) {
      near(arc.cy+arc.r*Math.sin(deg*Math.PI/180),edgeY);
    }
    assert.ok(Math.abs(arc.travelSweepDeg)<180,'The top should be the minor arc.');
    assert.equal(buildDxf(compiled.entities).split(/\r?\nARC\r?\n/).length-1,1);
    console.log(`DD-06 compiled 900 × 750 mm, spring line 500 mm, rise 250 mm, one R${arc.r} DXF arc.`);
    console.log(`${name} PASS: fresh synthetic model result matches the expected gate.`);
  } catch (error) {
    const message=`${name} FAIL: ${error.message}`;
    console.log(message);
    failures.push(message);
  }
}
if (failures.length) process.exitCode=1;
