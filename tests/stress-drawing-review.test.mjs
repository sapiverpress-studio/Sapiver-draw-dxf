import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { ANALYSIS_SCHEMA, enforceAnalysisChecks, linkExplicitDimensionTargets } from '../netlify/functions/_quick-dxf-analysis.mjs';
import { analysisIntegrityIssues, panelQuantity } from '../core/analysis-integrity.js';
import { dimensionForSlot, geometrySlots, materialiseDerivedDimensions, repairGeometryLinks } from '../core/review-model.js';
import { compileSourceGeometry } from '../core/geometry.js';

const schema = ANALYSIS_SCHEMA.properties.parts.items;
assert.ok(schema.required.includes('quantity') && schema.required.includes('quantity_callout'));
const corners = ['bottom-left', 'bottom-right', 'top-right', 'top-left'];
const rectangle = (w, h) => ({type:'rectangle',width_mm:w,height_mm:h,boundary_segments:[],corner_radii:[]});
const figure = (id,value,target,role='overall',reference='size',from_edge='unknown',raw_text=String(value)) => ({ id,value,target,role,reference,from_edge,raw_text,confidence:'high' });
const hole = (x,y) => ({id:'f1',type:'circular_hole',quantity:1,diameter_mm:34,x_mm:x,y_mm:y,x_reference:'centre',x_from_edge:'left',y_reference:'centre',y_from_edge:'bottom'});
const checks = {perimeter_traced:true,dimension_targets_followed:true,all_clear_figures_linked:true,square_markers_classified:true,perimeter_topology_closes:true,unsupported_geometry_present:false};
const dd05 = {
  units:'mm', drawing_label:'DD-05', production_ready:false, requires_human_review:true, summary:'Synthetic regression; do not manufacture.',
  uncertainties:[], analysis_checks:{...checks},
  parts:[
    {id:'p1',label:'PART A',quantity:2,quantity_callout:'PART A × 2',profile:rectangle(610,530),features:[hole(275,215)]},
    {id:'p2',label:'PART B',quantity:1,quantity_callout:'PART B × 1',profile:{...rectangle(770,580),corner_radii:corners.map((corner,i)=>({corner,radius_mm:i===0||i===3?40:null,radius_dimension_id:null}))},features:[]},
  ],
  dimensions:[
    figure('d1',610,'p1.profile.width'),
    figure('d2',530,'p1.profile.height'),
    figure('d3',34,'p1.features.f1.diameter','diameter'),
    figure('d4',275,'p1.features.f1.x','position','centre','left'),
    figure('d5',215,'p1.features.f1.y','position','centre','bottom'),
    figure('d6',770,'p2.profile.width'),
    figure('d7',580,'p2.profile.height'),
    figure('d8',40,'p2.profile.corner_radii (all four external corners)','radius','size','unknown','4 × R40 external'),
  ],
};
const dd07 = {
  ...dd05, drawing_label:'DD-07', analysis_checks:{...checks},
  parts:[{id:'p1',label:'Panel',quantity:null,quantity_callout:null,profile:rectangle(845,495),features:[{...hole(null,180),diameter_mm:36,x_from_edge:'unknown'}]}],
  dimensions:[figure('d1',845,'p1.profile.width'),figure('d2',495,'p1.profile.height'),figure('d3',36,'p1.features.f1.diameter','diameter'),figure('d4',180,'p1.features.f1.y','position','centre','bottom')],
  uncertainties:['What is the distance from the left edge to the hole centre?'],
};

function normalise(extraction) { return enforceAnalysisChecks(linkExplicitDimensionTargets(structuredClone(extraction))); }
function confirmedSource(analysis) {
  return {kind:'image',analysis,dimensions:analysis.dimensions.map(d=>({id:d.id,valueMm:d.value,role:d.role,analysisTarget:d.target,rawText:d.raw_text,reference:d.reference,fromEdge:d.from_edge,confirmed:true}))};
}
const after5 = normalise(dd05);
assert.deepEqual(after5.parts.map(panelQuantity),[{status:'stated',count:2},{status:'stated',count:1}]);
assert.equal(after5.parts[0].profile.corner_radii.length,0);
assert.deepEqual(after5.parts[1].profile.corner_radii.map(r=>[r.corner,r.radius_mm,r.radius_dimension_id]), corners.map(c=>[c,40,'d8']));
const release5 = compileSourceGeometry(confirmedSource(after5));
assert.equal(release5.ok,false);
assert.match(release5.errors.join(' '), /PART A: 2 copies requested/);
const review5 = confirmedSource(structuredClone(after5));
for (let repaint = 0; repaint < 3; repaint++) repairGeometryLinks(review5);
assert.equal(review5.analysis.parts[0].profile.corner_radii.length,0,'Review rerenders must not copy Part B radii to Part A');
const reviewRadii = geometrySlots(review5).filter(s=>s.ownerType==='corner-radius');
assert.equal(reviewRadii.length,4);
assert.ok(reviewRadii.every(s=>s.partIndex===1&&dimensionForSlot(review5,s)?.id==='d8'));

// With an explicitly stated single copy of each shape, the old DXF path still works.
const single = structuredClone(after5);
single.parts[0].quantity=1;
single.parts[0].quantity_callout='PART A × 1';
assert.equal(compileSourceGeometry(confirmedSource(single)).ok,true);

for (const bad of [
  {quantity:2, quantity_callout:'PART A × 1'},
  {quantity:2, quantity_callout:'PART B × 2'},
  {quantity:40, quantity_callout:'4 × R40 external'},
  {quantity:2, quantity_callout:'610 × 530'},
  {quantity:null, quantity_callout:'QTY: ?'},
  {quantity:2, quantity_callout:null},
  {quantity:'2', quantity_callout:'QTY: 2'},
]) {
  const proposed = structuredClone(dd05);
  Object.assign(proposed.parts[0],bad);
  proposed.production_ready = true;
  proposed.requires_human_review = false;
  const analysis = normalise(proposed);
  assert.equal(analysis.production_ready,false);
  assert.equal(analysis.requires_human_review,true);
  assert.equal(panelQuantity(analysis.parts[0]).status,'check');
  assert.match(compileSourceGeometry(confirmedSource(analysis)).errors.join(' '),/panel quantity/);
}
assert.equal(panelQuantity({label:'PART A × 2'}).status,'check');
assert.equal(panelQuantity({label:'Panel'}).status,'not-stated');

const conflict = structuredClone(dd05);
conflict.parts[1].profile.corner_radii[1].radius_mm = 60;
const conflicted = normalise(conflict);
assert.match(analysisIntegrityIssues(conflicted).join(' '), /four-corner radius callout/);
assert.equal(compileSourceGeometry(confirmedSource(conflicted)).ok,false);

const unreadable = structuredClone(dd07);
unreadable.production_ready = true;
unreadable.parts[0].features[0].x_dimension_id = 'd5';
unreadable.dimensions.push(figure('d5', null, 'p1.features.f1.x', 'position', 'centre', 'left', '[unreadable]'));
const placeholder = normalise(unreadable);
assert.equal(placeholder.parts[0].features[0].x_dimension_id, null, 'An unreadable read must not fill the X slot.');
assert.equal(placeholder.parts[0].features[0].x_mm, null);
assert.equal(placeholder.production_ready, false);
assert.ok(placeholder.uncertainties.some(text => /X distance/.test(text)));
const placeholderReview = confirmedSource(placeholder);
materialiseDerivedDimensions(placeholderReview);
assert.ok(geometrySlots(placeholderReview).filter(s=>s.kind==='position'&&s.axis==='x').every(s=>!dimensionForSlot(placeholderReview,s)));

const after7 = normalise(dd07);
const release7 = compileSourceGeometry(confirmedSource(after7));
assert.equal(release7.ok,false);
assert.match(release7.errors.join(' '),/x position/i);
const guessed = structuredClone(dd07);
guessed.parts[0].features[0].x_mm=420;
guessed.parts[0].features[0].x_from_edge='left';
const review7 = confirmedSource(normalise(guessed));
materialiseDerivedDimensions(review7);
const missingX = geometrySlots(review7).find(s=>s.kind==='position'&&s.axis==='x');
assert.ok(missingX);
assert.equal(dimensionForSlot(review7,missingX),null,'Do not turn an AI-only coordinate into a confirmable measurement');
assert.equal(compileSourceGeometry(review7).ok,false);

if(process.argv[2])writeFileSync(process.argv[2], JSON.stringify({DD05:after5,DD07:after7},null,2));
console.log('Drawing Desk Level 5 and 7 regression replay passed (no model calls).');
