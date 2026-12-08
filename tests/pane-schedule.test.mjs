import assert from 'node:assert/strict';
import { buildPaneSchedule, paneCount, paneScheduleCsv } from '../core/pane-schedule.js';
import { compileSourceGeometry } from '../core/geometry.js';
import { releaseRefs } from '../share-release.js';

const part = (id, count) => ({
  id, label: 'Glass/A', quantity: count, quantity_callout: count == null ? null : `QTY: ${count}`,
  profile: {type:'rectangle',width_dimension_id:'w',height_dimension_id:'h',corner_radii:[]}, features:[],
});
const dimensions = ['w','h'].map(id=>({id,valueMm:400,reference:'size',confirmed:true}));
const source={id:'test-a',analysis:{parts:[part('a',2),part('b',1)]},dimensions,paneCountChecks:[]};
const job={id:'test-only',jobRef:'Synthetic schedule',revision:2,sources:[source]};
assert.equal(paneCount(source,source.analysis.parts[0],0).checked,false);
assert.equal(paneCount(source,part('legacy',null),0).count,1);
assert.equal(compileSourceGeometry(source,{quantitySchedule:true}).ok,false);
source.paneCountChecks=[{partId:'a',count:1},{partId:'b',count:1}];
assert.equal(compileSourceGeometry(source,{quantitySchedule:true}).ok,false,'A stale count must block.');
source.paneCountChecks[0]={partId:'a',count:2};
const geometry=compileSourceGeometry(source,{quantitySchedule:true});
assert.equal(geometry.ok,true,geometry.errors.join(' '));
assert.equal(compileSourceGeometry(source).ok,false,'Consumers without a schedule must not release repeated panes.');
const rows=buildPaneSchedule(job,[geometry]);
assert.deepEqual(rows.map(x=>x.count),[2,1]);
assert.deepEqual(rows.map(x=>x.filename),['Synthetic-schedule-r2-D1-P1-Glass-A-QTY-2.dxf','Synthetic-schedule-r2-D1-P2-Glass-A-QTY-1.dxf']);
assert.match(paneScheduleCsv(rows),/D1-P1-Glass-A-QTY-2\.dxf,2\r\n/);
assert.throws(()=>buildPaneSchedule(job,[{...geometry,parts:[...geometry.parts].reverse()}]),/identity/);
const manifest={name:'pane-schedule.csv',url:'/manifest'};
const proof={name:'signed-test.png',url:'/proof'};
const outputs=rows.map(row=>({name:row.filename,url:'/fixture'}));
assert.deepEqual(releaseRefs({outcome:'production',paneScheduleFile:manifest,dxfFiles:outputs,signedProof:proof}),[proof,manifest,...outputs]);
console.log('Pane schedule: manual count checks, snapshot filenames, unique pane files and CSV verified.');
