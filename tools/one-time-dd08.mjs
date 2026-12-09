import assert from 'node:assert/strict';
import { compileSourceGeometry } from '../core/geometry.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ANALYSIS_PROMPT, ANALYSIS_SCHEMA, linkExplicitDimensionTargets, enforceAnalysisChecks } from '../netlify/functions/_quick-dxf-analysis.mjs';
import { materialiseDerivedDimensions } from '../core/review-model.js';

const checks = [['DD-08','40463196881712000dc41311d8aed987900c0e526bedb909de776bc79987072b']];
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
    const reasons = extraction.uncertainties || [];
    console.log('DD-08 clarification:', JSON.stringify(reasons));
    assert.equal(extraction.analysis_checks.unsupported_geometry_present,true,'Recognise an unsupported freehand contour');
    assert.equal(extraction.production_ready,false);
    assert.equal(extraction.requires_human_review,true);
    assert.ok(reasons.some(s=>/template required|template\/CAD required/i.test(s)), 'Ask for a full-size template or exact CAD');
    for (const dimension of source.dimensions) dimension.confirmed=true;
    const shape=compileSourceGeometry(source,{quantitySchedule:true});
    assert.equal(shape.ok,false);
    assert.deepEqual(shape.parts,[]);
    assert.ok(shape.errors.some(s=>/template\/CAD required/i.test(s)));
    console.log('DD-08 export blocked even with all identified dimensions marked confirmed in the test.');
    console.log(`${name} PASS: fresh synthetic model result matches the expected gate.`);
  } catch (error) {
    const message=`${name} FAIL: ${error.message}`;
    console.log(message);
    failures.push(message);
  }
}
if (failures.length) process.exitCode=1;
