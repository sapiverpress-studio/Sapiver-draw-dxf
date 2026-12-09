import * as base from './_quick-dxf-analysis-base.mjs';
import { applyAnalysisIntegrity } from '../../core/analysis-integrity.js';

export const ANALYSIS_SCHEMA = structuredClone(base.ANALYSIS_SCHEMA);
const part = ANALYSIS_SCHEMA.properties.parts.items;
Object.assign(part.properties, {
  quantity: { type: ['integer', 'null'], minimum: 1 },
  quantity_callout: { type: ['string', 'null'] },
});
part.required.push('quantity', 'quantity_callout');

export const ANALYSIS_PROMPT = `${base.ANALYSIS_PROMPT}

REPOSITORY-WIDE ANALYSIS INTEGRITY RULES — these are mandatory for every drawing, not shape-specific exceptions:
- For each distinct panel set quantity to the explicitly written whole-number copy count and quantity_callout to the verbatim count on that same panel (e.g. "PART A × 2" or "QTY: 2"). Keep the panel name separate in label. If a count is omitted leave both null. If it is illegible, contradictory, or cannot be matched to the correct panel, leave quantity null, preserve the ambiguous text where it appears and ask a specific question. Never treat a sheet-wide total, a feature occurrence, a repeated corner note, or a width × height as a panel count.
- Every figured production value must have exactly the correct geometry owner. A radius must never be used as a width, height, straight segment length or position merely because its numeric value happens to fit. A diameter must not be substituted for a radius, and an overall panel dimension must not be used as an internal feature size.
- When a dimension has a target such as p1.profile..., p1.profile.segments..., p1.profile.corner_radii... or p1.features..., the corresponding geometry *_dimension_id (or segment dimension_id) must contain that exact dimension id. If the geometry cannot own the target, the analysis is structurally incomplete: leave production_ready false and ask a precise question rather than returning an unlinked production figure.
- Before returning JSON, compare all extracted radius figures with the proposed geometry. If perimeter/outer-contour radii were extracted, the profile must contain the corresponding deterministic corner_radii or arc/quarter_arc/connect_arc path segments. Do not return several perimeter radius reads beside a rectangle/unknown profile with no curve geometry.
- Keep outer-perimeter curves separate from internal cut-outs. A perimeter radius must not be attached to a cut-out merely because the drawing also contains an internal opening, and an internal cut-out radius must not be used to define the outer perimeter.
- Notes saying radii, curves or contours are approximate, natural, variable, freehand, free-form or otherwise not mathematically exact are production constraints. Do not reverse-engineer the photograph. Mark unsupported geometry, keep production_ready false, and add a Template required: uncertainty unless exact CAD/coordinate geometry elsewhere in the drawing independently defines the boundary.
- If an outline is deterministic, describe the complete topology needed to manufacture it. If it is not deterministic, say so. Never make the confirmation UI responsible for inventing missing arc centres, tangent points or ownership relationships.
- For a left/right rectangular edge_notch, put the along-edge span (its figured vertical height) in width_dimension_id/width_mm, the inward depth in depth_dimension_id/depth_mm, and the lower shoulder distance from the bottom in offset_dimension_id/offset_mm. Do not assume a top-edge reference is measured from the bottom.
- Final integrity check: no clear production figure may survive only as an unassigned read when its target is known, and no geometry field may be linked to a dimension of the wrong semantic type.`;

export function linkExplicitDimensionTargets(extraction) {
  const linked = base.linkExplicitDimensionTargets(extraction);
  const figures = linked?.dimensions || [];
  for (const panel of linked?.parts || []) {
    // The geometry engine's "width" means span measured along the named edge.
    // Only the left/right rectangular-panel case is an exact height alias.
    if (panel.profile?.type !== 'rectangle' || !panel.id ||
        linked.parts.filter(part => part.id === panel.id).length !== 1) continue;
    for (const notch of panel.features || []) {
      if (notch.type !== 'edge_notch' || !['left', 'right'].includes(notch.touching_edge) ||
          !notch.id || panel.features.filter(feature => feature.id === notch.id).length !== 1 ||
          notch.width_dimension_id != null || notch.width_mm != null) continue;
      const target = `${panel.id}.features.${notch.id}`;
      const explicit = (field, id, role, reference) => {
        const candidates = figures.filter(figure => figure.target === `${target}.${field}`);
        if (candidates.length !== 1) return null;
        const figure = candidates[0];
        return figure.id === id && !!id && figures.filter(other => other.id === id).length === 1 &&
          figure.role === role && figure.reference === reference &&
          Number.isFinite(figure.value) && figure.value > 0 ? figure : null;
      };
      if (figures.some(figure => String(figure.target || '').trim().toLowerCase() === `${target}.width`.toLowerCase())) continue;
      const span = explicit('height', notch.height_dimension_id, 'size', 'size');
      const depth = explicit('depth', notch.depth_dimension_id, 'size', 'size');
      const offset = explicit('offset', notch.offset_dimension_id, 'position', 'edge');
      if (!span || !depth || !offset || offset.from_edge !== 'bottom' ||
          span.value !== notch.height_mm || depth.value !== notch.depth_mm || offset.value !== notch.offset_mm) continue;
      notch.width_dimension_id = span.id;
      notch.width_mm = span.value;
    }
  }
  return linked;
}

export function enforceAnalysisChecks(extraction) {
  const checked = base.enforceAnalysisChecks(extraction);
  if (!checked || typeof checked !== 'object') return checked;
  const figures = new Map((checked.dimensions || []).map(d => [d.id, d]));
  for (const part of checked.parts || []) {
    for (const feature of part.features || []) {
      if (feature.type !== 'circular_hole') continue;
      for (const axis of ['x', 'y']) {
        const figured = figures.get(feature[`${axis}_dimension_id`]);
        if ((figured?.role === 'position' || figured?.role === 'unknown') && Number(figured.value) > 0) continue;
        feature[`${axis}_dimension_id`] = null;
        feature[`${axis}_mm`] = null;
        checked.production_ready = false;
        checked.requires_human_review = true;
        checked.uncertainties ||= [];
        const message = `${part.label || part.id}, ${feature.id}: confirm the ${axis.toUpperCase()} distance to the hole centre from the correct glass edge.`;
        if (!checked.uncertainties.includes(message)) checked.uncertainties.push(message);
      }
    }
  }
  return applyAnalysisIntegrity(checked);
}