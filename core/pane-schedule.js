// Quantity and geometry are separate: one DXF per distinct pane and a signed copy count.
import { panelQuantity } from './analysis-integrity.js';

export function paneCount(source, part, index) {
  const proposed = panelQuantity(part);
  const count = proposed.status === 'not-stated' ? 1 : proposed.count;
  const record = source?.paneCountChecks?.[index];
  return { count, checked: count === 1 && proposed.status === 'not-stated'
    ? true : count != null && record?.partId === part.id && record?.count === count };
}

const cleanToken = (value, fallback, limit = 40) => String(value || '')
  .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, limit) || fallback;

export function buildPaneSchedule(job, compiled) {
  if (!job?.sources?.length || compiled.length !== job.sources.length) throw new Error('No complete drawing schedule.');
  const prefix = cleanToken(job.jobRef || job.id, 'job', 25);
  return job.sources.flatMap((source, sourceIndex) => {
    const geometry = compiled[sourceIndex];
    if (!geometry?.ok) throw new Error(geometry?.errors?.[0] || 'Geometry not ready.');
    const parts = source.analysis?.parts || [];
    if (!parts.length || geometry.parts.length !== parts.length) throw new Error('Pane counts do not match the compiled parts.');
    return geometry.parts.map((part, partIndex) => {
      const proposal = parts[partIndex];
      if (part.id !== proposal.id) throw new Error('Compiled pane identity does not match the reviewed source.');
      const { count, checked } = paneCount(source, proposal, partIndex);
      if (!checked) throw new Error('Check each stated pane count against the source drawing.');
      const filename = `${prefix}-r${job.revision}-D${sourceIndex+1}-P${partIndex+1}-${cleanToken(part.label,'pane',22)}-QTY-${count}.dxf`;
      return { sourceId: source.id, drawing: sourceIndex+1, part: partIndex+1, partId: part.id, count, filename };
    });
  });
}

export function paneScheduleCsv(rows) {
  return ['drawing,part,dxf_file,panes',
    ...rows.map(row => `${row.drawing},${row.part},${row.filename},${row.count}`),
    ''].join('\r\n');
}
