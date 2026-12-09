import assert from 'node:assert/strict';
import { compileSourceGeometry } from '../core/geometry.js';
import { buildDxf } from '../core/dxf.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ANALYSIS_PROMPT, ANALYSIS_SCHEMA, linkExplicitDimensionTargets, enforceAnalysisChecks } from '../netlify/functions/_quick-dxf-analysis.mjs';
import { materialiseDerivedDimensions } from '../core/review-model.js';

const checks = [['DD-10','6382ad68fb7b33678b985adec823add5c93e0f21f2e7fc58139e5b3f58d1f7ad']];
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
    console.log('EVIDENCE_DD10='+JSON.stringify(extraction));
    const source={analysis:extraction,dimensions:extraction.dimensions.map(d=>({id:d.id,valueMm:d.value,role:d.role,analysisTarget:d.target,rawText:d.raw_text,reference:d.reference,fromEdge:d.from_edge,confirmed:false}))};
    materialiseDerivedDimensions(source);
    for(const dimension of source.dimensions) dimension.confirmed=true;
    const shape=compileSourceGeometry(source);
    console.log('COMPILE_DD10='+JSON.stringify(shape));
    assert.ok(shape.ok,shape.errors.join(' / '));
    const p=shape.parts[0]; assert.deepEqual([p.bounds.width,p.bounds.height],[1180,740]);
    const file=buildDxf(p.entities);
    assert.equal(file.split(/\r?\nCIRCLE\r?\n/).length-1,2);
    console.log('DD-10 geometry generated (not authorised for manufacture).');
  } catch(err) {console.error(err.message); process.exitCode=1;}
}