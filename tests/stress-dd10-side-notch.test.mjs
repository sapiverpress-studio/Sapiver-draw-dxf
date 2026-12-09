import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {enforceAnalysisChecks, linkExplicitDimensionTargets} from '../netlify/functions/_quick-dxf-analysis.mjs';
import {compileSourceGeometry} from '../core/geometry.js';
import {repairGeometryLinks, geometrySlots, dimensionForSlot} from '../core/review-model.js';
import {buildDxf} from '../core/dxf.js';
const input = JSON.parse(readFileSync(new URL('./dd10-original-extraction.json', import.meta.url), 'utf8'));
const check = data => enforceAnalysisChecks(linkExplicitDimensionTargets(data));
const fixture = () => structuredClone(input);
const notch = data => data.parts[0].features[0];
const confirmed = analysis => ({kind:'image',analysis,dimensions:analysis.dimensions.map(d=>({id:d.id,valueMm:d.value,role:d.role,analysisTarget:d.target,rawText:d.raw_text,reference:d.reference,fromEdge:d.from_edge,confirmed:true}))});
assert.equal(compileSourceGeometry(confirmed(fixture())).ok,false);
const fixed = check(fixture());
assert.equal(notch(fixed).width_dimension_id,'d3');
assert.equal(notch(fixed).width_mm,145);
assert.equal(fixed.production_ready,false);
assert.equal(fixed.requires_human_review,true);
assert.match(fixed.uncertainties.join(' '),/DO NOT MANUFACTURE/);
const reviewed = confirmed(fixed);
repairGeometryLinks(reviewed);
repairGeometryLinks(reviewed);
const span = geometrySlots(reviewed).find(slot=>slot.key === 'p0:f0:width');
assert.equal(dimensionForSlot(reviewed, span)?.id, 'd3');
const geometry=compileSourceGeometry(reviewed);
assert.equal(geometry.ok,true,JSON.stringify(geometry.errors));
const entities = geometry.parts[0].entities;
assert.deepEqual(entities[0].points.slice(7,11),[{x:0,y:355},{x:90,y:355},{x:90,y:210},{x:0,y:210}]);
assert.deepEqual(entities.slice(1).map(({cx,cy,r})=>[cx,cy,r]),[[490,495,14],[895,215,18]]);
const dxf = buildDxf(entities).replaceAll('\r','');
assert.match(dxf, /10\n90\n20\n355\n/);
assert.match(dxf, /10\n90\n20\n210\n/);
assert.match(dxf, /CIRCLE\n8\nCUT\n10\n490\n20\n495\n30\n0\n40\n14\n/);
assert.match(dxf, /CIRCLE\n8\nCUT\n10\n895\n20\n215\n30\n0\n40\n18\n/);
assert.equal(compileSourceGeometry({...reviewed, dimensions:reviewed.dimensions.map(d=>({...d,confirmed:d.id !== 'd3'}))}).ok,false);
const changed = [
  [x=>{notch(x).touching_edge='top'}, null],
  [x=>{notch(x).width_mm=144}, null],
  [x=>{notch(x).width_dimension_id='d2'}, 'd2'],
  [x=>{x.dimensions[2].role='radius'}, null],
  [x=>{x.dimensions[2].target='p1.features.f2.height'}, null],
  [x=>{x.dimensions.push({...x.dimensions[2],id:'ambiguous'})}, null],
  [x=>{x.dimensions[4].from_edge='top'}, null],
];
for (const [mutate,expected] of changed) { const candidate=fixture(); mutate(candidate); assert.equal(notch(check(candidate)).width_dimension_id,expected); }

console.log('PASS: DD10 exact notch and holes through review and DXF, unconfirmed span blocked, 7 negative normalization cases');