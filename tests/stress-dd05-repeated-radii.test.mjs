import assert from 'node:assert/strict';
import { enforceAnalysisChecks, linkExplicitDimensionTargets } from '../netlify/functions/_quick-dxf-analysis.mjs';

const corners=['bottom-left','bottom-right','top-right','top-left'];
const datum=(overrides={})=>({value:40,id:'d8',reference:'size',role:'radius',confidence:'high',target:'p2.profile.corner_radii (all four external corners)',raw_text:'4 × R40 external',from_edge:'unknown',...overrides});
const input=(d=datum())=>({
  production_ready:false,
  requires_human_review:true,
  dimensions:[d],
  parts:[
    {id:'p1',label:'PART A × 2',profile:{type:'rectangle',width_mm:610,height_mm:530,boundary_segments:[],corner_radii:[]},features:[]},
    {id:'p2',label:'PART B × 1',profile:{type:'rectangle',width_mm:770,height_mm:580,boundary_segments:[],corner_radii:corners.map((corner,i)=>({corner,radius_dimension_id:null,radius_mm:i===0||i===3?40:null}))},features:[]}
  ]
});

for(const dimension of [datum(),datum({raw_text:'4X R40',target:'p2.profile.corner_radii'}),datum({raw_text:'R40',target:'p2.profile.corner_radii (all four external corners)'})]){
  const x=enforceAnalysisChecks(linkExplicitDimensionTargets(input(dimension)));
  assert.equal(x.parts[0].profile.corner_radii.length,0,'Do not copy any radius to Part A');
  assert.deepEqual(x.parts[1].profile.corner_radii.map(r=>[r.corner,r.radius_mm,r.radius_dimension_id]),corners.map(c=>[c,40,'d8']),'All four confirmed corner slots must own the same explicitly scoped dimension');
  assert.equal(x.production_ready,false,'Repair must not promote a test drawing to production');
}
for(const dimension of [datum({target:null}),datum({target:'p2.features.f1.radius'}),datum({raw_text:'R40 external',target:'p2.profile.corner_radii (two corners)'}),datum({raw_text:'4 × Ø40',target:'p2.profile.corner_radii'})]){
  const x=linkExplicitDimensionTargets(input(dimension));
  assert.equal(x.parts.flatMap(p=>p.profile.corner_radii).filter(r=>r.radius_dimension_id==='d8').length,0,'Do not fan out ambiguous, internal, partial or diameter figures');
}
const conflict=input();
conflict.parts[1].profile.corner_radii[1]={corner:'bottom-right',radius_mm:60,radius_dimension_id:'different-r'};
linkExplicitDimensionTargets(conflict);
assert.equal(conflict.parts[1].profile.corner_radii[1].radius_mm,60);
assert.equal(conflict.parts[1].profile.corner_radii.filter(r=>r.radius_dimension_id==='d8').length,0,'Do not silently complete contradictory radius callouts');
