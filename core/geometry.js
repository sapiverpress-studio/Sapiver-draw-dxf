import * as base from './geometry-base.js';
import { paneCount } from './pane-schedule.js';
import { analysisIntegrityIssues } from './analysis-integrity.js';

export * from './geometry-base.js';

export function compileSourceGeometry(source, { quantitySchedule = false } = {}) {
  const integrityIssues = analysisIntegrityIssues(source?.analysis, { strictGeometry: true, quantitySchedule });
  if (quantitySchedule) {
    for (const [index, part] of (source?.analysis?.parts || []).entries()) {
      if (!paneCount(source, part, index).checked) integrityIssues.push(`${part.label || part.id}: check the pane count against the source drawing.`);
    }
  }
  if (integrityIssues.length) {
    return {
      ok: false,
      errors: integrityIssues.map((issue) => `Analysis integrity: ${issue}`),
      parts: [],
    };
  }
  return base.compileSourceGeometry(source);
}
