// Reuse the original desk job schema, not its browser session or sign-off.
import { jobHeadKey, jobRevisionKey } from '../functions/_quick-dxf-store.mjs';

export function approvalStoreFor(blobs,brandId) {
  const key=id=>`shop-confirmations/${brandId}/${id}`;
  return {
    async insert(record){const response=await blobs.setJSON(key(record.id),record,{onlyIfNew:true});if(response?.modified===false)throw Error('Approval ID already exists.');},
    async get(id){if(typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))return null;return blobs.get(key(id),{type:'json'});}
  };
}

export function workshopStoreFor(blobs, clock=()=>new Date()) {
  return {
    async insertIfAbsent(_key, draft) {
      const now=clock().toISOString();
      const source={...draft.proposedDrawing,
        id:draft.id+'-drawing',name:'Customer-approved dimensions (verify against the original)',
        contentType:'application/x-quick-dxf-manual',sourceRevision:1,analysisStatus:'review',
        manufacturingControlsV1:true,toughened:null,
      };
      const { proposedDrawing, ...job }=draft;
      const record={...job,createdAt:now,revisionCreatedAt:now,updatedAt:now,sources:[source]};
      const head=jobHeadKey(record.id), revision=jobRevisionKey(record.id,1);
      // Preserve all subsequent operator changes. Duplicate deliveries never replace a job.
      if(await blobs.get(head,{type:'json'}))return {id:record.id,existing:true};
      await blobs.setJSON(revision,record,{onlyIfNew:true});
      const observed=await blobs.get(revision,{type:'json'});
      const saved=await blobs.setJSON(head,observed||record,{onlyIfNew:true});
      return {id:record.id,existing:saved?.modified===false};
    }
  };
}
