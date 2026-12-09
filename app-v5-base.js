import { buildPaneSchedule, paneCount, paneScheduleCsv } from './core/pane-schedule.js';
import { panelQuantity } from './core/analysis-integrity.js';
import { buildConfirmationPdf } from './core/confirmation-pdf.js';
import { compileSourceGeometry } from './core/geometry.js';
import { buildDxf } from './core/dxf.js';
import { saveZip, zipFromRefs } from './core/zip.js';
import { isReviewOnlyDimension, parseReviewOnlyTarget, recordReviewOnlyDimension, reviewOnlyTargetOptions } from './core/review-references.js';
import {
  geometrySlots,
  isPerimeterSlot,
  slotByKey,
  slotDimensionId,
  setSlotDimensionId,
  dimensionForSlot,
  dimensionReadyForSlot,
  repairGeometryLinks,
  reviewStats,
  unlinkedDimensions,
  unlinkDimension,
  materialiseDerivedDimensions,
  reviewDrawingSvg,
} from './core/review-model.js';

const $ = (s) => document.querySelector(s);
const els = {
  accessGate: $('#accessGate'), accessForm: $('#accessForm'), accessDisplay: $('#accessDisplay'), accessKeypad: $('#accessKeypad'), accessError: $('#accessError'),
  storageBadge: $('#storageBadge'), revisionBadge: $('#revisionBadge'), logoutBtn: $('#logoutBtn'),
  newJobBtn: $('#newJobBtn'), newRevisionBtn: $('#newRevisionBtn'), saveJobBtn: $('#saveJobBtn'), saveState: $('#saveState'),
  jobRef: $('#jobRef'), customerName: $('#customerName'), customerEmail: $('#customerEmail'), staffName: $('#staffName'), jobDate: $('#jobDate'),
  jobSearch: $('#jobSearch'), refreshJobsBtn: $('#refreshJobsBtn'), jobResults: $('#jobResults'),
  cameraInput: $('#cameraInput'), fileInput: $('#fileInput'), sourceStrip: $('#sourceStrip'), sourceEmpty: $('#sourceEmpty'), sourceCount: $('#sourceCount'),
  manualDrawingBtn: $('#manualDrawingBtn'), manualDrawingDialog: $('#manualDrawingDialog'), manualDrawingForm: $('#manualDrawingForm'), manualProfileType: $('#manualProfileType'), manualRectangleFields: $('#manualRectangleFields'), manualQuadrilateralFields: $('#manualQuadrilateralFields'), manualWidth: $('#manualWidth'), manualHeight: $('#manualHeight'), manualTop: $('#manualTop'), manualBottom: $('#manualBottom'), manualLeft: $('#manualLeft'), manualRight: $('#manualRight'), manualRightAngle1: $('#manualRightAngle1'), manualRightAngle2: $('#manualRightAngle2'), manualCutouts: $('#manualCutouts'), addManualCutoutBtn: $('#addManualCutoutBtn'), manualCornerCutouts: $('#manualCornerCutouts'), addCornerCutoutBtn: $('#addCornerCutoutBtn'), manualEdgeNotches: $('#manualEdgeNotches'), addEdgeNotchBtn: $('#addEdgeNotchBtn'), manualDrawingError: $('#manualDrawingError'),
  activeSourceTitle: $('#activeSourceTitle'), activeSourceMeta: $('#activeSourceMeta'), drawingPreview: $('#drawingPreview'), drawingPlaceholder: $('#drawingPlaceholder'),
  geometryPreview: $('#geometryPreview'), geometryPlaceholder: $('#geometryPlaceholder'), geometryState: $('#geometryState'),
  aiState: $('#aiState'), analyseBtn: $('#analyseBtn'), dimensionList: $('#dimensionList'), dimensionEmpty: $('#dimensionEmpty'), reviewProgress: $('#reviewProgress'), addCorrectionBtn: $('#addCorrectionBtn'),
  manufacturingSettings: $('#manufacturingSettings'), toughenedGlass: $('#toughenedGlass'), glassThickness: $('#glassThickness'), manufacturingSettingsMessage: $('#manufacturingSettingsMessage'), bulkFinishControls: $('#bulkFinishControls'), polishAllBtn: $('#polishAllBtn'), unpolishedAllBtn: $('#unpolishedAllBtn'),
  pdfBtn: $('#pdfBtn'), pdfState: $('#pdfState'), signedInput: $('#signedInput'), signedState: $('#signedState'), customerConfirmed: $('#customerConfirmed'),
  productionBtn: $('#productionBtn'), exportChoiceBtn: $('#exportChoiceBtn'), sendBtn: $('#sendBtn'), releaseMessage: $('#releaseMessage'), dxfState: $('#dxfState'), releaseDownloads: $('#releaseDownloads'),
  purgeJobBtn: $('#purgeJobBtn'), deleteCodeDialog: $('#deleteCodeDialog'), deleteCodeForm: $('#deleteCodeForm'), deleteCodeDisplay: $('#deleteCodeDisplay'), deleteKeypad: $('#deleteKeypad'), deleteCodeError: $('#deleteCodeError'),
};

const API = {
  jobs: '/.netlify/functions/jobs',
  files: '/.netlify/functions/job-file',
  analyse: '/.netlify/functions/analyse-drawing',
  access: '/.netlify/functions/access',
};
const CACHE_KEY = 'quick-dxf-unsynced-v1';
let saveTimer = null;
let saving = false;
let backendOnline = false;
let authenticated = false;
let approvalEpoch = 0;
let releaseInProgress = false;
const activeAnalysisPolls = new Set();

const initialState = () => ({
  id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  revision: 1,
  status: 'draft',
  activeSourceId: null,
  sources: [],
  confirmationPdf: null,
  signedProof: null,
  dxfFiles: [],
  paneScheduleFile: null,
  outcome: null,
  customerConfirmed: false,
  createdAt: null,
  updatedAt: null,
  sentAt: null,
  sentTo: null,
});
let state = initialState();

function id() { return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
function activeSource() { return state.sources.find((s) => s.id === state.activeSourceId) ?? null; }
function isFrozen() { return ['locked', 'sent'].includes(state.status); }
function nowDate() { return new Date().toISOString().slice(0, 10); }
function escapeHtml(value = '') { return String(value).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot',"'":'&#39;'}[c])); }
function drawingLabel(source, index = state.sources.indexOf(source)) { return `Drawing ${String.fromCharCode(65 + Math.max(0, index))}`; }
function extensionFor(file) {
  const fromName = String(file.name || '').toLowerCase().match(/\.([a-z0-9]{1,8})$/)?.[1];
  if (fromName) return fromName === 'jpeg' ? 'jpg' : fromName;
  if (file.type === 'image/jpeg') return 'jpg';
  if (file.type === 'image/png') return 'png';
  if (file.type === 'image/webp') return 'webp';
  if (file.type === 'application/pdf') return 'pdf';
  return 'bin';
}
function fileEndpoint({ revision = state.revision, fileId, jobId = state.id } = {}) {
  return `${API.files}?${new URLSearchParams({ job: jobId, revision: String(revision), file: fileId })}`;
}

function setStorageBadge(mode, text) {
  els.storageBadge.textContent = text;
  els.storageBadge.className = `badge ${mode === 'ok' ? '' : mode === 'warn' ? 'warn' : mode === 'error' ? 'error' : 'neutral'}`;
}

function cleanOldManualBlanks(source) {
  if (!source?.dimensions) return source;
  const removed = new Set(source.dimensions.filter((d) => d.confidence === 'manual' && !(Number(d.valueMm) > 0) && !d.confirmed).map((d) => d.id));
  if (!removed.size) return source;
  for (const dimensionId of removed) unlinkDimension(source, dimensionId);
  source.dimensions = source.dimensions.filter((d) => !removed.has(d.id));
  return source;
}

function normaliseSource(source) {
  const toughened = source?.toughened === true ? true : source?.toughened === false ? false : null;
  const next = { ...source, manufacturingControlsV1:Boolean(source?.manufacturingControlsV1), toughened, glassThicknessMm: Number(source?.glassThicknessMm) > 0 ? Number(source.glassThicknessMm) : null, dimensions: Array.isArray(source?.dimensions) ? source.dimensions.map((d) => ({ ...d })) : [] };
  cleanOldManualBlanks(next);
  repairGeometryLinks(next);
  return next;
}

function serialisableState() {
  return {
    id: state.id,
    jobRef: els.jobRef.value.trim(),
    customerName: els.customerName.value.trim(),
    customerEmail: els.customerEmail.value.trim(),
    staffName: els.staffName.value.trim(),
    date: els.jobDate.value,
    revision: state.revision,
    status: state.status,
    sources: state.sources.map((s) => ({
      id: s.id, name: s.name, kind: s.kind, contentType: s.contentType,
      fileId: s.fileId, fileKey: s.fileKey, sourceRevision: s.sourceRevision,
      previewFileId: s.previewFileId || null, previewFileKey: s.previewFileKey || null, previewUrl: s.previewUrl || null,
      pageCount: s.pageCount || null,
      analysisStatus: s.analysisStatus, analysis: s.analysis || null,
      analysisResponseId: s.analysisResponseId || null, analysisStartedAt: s.analysisStartedAt || null,
      analysisModel: s.analysisModel || null, analysisUsage: s.analysisUsage || null,
      toughened: s.toughened === true ? true : s.toughened === false ? false : null, glassThicknessMm: Number(s.glassThicknessMm) > 0 ? Number(s.glassThicknessMm) : null,
      manufacturingControlsV1: Boolean(s.manufacturingControlsV1),
      dimensions: s.dimensions || [],
      paneCountChecks: s.paneCountChecks || [],
    })),
    confirmationPdf: state.confirmationPdf,
    signedProof: state.signedProof,
    dxfFiles: state.dxfFiles,
    paneScheduleFile: state.paneScheduleFile,
    outcome: state.outcome,
    customerConfirmed: Boolean(els.customerConfirmed.checked),
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    sentAt: state.sentAt,
    sentTo: state.sentTo,
  };
}

function cacheLocal() {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(serialisableState())); } catch {}
}

function invalidateApproval() {
  if (isFrozen()) return false;
  approvalEpoch += 1;
  state.confirmationPdf = null;
  state.signedProof = null;
  state.dxfFiles = [];
  state.paneScheduleFile = null;
  state.outcome = null;
  state.customerConfirmed = false;
  els.customerConfirmed.checked = false;
  return true;
}

function mapDimension(raw, idx) {
  const role = raw.role || 'unknown';
  let reference = ['size', 'centre', 'edge'].includes(raw.reference) ? raw.reference : 'unknown';
  if (reference === 'unknown' && ['overall', 'size', 'diameter', 'radius'].includes(role)) reference = 'size';
  const value = Number(raw.value ?? raw.value_mm ?? raw.valueMm);
  return {
    id: raw.id || id(),
    label: raw.target || raw.label || raw.description || `${role === 'overall' ? 'Overall' : 'Dimension'} ${idx + 1}`,
    analysisTarget: raw.target || null,
    role,
    valueMm: Number.isFinite(value) && value > 0 ? value : null,
    reference,
    fromEdge: ['left','right','top','bottom'].includes(raw.from_edge || raw.fromEdge) ? (raw.from_edge || raw.fromEdge) : 'unknown',
    rawText: raw.raw_text || raw.rawText || '',
    confidence: raw.confidence || 'unknown',
    confirmed: false,
  };
}

function productionGeometry(source) {
  repairGeometryLinks(source);
  return compileSourceGeometry(source, { quantitySchedule: true });
}

function sourceReady(source) {
  if (!source?.analysis) return false;
  repairGeometryLinks(source);
  const stats = reviewStats(source);
  if (!stats.total || stats.confirmed !== stats.total) return false;
  if (finishFeatures(source).some(({ feature }) => !feature.cutout_finish_confirmed || !['polished','unpolished'].includes(feature.cutout_finish))) return false;
  return productionGeometry(source).ok;
}
function finishFeatures(source) {
  if(!source?.manufacturingControlsV1)return[];
  const result=[];
  for(const [partIndex,part] of (source?.analysis?.parts||[]).entries())for(const [featureIndex,feature] of (part.features||[]).entries()){
    if(['rectangular_cutout','slot','corner_notch','edge_notch'].includes(feature.type))result.push({part,partIndex,feature,featureIndex});
  }
  return result;
}
function jobReady() { return state.sources.length > 0 && state.sources.every(sourceReady); }
function canApprove() { return backendOnline && jobReady() && Boolean(state.confirmationPdf?.fileKey) && Array.isArray(state.confirmationPdf?.paneSchedule) && Boolean(state.signedProof?.fileKey) && els.customerConfirmed.checked; }

function hydrateJob(job) {
  state = {
    ...initialState(),
    ...job,
    sources: Array.isArray(job.sources) ? job.sources.map(normaliseSource) : [],
    confirmationPdf: job.confirmationPdf || null,
    signedProof: job.signedProof || null,
    dxfFiles: Array.isArray(job.dxfFiles) ? job.dxfFiles : [],
  };
  state.activeSourceId = state.sources[0]?.id ?? null;
  els.jobRef.value = job.jobRef || '';
  els.customerName.value = job.customerName || '';
  els.customerEmail.value = job.customerEmail || '';
  els.staffName.value = job.staffName || '';
  els.jobDate.value = job.date || nowDate();
  els.customerConfirmed.checked = Boolean(job.customerConfirmed);
  state.customerConfirmed = Boolean(job.customerConfirmed);
  setEditable(!isFrozen());
  cacheLocal();
  render();
  queueMicrotask(() => resumePendingAnalyses());
}

function setEditable(enabled) {
  [els.jobRef, els.customerName, els.customerEmail, els.staffName, els.jobDate, els.cameraInput, els.fileInput, els.manualDrawingBtn, els.customerConfirmed, els.signedInput].forEach((el) => { el.disabled = !enabled; });
}

function makeKeypad(container, display, onSubmit, { submitLabel = '#' } = {}) {
  let value = '';
  let submitButton;
  let pending = false;
  const show = () => {
    display.textContent = `${'● '.repeat(value.length)}${'○ '.repeat(6 - value.length)}`.trim();
    display.setAttribute('aria-label', `${value.length} of 6 digits entered`);
    if (submitButton && submitLabel !== '#') submitButton.disabled = pending || value.length !== 6;
  };
  const press = async (key) => {
    if (pending) return;
    if (key === 'clear') value = '';
    else if (key === '#') {
      if (value.length !== 6) return;
      pending = true; show();
      try { await onSubmit(value, () => { value = ''; show(); }); }
      finally { pending = false; show(); }
    }
    else if (value.length < 6) value += key;
    show();
  };
  for (const key of ['1','2','3','4','5','6','7','8','9','clear','0','#']) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = `access-key ${key === '#' ? 'submit' : ''}`;
    button.textContent = key === 'clear' ? 'Clear' : key === '#' ? submitLabel : key;
    if (key === '#') submitButton = button;
    button.addEventListener('click', () => press(key));
    container.appendChild(button);
  }
  show();
  return { reset() { value = ''; show(); } };
}

async function login(code, reset) {
  els.accessError.textContent = 'Checking…';
  try {
    const response = await fetch(API.access, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Login failed.');
    authenticated = true; els.accessGate.hidden = true; els.accessError.textContent = '';
    await checkBackend();
  } catch (error) { reset(); els.accessError.textContent = error.message; }
}

async function initialiseAccess() {
  try {
    const response = await fetch(API.access, { cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    authenticated = Boolean(response.ok && body.authenticated);
    els.accessGate.hidden = authenticated;
    if (authenticated) await checkBackend();
    else if (body.configured === false) els.accessError.textContent = 'Access protection is not configured on the server.';
  } catch { els.accessGate.hidden = false; els.accessError.textContent = 'Could not contact the work server.'; }
}

async function logout() {
  await fetch(API.access, { method: 'DELETE' }).catch(() => null);
  authenticated = false; backendOnline = false; els.accessGate.hidden = false; loginKeypad.reset();
  setStorageBadge('neutral', 'Shared storage: login required');
}

async function apiJson(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new Error(body?.error || `${response.status} ${response.statusText}`);
  backendOnline = true;
  setStorageBadge('ok', 'Shared storage: online');
  return body;
}

async function checkBackend() {
  try {
    await apiJson(`${API.jobs}?q=__quick_dxf_healthcheck__`);
    await refreshJobs();
  } catch (error) {
    backendOnline = false;
    setStorageBadge('warn', 'Shared storage: not active');
    els.saveState.textContent = 'Shared backend is unavailable. Current browser changes are held only as an emergency local cache.';
  }
}

async function saveJob({ immediate = false } = {}) {
  if (isFrozen() && !immediate) return false;
  if (saving) return false;
  clearTimeout(saveTimer);
  saving = true;
  els.saveState.textContent = 'Saving…';
  cacheLocal();
  try {
    const result = await apiJson(API.jobs, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(serialisableState()),
    });
    state.createdAt = result.job.createdAt;
    state.updatedAt = result.job.updatedAt;
    els.saveState.textContent = `Saved to shared storage · ${new Date(result.job.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    cacheLocal();
    return true;
  } catch (error) {
    backendOnline = false;
    setStorageBadge('warn', 'Shared storage: save pending');
    els.saveState.textContent = `Shared save unavailable: ${error.message}. Emergency local copy retained.`;
    return false;
  } finally {
    saving = false;
  }
}

function scheduleSave() {
  if (isFrozen()) return;
  cacheLocal();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveJob(), 650);
}

async function refreshJobs() {
  if (!backendOnline) return;
  const q = els.jobSearch.value.trim();
  try {
    const result = await apiJson(`${API.jobs}?${new URLSearchParams({ q })}`);
    renderJobResults(result.jobs || []);
  } catch (error) {
    els.jobResults.innerHTML = `<div class="small muted">Could not load shared jobs: ${escapeHtml(error.message)}</div>`;
  }
}

function renderJobResults(jobs) {
  els.jobResults.innerHTML = '';
  for (const job of jobs.slice(0, 30)) {
    const row = document.createElement('div');
    row.className = 'job-result';
    const load = document.createElement('button');
    load.type = 'button'; load.className = 'job-result-load';
    load.innerHTML = `<span><strong>${escapeHtml(job.jobRef || job.id)}</strong><small>${escapeHtml(job.customerName || 'No customer')} · ${escapeHtml(job.date || 'No date')}</small></span><em>Rev ${job.revision} · ${escapeHtml(job.status)}</em>`;
    load.addEventListener('click', () => loadJob(job.id));
    row.appendChild(load);
    if (job.status === 'draft') {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'job-delete'; del.textContent = 'Delete';
      del.setAttribute('aria-label', `Delete draft ${job.jobRef || job.id}`);
      del.addEventListener('click', () => deleteDraftJob(job));
      row.appendChild(del);
    }
    els.jobResults.appendChild(row);
  }
  if (!jobs.length) els.jobResults.innerHTML = '<div class="small muted">No matching shared jobs.</div>';
}

async function loadJob(jobId) {
  try {
    els.saveState.textContent = 'Loading shared job…';
    const result = await apiJson(`${API.jobs}?${new URLSearchParams({ id: jobId })}`);
    hydrateJob(result.job);
    els.saveState.textContent = `Loaded shared job · revision ${state.revision}`;
  } catch (error) {
    els.saveState.textContent = `Could not load job: ${error.message}`;
  }
}

async function deleteDraftJob(job) {
  if (job.status !== 'draft') return;
  const name = job.jobRef || job.id;
  if (!confirm(`Delete draft ${name}? Signed/locked revisions are never deleted.`)) return;
  try {
    const result = await apiJson(`${API.jobs}?${new URLSearchParams({ id: job.id })}`, { method: 'DELETE' });
    if (state.id === job.id && state.status === 'draft') {
      if (result.restoredJob) hydrateJob(result.restoredJob);
      else newJob(true);
    }
    els.saveState.textContent = result.restoredJob ? 'Draft revision deleted; previous signed revision restored.' : 'Draft deleted.';
    await refreshJobs();
  } catch (error) {
    els.saveState.textContent = `Draft could not be deleted: ${error.message}`;
  }
}

function newJob(force = false) {
  if (!force && state.sources.length && !confirm('Start a new job? The current draft remains saved unless you delete it from Saved jobs.')) return;
  state = initialState();
  els.jobRef.value = '';
  els.customerName.value = '';
  els.customerEmail.value = '';
  els.staffName.value = '';
  els.jobDate.value = nowDate();
  els.customerConfirmed.checked = false;
  setEditable(true);
  cacheLocal();
  render();
  els.jobRef.focus();
}

async function newRevision() {
  if (!isFrozen()) return;
  const oldRevision = state.revision;
  state.revision += 1;
  state.status = 'draft';
  state.outcome = null;
  state.confirmationPdf = null;
  state.signedProof = null;
  state.dxfFiles = [];
  state.paneScheduleFile = null;
  state.sentAt = null;
  state.sentTo = null;
  state.customerConfirmed = false;
  els.customerConfirmed.checked = false;
  state.sources = state.sources.map((s) => normaliseSource({ ...s, paneCountChecks: [], analysisResponseId: null, analysisStartedAt: null, dimensions: (s.dimensions || []).map((d) => ({ ...d, confirmed: false })) }));
  setEditable(true); render();
  await saveJob({ immediate: true });
  els.saveState.textContent = `Revision ${state.revision} created from locked revision ${oldRevision}.`;
}

async function uploadFile(file, fileId, kind, revision = state.revision, jobId = state.id) {
  const response = await fetch(fileEndpoint({ fileId, revision, jobId }), {
    method: 'PUT',
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': file.name || fileId, 'x-file-kind': kind },
    body: file,
  });
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) throw new Error(body?.error || `File upload failed (${response.status})`);
  backendOnline = true;
  setStorageBadge('ok', 'Shared storage: online');
  return body;
}

async function pdfPreview(file) {
  const pdfjs = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.8.69/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.8.69/pdf.worker.min.mjs';
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data }).promise;
  const page = await pdf.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(1.8, 1500 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .9));
  return { blob, pageCount: pdf.numPages };
}

async function addSourceFile(file) {
  const sourceId = id();
  const ext = extensionFor(file);
  const fileId = `${sourceId}.${ext}`;
  const source = {
    id: sourceId, name: file.name, kind: file.type === 'application/pdf' || ext === 'pdf' ? 'pdf' : 'image', contentType: file.type || 'application/octet-stream',
    fileId, fileKey: null, sourceRevision: state.revision, previewFileId: null, previewFileKey: null,
    previewUrl: sourceId, pageCount: null, analysisStatus: 'uploading', dimensions: [], analysis: null,
    manufacturingControlsV1:true, toughened: null, glassThicknessMm: null,
    analysisResponseId: null, analysisStartedAt: null, analysisModel: null, analysisUsage: null,
  };
  if (file.type.startsWith('image/')) source.previewUrl = URL.createObjectURL(file);
  state.sources.push(source);
  if (!state.activeSourceId) state.activeSourceId = source.id;
  invalidateApproval(); render();

  try {
    await saveJob({ immediate: true });
    const uploaded = await uploadFile(file, fileId, 'source');
    source.fileKey = uploaded.fileKey;
    if (source.kind === 'image') {
      if (source.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(source.previewUrl);
      source.previewUrl = uploaded.url;
    } else {
      const preview = await pdfPreview(file);
      source.pageCount = preview.pageCount;
      const previewId = `${sourceId}-preview.jpg`;
      const previewFile = new File([preview.blob], `${file.name}-preview.jpg`, { type: 'image/jpeg' });
      const previewUploaded = await uploadFile(previewFile, previewId, 'preview');
      source.previewFileId = previewId;
      source.previewFileKey = previewUploaded.fileKey;
      source.previewUrl = previewUploaded.url;
    }
    source.analysisStatus = 'awaiting';
    await saveJob({ immediate: true });
    render();
  } catch (error) {
    source.analysisStatus = 'error';
    source.error = error.message;
    render(); scheduleSave();
  }
}

async function addFiles(files) {
  if (isFrozen() || !files?.length) return;
  for (const file of files) {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf') || file.type.startsWith('image/')) await addSourceFile(file);
  }
}

function addManualCutoutRow(values = {}) {
  const row = document.createElement('fieldset');
  row.className = 'manual-cutout';
  row.innerHTML = `<legend>Socket cut-out</legend><div class="manual-cutout-grid">
    <label>Measure from<select data-field="from"><option value="left">Left</option><option value="right">Right</option><option value="previous">Previous cut-out</option></select></label>
    <label data-x-label>In from edge (mm)<input data-field="x" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Up from bottom (mm)<input data-field="y" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Length (mm)<input data-field="width" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Height (mm)<input data-field="height" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <button class="button danger-quiet" data-remove-cutout type="button">Remove cut-out</button>
  </div>`;
  for (const [key, value] of Object.entries(values)) { const field = row.querySelector(`[data-field="${key}"]`); if (field) field.value = value; }
  row.querySelector('[data-remove-cutout]').addEventListener('click', () => { row.remove(); refreshManualCutoutReferences(); });
  row.querySelector('[data-field="from"]').addEventListener('change', refreshManualCutoutReferences);
  els.manualCutouts.appendChild(row);
  refreshManualCutoutReferences();
}

function refreshManualCutoutReferences() {
  [...els.manualCutouts.children].forEach((row, index) => {
    const select = row.querySelector('[data-field="from"]');
    const previousOption = select?.querySelector('option[value="previous"]');
    if (previousOption) previousOption.disabled = index === 0;
    if (index === 0 && select?.value === 'previous') select.value = 'left';
    const label = row.querySelector('[data-x-label]');
    if (label?.firstChild) label.firstChild.textContent = select?.value === 'previous' ? 'Gap from previous cut-out (mm)' : 'In from edge (mm)';
  });
}

function openManualDrawing() {
  if (isFrozen()) return;
  els.manualDrawingForm.reset(); els.manualCutouts.innerHTML = ''; els.manualCornerCutouts.innerHTML = ''; els.manualEdgeNotches.innerHTML = ''; els.manualDrawingError.textContent = '';
  syncManualProfileType();
  // Start with no cut-outs. An operator explicitly adds only those required.
  els.manualDrawingDialog.showModal();
}

function syncManualProfileType() {
  const irregular = els.manualProfileType.value === 'quadrilateral';
  els.manualRectangleFields.hidden = irregular;
  els.manualQuadrilateralFields.hidden = !irregular;
  els.manualWidth.required = !irregular; els.manualHeight.required = !irregular;
  [els.manualTop, els.manualBottom, els.manualLeft, els.manualRight].forEach((input) => { input.required = irregular; });
}

function addCornerCutoutRow() {
  const row = document.createElement('fieldset'); row.className = 'manual-cutout';
  row.innerHTML = `<legend>Corner cut-out</legend><div class="manual-cutout-grid">
    <label>Corner<select data-field="corner"><option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option><option value="top-right">Top right</option><option value="top-left">Top left</option></select></label>
    <label>Width along top / bottom (mm)<input data-field="width" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Depth along side (mm)<input data-field="depth" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <button class="button danger-quiet" type="button">Remove corner cut-out</button></div>`;
  row.querySelector('button').addEventListener('click', () => row.remove()); els.manualCornerCutouts.appendChild(row);
}

function addEdgeNotchRow() {
  const row = document.createElement('fieldset'); row.className = 'manual-cutout';
  row.innerHTML = `<legend>Edge notch</legend><div class="manual-cutout-grid">
    <label>Edge<select data-field="edge"><option value="bottom">Bottom</option><option value="top">Top</option><option value="left">Left</option><option value="right">Right</option></select></label>
    <label>Position from left / bottom (mm)<input data-field="offset" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Width along edge (mm)<input data-field="width" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <label>Depth into panel (mm)<input data-field="depth" type="number" min="0.01" step="0.01" inputmode="decimal" required></label>
    <button class="button danger-quiet" type="button">Remove edge notch</button></div>`;
  row.querySelector('button').addEventListener('click', () => row.remove()); els.manualEdgeNotches.appendChild(row);
}

function manualDimension(label, valueMm, role, reference = 'size', fromEdge = 'unknown') {
  return { id: id(), label, role, valueMm, reference, fromEdge, rawText: `${valueMm} mm`, confidence: 'manual', confirmed: true };
}

async function createManualDrawing(event) {
  event.preventDefault();
  const profileType = els.manualProfileType.value;
  const width = Number(els.manualWidth.value), height = Number(els.manualHeight.value);
  const top = Number(els.manualTop.value), bottom = Number(els.manualBottom.value), left = Number(els.manualLeft.value), right = Number(els.manualRight.value);
  if (profileType === 'rectangle' && !(width > 0 && height > 0)) { els.manualDrawingError.textContent = 'Enter a positive panel width and height.'; return; }
  if (profileType === 'quadrilateral' && ![top, bottom, left, right].every((value) => value > 0)) { els.manualDrawingError.textContent = 'Enter all four positive side lengths for the out-of-square panel.'; return; }
  if (profileType === 'quadrilateral' && els.manualRightAngle2.value === els.manualRightAngle1.value) { els.manualDrawingError.textContent = 'The second 90° indication must be a different corner.'; return; }
  const dimensions = [];
  let profile;
  if (profileType === 'rectangle') {
    const widthDim = manualDimension('Overall width (top / bottom)', width, 'overall');
    const heightDim = manualDimension('Overall height (left / right)', height, 'overall');
    dimensions.push(widthDim, heightDim);
    profile = { type: 'rectangle', width_mm: width, height_mm: height, width_dimension_id: widthDim.id, height_dimension_id: heightDim.id, diameter_dimension_id: null, confidence: 'manual' };
  } else {
    const topDim = manualDimension('Top length', top, 'overall'), bottomDim = manualDimension('Bottom length', bottom, 'overall');
    const leftDim = manualDimension('Left length', left, 'overall'), rightDim = manualDimension('Right length', right, 'overall');
    dimensions.push(topDim, bottomDim, leftDim, rightDim);
    profile = { type: 'quadrilateral', top_mm: top, bottom_mm: bottom, left_mm: left, right_mm: right, top_dimension_id: topDim.id, bottom_dimension_id: bottomDim.id, left_dimension_id: leftDim.id, right_dimension_id: rightDim.id, right_angle_corners: [els.manualRightAngle1.value, els.manualRightAngle2.value].filter((value) => value !== 'none'), confidence: 'manual' };
  }
  const features = [];
  for (const [index, row] of [...els.manualCutouts.children].entries()) {
    const read = (name) => row.querySelector(`[data-field="${name}"]`)?.value;
    const from = read('from'); const x = Number(read('x')); const y = Number(read('y')); const cutWidth = Number(read('width')); const cutHeight = Number(read('height'));
    if (!(x > 0 && y > 0 && cutWidth > 0 && cutHeight > 0)) { els.manualDrawingError.textContent = `Complete all measurements for socket cut-out ${index + 1} with positive values.`; return; }
    if (from === 'previous' && index === 0) { els.manualDrawingError.textContent = 'The first socket cut-out must be measured from the left or right panel edge.'; return; }
    const wd = manualDimension(`Socket cut-out ${index + 1} length`, cutWidth, 'size');
    const hd = manualDimension(`Socket cut-out ${index + 1} height`, cutHeight, 'size');
    const xd = manualDimension(from === 'previous' ? `Socket cut-out ${index + 1} gap from previous cut-out` : `Socket cut-out ${index + 1} in from ${from}`, x, 'position', 'edge', from === 'previous' ? 'left' : from);
    const yd = manualDimension(`Socket cut-out ${index + 1} up from bottom`, y, 'position', 'edge', 'bottom');
    dimensions.push(wd, hd, xd, yd);
    const previousFeature = features[index - 1];
    if (from === 'previous') xd.relativeToFeatureId = previousFeature.id;
    features.push({ id: `Socket cut-out ${index + 1}`, type: 'rectangular_cutout', quantity: 1, width_mm: cutWidth, height_mm: cutHeight, x_mm: x, x_reference: 'edge', x_from_edge: from === 'previous' ? 'left' : from, x_relative_to_feature_id: from === 'previous' ? previousFeature.id : null, y_mm: y, y_reference: 'edge', y_from_edge: 'bottom', width_dimension_id: wd.id, height_dimension_id: hd.id, diameter_dimension_id: null, radius_dimension_id: null, x_dimension_id: xd.id, y_dimension_id: yd.id, touching_edge: 'none', confidence: 'manual', source_note: 'Entered manually' });
  }
  for (const [index, row] of [...els.manualCornerCutouts.children].entries()) {
    const corner = row.querySelector('[data-field="corner"]').value, cutWidth = Number(row.querySelector('[data-field="width"]').value), depth = Number(row.querySelector('[data-field="depth"]').value);
    if (!(cutWidth > 0 && depth > 0)) { els.manualDrawingError.textContent = `Complete corner cut-out ${index + 1}.`; return; }
    const wd = manualDimension(`Corner cut-out ${index + 1} width`, cutWidth, 'size'), dd = manualDimension(`Corner cut-out ${index + 1} depth`, depth, 'size'); dimensions.push(wd, dd);
    features.push({ id:`Corner cut-out ${index + 1}`, type:'corner_notch', quantity:1, corner, width_mm:cutWidth, depth_mm:depth, width_dimension_id:wd.id, depth_dimension_id:dd.id, confidence:'manual', source_note:'Entered manually' });
  }
  for (const [index, row] of [...els.manualEdgeNotches.children].entries()) {
    const edge = row.querySelector('[data-field="edge"]').value, offset = Number(row.querySelector('[data-field="offset"]').value), notchWidth = Number(row.querySelector('[data-field="width"]').value), depth = Number(row.querySelector('[data-field="depth"]').value);
    if (!(offset > 0 && notchWidth > 0 && depth > 0)) { els.manualDrawingError.textContent = `Complete edge notch ${index + 1}.`; return; }
    const od = manualDimension(`Edge notch ${index + 1} position`, offset, 'position', 'edge', ['top','bottom'].includes(edge) ? 'left' : 'bottom'), wd = manualDimension(`Edge notch ${index + 1} width`, notchWidth, 'size'), dd = manualDimension(`Edge notch ${index + 1} depth`, depth, 'size'); dimensions.push(od, wd, dd);
    features.push({ id:`Edge notch ${index + 1}`, type:'edge_notch', quantity:1, touching_edge:edge, offset_mm:offset, width_mm:notchWidth, depth_mm:depth, offset_dimension_id:od.id, width_dimension_id:wd.id, depth_dimension_id:dd.id, confidence:'manual', source_note:'Entered manually' });
  }
  const sourceId = id();
  const source = {
    id: sourceId, name: `Manual rectangular panel ${state.sources.length + 1}`, kind: 'manual', contentType: 'application/x-quick-dxf-manual', fileId: null, fileKey: null, sourceRevision: state.revision, previewUrl: null, pageCount: null,
    analysisStatus: 'review', dimensions, manufacturingControlsV1:true, toughened:false, glassThicknessMm:null, analysis: { dimensions: [], parts: [{ id: `panel-${sourceId}`, label: profileType === 'rectangle' ? 'Rectangular panel' : 'Out-of-square panel', profile, features, dimension_ids: dimensions.map((d) => d.id) }] },
    analysisResponseId: null, analysisStartedAt: null, analysisModel: 'manual', analysisUsage: null,
  };
  state.sources.push(source); state.activeSourceId = source.id; invalidateApproval();
  source.dimensions.forEach((d) => { d.confirmed = true; });
  els.manualDrawingDialog.close(); render(); await saveJob({ immediate: true });
}

async function removeSource(sourceId) {
  if (isFrozen()) return;
  const idx = state.sources.findIndex((s) => s.id === sourceId);
  if (idx < 0) return;
  const [removed] = state.sources.splice(idx, 1);
  if (removed.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(removed.previewUrl);
  if (state.activeSourceId === sourceId) state.activeSourceId = state.sources[0]?.id ?? null;
  invalidateApproval(); render(); scheduleSave();
}

function applyAnalysisResult(source, result) {
  const extraction = result.extraction || {};
  for (const part of extraction.parts || []) {
    for (const feature of part.features || []) {
      feature.cutout_finish_confirmed = false;
      if (!['polished','unpolished'].includes(feature.cutout_finish)) feature.cutout_finish = 'unknown';
    }
  }
  source.analysis = extraction;
  source.paneCountChecks = [];
  source.dimensions = Array.isArray(extraction.dimensions) ? extraction.dimensions.map(mapDimension) : [];
  materialiseDerivedDimensions(source);
  source.analysisStatus = source.dimensions.length ? 'review' : 'needs-review';
  source.analysisResponseId = null;
  source.analysisStartedAt = null;
  source.analysisModel = result.model;
  source.analysisUsage = result.usage || null;
  source.error = null;
  repairGeometryLinks(source);
  invalidateApproval();
}

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function pollAnalysis(source) {
  const responseId = source?.analysisResponseId;
  if (!responseId || activeAnalysisPolls.has(responseId) || isFrozen()) return;
  activeAnalysisPolls.add(responseId);
  let transientFailures = 0;
  try {
    for (let attempt = 0; attempt < 180; attempt += 1) {
      if (isFrozen() || source.analysisResponseId !== responseId || !state.sources.some((item) => item.id === source.id)) return;
      await wait(attempt === 0 ? 750 : 2000);
      let result;
      try {
        result = await apiJson(API.analyse, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'poll', responseId }),
        });
        transientFailures = 0;
      } catch (error) {
        transientFailures += 1;
        if (transientFailures < 4) continue;
        throw error;
      }
      if (source.analysisResponseId !== responseId) return;
      if (result.pending) {
        source.analysisStatus = 'analysing';
        if (activeSource()?.id === source.id) render();
        continue;
      }
      applyAnalysisResult(source, result);
      render();
      await saveJob({ immediate: true });
      return;
    }
    throw new Error('AI analysis is still running after 6 minutes. Start the analysis again.');
  } catch (error) {
    if (source.analysisResponseId === responseId) {
      source.analysisStatus = 'error'; source.error = error.message; source.analysisResponseId = null; source.analysisStartedAt = null;
      render(); scheduleSave();
    }
  } finally {
    activeAnalysisPolls.delete(responseId);
  }
}

function resumePendingAnalyses() {
  if (isFrozen()) return;
  for (const source of state.sources) if (source.analysisStatus === 'analysing' && source.analysisResponseId) pollAnalysis(source);
}

async function analyseSource(source = activeSource()) {
  if (!source || isFrozen() || !source.fileKey) return;
  if (!manufacturingSettingsReady(source)) {
    source.error = 'Enter the glass thickness and select whether the glass will be toughened before analysis.';
    render();
    return;
  }
  source.analysisStatus = 'analysing'; source.error = null; source.analysis = null; source.dimensions = [];
  source.analysisResponseId = null; source.analysisStartedAt = new Date().toISOString();
  invalidateApproval(); render();
  try {
    const result = await apiJson(API.analyse, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: state.id, revision: state.revision, fileId: source.fileId, fileKey: source.fileKey, contentType: source.contentType, filename: source.name, toughened:Boolean(source.toughened), glassThicknessMm:source.glassThicknessMm }),
    });
    if (result.pending) {
      if (!result.responseId) throw new Error('AI analysis started without a response ID.');
      source.analysisResponseId = result.responseId; source.analysisModel = result.model; source.analysisStatus = 'analysing';
      render(); await saveJob({ immediate: true }); await pollAnalysis(source); return;
    }
    applyAnalysisResult(source, result); render(); await saveJob({ immediate: true });
  } catch (error) {
    source.analysisStatus = 'error'; source.error = error.message; source.analysisResponseId = null; source.analysisStartedAt = null;
    render(); scheduleSave();
  }
}

function ensureDimensionDialog() {
  let dialog = $('#dimensionDialog');
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'dimensionDialog';
  dialog.className = 'dimension-dialog';
  dialog.innerHTML = `
    <form method="dialog" class="dimension-dialog-card">
      <div class="dialog-head"><div><p class="eyebrow">Dimension</p><h2 id="dimensionDialogTitle">Add dimension</h2></div><button class="dialog-x" value="cancel" aria-label="Cancel">×</button></div>
      <label>Use for<select id="dimensionTarget"></select></label>
      <label id="dimensionDescriptionWrap">Description<input id="dimensionDescription" type="text"></label>
      <label>Measurement (mm)<input id="dimensionValue" type="number" min="0" step="0.01" inputmode="decimal"></label>
      <div id="dimensionPositionFields">
        <label>Measured to<select id="dimensionReference"><option value="centre">Centre</option><option value="edge">Edge</option></select></label>
        <label>Measured from<select id="dimensionFromEdge"></select></label>
      </div>
      <div class="dialog-actions"><button class="button quiet" value="cancel">Cancel</button><button id="dimensionAddBtn" class="button primary" type="button">Add dimension</button></div>
    </form>`;
  document.body.appendChild(dialog);
  return dialog;
}

function fillEdgeOptions(select, axis, selected = 'unknown') {
  select.innerHTML = '';
  const values = axis === 'x' ? [['unknown','Choose left or right'],['left','From left'],['right','From right']] : [['unknown','Choose top or bottom'],['bottom','From bottom'],['top','From top']];
  for (const [value, label] of values) {
    const option = document.createElement('option'); option.value = value; option.textContent = label; select.appendChild(option);
  }
  select.value = values.some(([v]) => v === selected) ? selected : 'unknown';
}

function previousFeatureForSlot(source, slot) {
  if (slot?.ownerType !== 'feature' || slot.axis !== 'x' || !(slot.featureIndex > 0)) return null;
  return source?.analysis?.parts?.[slot.partIndex]?.features?.[slot.featureIndex - 1] || null;
}

function positionReferenceOptions(canUsePrevious) {
  return `<option value="unknown">Choose centre or edge</option><option value="centre">Centre</option><option value="edge">Edge</option>${canUsePrevious ? '<option value="previous">Edge of previous cut-out</option>' : ''}`;
}

function applyPositionReference(source, slot, dimension, referenceValue, edgeValue) {
  const owner = source?.analysis?.parts?.[slot.partIndex]?.features?.[slot.featureIndex];
  const previous = previousFeatureForSlot(source, slot);
  if (referenceValue === 'previous' && owner && previous) {
    dimension.reference = 'edge';
    dimension.fromEdge = 'left';
    dimension.relativeToFeatureId = previous.id;
    owner.x_reference = 'edge';
    owner.x_from_edge = 'left';
    owner.x_relative_to_feature_id = previous.id;
    return;
  }
  dimension.reference = referenceValue;
  dimension.fromEdge = edgeValue;
  delete dimension.relativeToFeatureId;
  if (owner && slot.axis === 'x') delete owner.x_relative_to_feature_id;
}

function openDimensionDialog({ slotKey = null, existingDimension = null } = {}) {
  const source = activeSource();
  if (!source || isFrozen()) return;
  repairGeometryLinks(source);
  const dialog = ensureDimensionDialog();
  const target = $('#dimensionTarget');
  const description = $('#dimensionDescription');
  const value = $('#dimensionValue');
  const positionFields = $('#dimensionPositionFields');
  const reference = $('#dimensionReference');
  const fromEdge = $('#dimensionFromEdge');
  const addBtn = $('#dimensionAddBtn');
  const title = $('#dimensionDialogTitle');

  const slots = geometrySlots(source);
  const reviewTargets = reviewOnlyTargetOptions(source, slots);
  if (isReviewOnlyDimension(existingDimension) && ['overall-width', 'overall-height'].includes(existingDimension.reviewTarget)) {
    const partIndex = Number.isInteger(existingDimension.reviewPartIndex) ? existingDimension.reviewPartIndex : 0;
    const value = `review:${existingDimension.reviewTarget}:p${partIndex}`;
    if (!reviewTargets.some((option) => option.value === value)) {
      const part = source.analysis?.parts?.[partIndex];
      const name = String(part?.label || part?.id || `Part ${partIndex + 1}`).trim();
      reviewTargets.push({ value, label: `${name} ${existingDimension.reviewTarget === 'overall-width' ? 'overall width' : 'overall height'} — review only, no DXF`, target: existingDimension.reviewTarget, partIndex });
    }
  }
  target.innerHTML = '';
  const additional = document.createElement('option'); additional.value = 'review:named-reference'; additional.textContent = 'Additional reference dimension — saved for review; no DXF geometry'; target.appendChild(additional);
  for (const reviewTarget of reviewTargets.filter((option) => option.value !== 'review:named-reference')) {
    const option = document.createElement('option'); option.value = reviewTarget.value; option.textContent = reviewTarget.label; target.appendChild(option);
  }
  for (const slot of slots) {
    if (slot.kind === 'process') continue;
    const current = dimensionForSlot(source, slot);
    if (!slotKey && !existingDimension && current) continue;
    const option = document.createElement('option'); option.value = slot.key; option.textContent = current ? `${slot.label} (replace current link)` : slot.label; target.appendChild(option);
  }
  const firstProductionTarget = [...target.options].find((option) => !parseReviewOnlyTarget(option.value))?.value;
  const firstReviewTarget = reviewTargets[0]?.value || 'review:named-reference';
  if (slotKey && [...target.options].some((o) => o.value === slotKey)) target.value = slotKey;
  else if (isReviewOnlyDimension(existingDimension)) {
    const reviewValue = existingDimension.reviewTarget === 'named-reference'
      ? 'review:named-reference'
      : `review:${existingDimension.reviewTarget}:p${existingDimension.reviewPartIndex ?? 0}`;
    if ([...target.options].some((option) => option.value === reviewValue)) target.value = reviewValue;
  }
  else if (existingDimension) {
    const currentSlot = slots.find((s) => slotDimensionId(source, s) === existingDimension.id);
    if (currentSlot && [...target.options].some((o) => o.value === currentSlot.key)) target.value = currentSlot.key;
    else target.value = firstProductionTarget || firstReviewTarget;
  } else target.value = firstProductionTarget || firstReviewTarget;

  title.textContent = existingDimension ? 'Assign / correct dimension' : 'Add dimension';
  description.value = existingDimension?.label || '';
  value.value = existingDimension?.valueMm ?? '';

  function syncTarget({ refreshDescription = false } = {}) {
    const review = parseReviewOnlyTarget(target.value);
    if (review) {
      positionFields.hidden = true;
      if (refreshDescription && review.target !== 'named-reference') {
        const definition = reviewTargets.find((option) => option.value === target.value);
        if (definition) description.value = definition.label.split(' — ')[0];
      }
      return;
    }
    const slot = target.value === 'additional' ? null : slotByKey(source, target.value);
    if (slot) description.value = slot.label;
    positionFields.hidden = !slot || slot.kind !== 'position';
    if (slot?.kind === 'position') {
      const previous = previousFeatureForSlot(source, slot);
      reference.innerHTML = positionReferenceOptions(Boolean(previous));
      reference.value = existingDimension?.relativeToFeatureId && previous ? 'previous' : ['centre','edge'].includes(existingDimension?.reference) ? existingDimension.reference : 'centre';
      fillEdgeOptions(fromEdge, slot.axis, existingDimension?.fromEdge || 'unknown');
      fromEdge.disabled = reference.value === 'previous';
    }
  }
  reference.onchange = () => { fromEdge.disabled = reference.value === 'previous'; };
  target.onchange = () => syncTarget({ refreshDescription: true });
  syncTarget();

  addBtn.onclick = () => {
    const numeric = Number(value.value);
    if (!(numeric > 0)) { value.focus(); return; }
    const slot = target.value === 'additional' ? null : slotByKey(source, target.value);
    if (slot?.kind === 'position' && reference.value !== 'previous' && fromEdge.value === 'unknown') { fromEdge.focus(); return; }
    let d = existingDimension;
    if (!d) {
      d = { id: `manual-${id()}`, label: '', role: 'unknown', valueMm: null, reference: 'unknown', fromEdge: 'unknown', rawText: '', confidence: 'manual', confirmed: false };
      source.dimensions.push(d);
    }
    const reviewTarget = parseReviewOnlyTarget(target.value);
    if (reviewTarget) {
      recordReviewOnlyDimension(d, {
        target: reviewTarget.target,
        partIndex: reviewTarget.partIndex,
        label: description.value,
        valueMm: numeric,
      });
      repairGeometryLinks(source);
      invalidateApproval(); dialog.close(); render(); scheduleSave();
      return;
    }
    delete d.reviewOnly; delete d.reviewTarget; delete d.reviewPartIndex;
    d.label = slot?.label || description.value.trim() || 'Additional dimension';
    d.valueMm = numeric;
    d.confirmed = false;
    d.confidence = d.confidence || 'manual';
    if (slot) {
      setSlotDimensionId(source, slot, d.id);
      if (slot.kind === 'size') { d.reference = 'size'; d.fromEdge = 'unknown'; }
      else { d.role = 'position'; applyPositionReference(source, slot, d, reference.value, fromEdge.value); }
    } else {
      d.reference = 'size'; d.fromEdge = 'unknown'; d.role = 'unknown';
    }
    repairGeometryLinks(source);
    invalidateApproval(); dialog.close(); render(); scheduleSave();
  };
  dialog.showModal();
}

function removeManualDimension(source, dimension) {
  if (isFrozen() || dimension.confidence !== 'manual') return;
  unlinkDimension(source, dimension.id);
  source.dimensions = source.dimensions.filter((d) => d.id !== dimension.id);
  invalidateApproval(); render(); scheduleSave();
}

function makeProcessSlotCard(source, slot) {
  const owner = source?.analysis?.parts?.[slot.partIndex]?.features?.[slot.featureIndex];
  const process = ['polished','unpolished'].includes(owner?.cutout_finish) ? { value:owner.cutout_finish, confirmed:Boolean(owner.cutout_finish_confirmed) } : null;
  const card = document.createElement('article');
  card.className = `dimension-row feature-dimension ${process?.confirmed ? 'is-confirmed' : ''}`;
  card.dataset.slotKey = slot.key;
  card.innerHTML = `<div class="dimension-title-row"><strong>${escapeHtml(slot.label)}</strong><span class="parameter-pill process">Process</span></div><p class="small muted">Choose the actual workshop finish. This sets the minimum permitted internal radius.</p>`;
  const select = document.createElement('select');
  select.className = 'dimension-ref';
  select.innerHTML = '<option value="unknown">Choose finish</option><option value="polished">Polished / CNC — minimum R15</option><option value="unpolished">Unpolished — minimum R6</option>';
  select.value = process?.value || 'unknown';
  select.disabled = isFrozen();
  const confirm = document.createElement('button');
  confirm.type = 'button'; confirm.className = `dimension-confirm button ${process?.confirmed ? 'confirmed' : ''}`;
  confirm.textContent = process?.confirmed ? 'Confirmed ✓' : 'Confirm'; confirm.disabled = isFrozen();
  select.addEventListener('change', () => {
    owner.cutout_finish = select.value;
    owner.cutout_finish_confirmed = false;
    card.classList.remove('is-confirmed'); confirm.classList.remove('confirmed'); confirm.textContent = 'Confirm';
    invalidateApproval(); renderRelease(); renderDigitalDrawing(source); scheduleSave();
  });
  confirm.addEventListener('click', () => {
    if (!['polished','unpolished'].includes(select.value)) { select.focus(); return; }
    owner.cutout_finish = select.value; owner.cutout_finish_confirmed = true;
    invalidateApproval(); render(); scheduleSave();
  });
  card.append(select, confirm);
  return card;
}

function makeSlotCard(source, slot) {
  const d = dimensionForSlot(source, slot);
  const card = document.createElement('article');
  card.className = `dimension-row feature-dimension ${d?.confirmed ? 'is-confirmed' : ''}`;
  card.dataset.slotKey = slot.key;
  if (!d) {
    card.classList.add('missing-dimension');
    card.innerHTML = `<div class="dimension-title-row"><strong>${escapeHtml(slot.label)}</strong><span class="parameter-pill ${slot.kind}">${slot.kind === 'size' ? 'Size' : 'Position'}</span></div><p class="small muted">No figured value is currently linked to this required geometry parameter.</p>`;
    const add = document.createElement('button'); add.type = 'button'; add.className = 'button quiet full'; add.textContent = 'Add value'; add.disabled = isFrozen(); add.addEventListener('click', () => openDimensionDialog({ slotKey: slot.key }));
    card.appendChild(add);
    return card;
  }

  const titleRow = document.createElement('div'); titleRow.className = 'dimension-title-row';
  titleRow.innerHTML = `<strong>${escapeHtml(slot.label)}</strong><span class="parameter-pill ${slot.kind}">${slot.kind === 'size' ? 'Size' : 'Position'}</span>`;
  card.appendChild(titleRow);

  const valueWrap = document.createElement('div'); valueWrap.className = 'dimension-value-wrap feature-value';
  const value = document.createElement('input'); value.className = 'dimension-value'; value.type = 'number'; value.min = '0'; value.step = '0.01'; value.inputMode = 'decimal'; value.value = d.valueMm ?? ''; value.disabled = isFrozen();
  const unit = document.createElement('span'); unit.textContent = 'mm'; valueWrap.append(value, unit); card.appendChild(valueWrap);

  let ref = null;
  let fromEdge = null;
  if (slot.kind === 'position') {
    const controls = document.createElement('div'); controls.className = 'position-controls';
    const canUsePrevious = Boolean(previousFeatureForSlot(source, slot));
    ref = document.createElement('select'); ref.className = 'dimension-ref'; ref.innerHTML = positionReferenceOptions(canUsePrevious); ref.value = d.relativeToFeatureId && canUsePrevious ? 'previous' : d.reference || 'unknown'; ref.disabled = isFrozen();
    fromEdge = document.createElement('select'); fromEdge.className = 'dimension-from-edge'; fillEdgeOptions(fromEdge, slot.axis, d.fromEdge || 'unknown'); fromEdge.disabled = isFrozen();
    if (ref.value === 'previous') fromEdge.disabled = true;
    controls.append(ref, fromEdge); card.appendChild(controls);
  }

  const actions = document.createElement('div'); actions.className = 'dimension-card-actions';
  const confirmBtn = document.createElement('button'); confirmBtn.type = 'button'; confirmBtn.className = `dimension-confirm button ${d.confirmed ? 'confirmed' : ''}`; confirmBtn.textContent = d.confirmed ? 'Confirmed ✓' : 'Confirm'; confirmBtn.disabled = isFrozen(); actions.appendChild(confirmBtn);
  if (d.confidence === 'manual') {
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button quiet dimension-remove'; remove.textContent = 'Remove'; remove.disabled = isFrozen(); remove.addEventListener('click', () => removeManualDimension(source, d)); actions.appendChild(remove);
  }
  card.appendChild(actions);

  const meta = document.createElement('small'); meta.className = 'dimension-meta';
  meta.textContent = d.confidence === 'manual'
    ? 'Manually added'
    : d.confidence === 'derived'
      ? 'Calculated from analysed geometry · confirm against the source'
      : `AI read: ${d.rawText || d.valueMm || '—'} · confidence ${d.confidence || 'unknown'}`;
  card.appendChild(meta);

  function updateFromInputs() {
    if (isFrozen()) return;
    const numeric = Number(value.value); d.valueMm = Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    if (slot.kind === 'size') { d.reference = 'size'; d.fromEdge = 'unknown'; }
    else { applyPositionReference(source, slot, d, ref.value, fromEdge.value); fromEdge.disabled = isFrozen() || ref.value === 'previous'; }
    d.confirmed = false;
    repairGeometryLinks(source); invalidateApproval(); renderRelease(); scheduleSave(); renderDigitalDrawing(source);
    confirmBtn.textContent = 'Confirm'; confirmBtn.classList.remove('confirmed'); card.classList.remove('is-confirmed');
  }
  value.addEventListener('change', updateFromInputs);
  ref?.addEventListener('change', updateFromInputs);
  fromEdge?.addEventListener('change', updateFromInputs);

  confirmBtn.addEventListener('click', () => {
    const numeric = Number(value.value);
    if (!(numeric > 0)) { value.focus(); return; }
    d.valueMm = numeric;
    if (slot.kind === 'size') { d.reference = 'size'; d.fromEdge = 'unknown'; }
    else {
      if (!['centre','edge','previous'].includes(ref.value)) { ref.focus(); return; }
      if (ref.value !== 'previous' && fromEdge.value === 'unknown') { fromEdge.focus(); return; }
      applyPositionReference(source, slot, d, ref.value, fromEdge.value);
    }
    d.confirmed = true; repairGeometryLinks(source); invalidateApproval(); render(); scheduleSave();
  });
  return card;
}

function setAllFeatureFinishes(value) {
  const source=activeSource(); if(!source?.analysis||isFrozen())return;
  for(const {feature} of finishFeatures(source)){feature.cutout_finish=value;feature.cutout_finish_confirmed=true;}
  invalidateApproval();render();scheduleSave();
}

function manufacturingSettingsReady(source) {
  if (!source?.manufacturingControlsV1) return true;
  return Number(source?.glassThicknessMm) > 0
    && typeof source?.toughened === 'boolean';
}

function renderManufacturingSettings(source) {
  els.manufacturingSettings.hidden=!source;
  if(!source){els.bulkFinishControls.hidden=true;return;}
  els.toughenedGlass.value=source.toughened===true?'yes':source.toughened===false?'no':'';
  els.glassThickness.value=source.glassThicknessMm||'';
  els.toughenedGlass.disabled=isFrozen();
  els.glassThickness.disabled=isFrozen();
  els.manufacturingSettingsMessage.textContent=manufacturingSettingsReady(source)
    ? source.toughened?'Toughened-glass safety checks will be applied.':'Thickness recorded. Toughened-glass clearance checks will not be applied.'
    :'Enter the thickness and select toughened or not toughened before running analysis.';
  els.bulkFinishControls.hidden=!source.analysis||finishFeatures(source).length===0;
  els.polishAllBtn.disabled=isFrozen();els.unpolishedAllBtn.disabled=isFrozen();
}

function clearGeometryPreview() {
  els.geometryPreview.replaceChildren();
  els.geometryPreview.hidden = true;
  els.geometryPlaceholder.hidden = false;
}

function renderDigitalDrawing(source) {
  if (!els.geometryPreview || !els.geometryPlaceholder || !els.geometryState) return;
  if (!source?.analysis) {
    clearGeometryPreview(); els.geometryState.textContent = 'Clean geometry will appear as dimensions are confirmed.'; els.geometryState.className = 'ai-state geometry-state'; return;
  }
  repairGeometryLinks(source);
  const svg = reviewDrawingSvg(source);
  clearGeometryPreview();
  if (svg) {
    const template = document.createElement('template');
    template.innerHTML = svg.trim();
    const svgElement = template.content.firstElementChild;
    if (svgElement?.localName === 'svg') els.geometryPreview.appendChild(svgElement);
    els.geometryPreview.hidden = false;
    els.geometryPlaceholder.hidden = true;
  }
  const stats = reviewStats(source);
  const geometry = stats.total && stats.confirmed === stats.total ? productionGeometry(source) : { ok: false, errors: [] };
  if (geometry.ok) {
    els.geometryState.textContent = `Deterministic geometry ready · ${geometry.parts.length} part${geometry.parts.length === 1 ? '' : 's'}. Confirmed measurements are shown on the digital drawing.`;
    els.geometryState.className = 'ai-state geometry-state ok';
  } else if (stats.confirmed === stats.total && stats.total) {
    els.geometryState.textContent = `Geometry blocked: ${geometry.errors?.[0] || 'A required geometry relationship is unresolved.'}`;
    els.geometryState.className = 'ai-state geometry-state error';
  } else {
    els.geometryState.textContent = `Digital drawing updating · ${stats.confirmed}/${stats.total} production parameters confirmed.`;
    els.geometryState.className = 'ai-state geometry-state';
  }
}

function renderSources() {
  els.sourceStrip.innerHTML = '';
  els.sourceEmpty.hidden = state.sources.length > 0;
  els.sourceCount.textContent = `${state.sources.length} drawing${state.sources.length === 1 ? '' : 's'}`;
  state.sources.forEach((source, index) => {
    repairGeometryLinks(source);
    const stats = reviewStats(source);
    const ready=sourceReady(source);
    const shapeConflict=Boolean(stats.total&&stats.confirmed===stats.total&&!ready);
    const card = document.createElement('button'); card.type = 'button'; card.className = `source-card ${source.id === state.activeSourceId ? 'active' : ''}`;
    card.dataset.sourceId = source.id;
    const statusClass = source.analysisStatus === 'error'||shapeConflict ? 'error' : ['uploading','analysing'].includes(source.analysisStatus) ? 'working' : ready ? 'ready' : '';
    let status = ready ? 'Confirmed' : source.analysisStatus === 'uploading' ? 'Uploading…' : source.analysisStatus === 'analysing' ? 'AI analysing…' : source.analysisStatus === 'error' ? 'Error' : source.analysisStatus === 'awaiting' ? 'Awaiting AI' : shapeConflict ? `${stats.confirmed}/${stats.total} measurements confirmed · shape conflict` : `${stats.confirmed}/${stats.total} production confirmed`;
    card.innerHTML = `${source.previewUrl ? `<img src="${escapeHtml(source.previewUrl)}" alt="">` : `<span class="source-preview-placeholder">${source.kind === 'manual' ? 'MAN' : 'PDF'}</span>`}<span><strong>${drawingLabel(source, index)}</strong><small>${escapeHtml(source.name)}</small><em class="${statusClass}">${status}</em></span>`;
    card.addEventListener('click', () => { state.activeSourceId = source.id; render(); });
    if (!isFrozen()) {
      const remove = document.createElement('span'); remove.className = 'source-remove'; remove.textContent = '×'; remove.title = 'Remove drawing';
      remove.addEventListener('click', (e) => { e.stopPropagation(); removeSource(source.id); }); card.appendChild(remove);
    }
    els.sourceStrip.appendChild(card);
  });
}

function renderDimensions() {
  const source = activeSource();
  els.dimensionList.innerHTML = '';
  els.addCorrectionBtn.disabled = !source || isFrozen();
  renderManufacturingSettings(source);
  els.analyseBtn.disabled = !source || isFrozen() || !source.fileKey || !manufacturingSettingsReady(source) || ['uploading','analysing'].includes(source.analysisStatus);

  if (!source) {
    els.activeSourceTitle.textContent = 'Select a drawing';
    els.activeSourceMeta.textContent = 'AI proposes the geometry; each production parameter is confirmed against the source.';
    els.drawingPreview.hidden = true; els.drawingPlaceholder.hidden = false;
    renderDigitalDrawing(null);
    els.dimensionEmpty.hidden = false; els.aiState.textContent = 'Awaiting analysis'; els.reviewProgress.textContent = '0 / 0 confirmed'; return;
  }

  repairGeometryLinks(source);
  const index = state.sources.indexOf(source);
  els.activeSourceTitle.textContent = `${drawingLabel(source, index)} · ${source.name}`;
  els.analyseBtn.textContent=source.analysis?'Analyse again':'Analyse drawing';
  const pageInfo = source.pageCount > 1 ? ` · ${source.pageCount} PDF pages` : '';
  els.activeSourceMeta.textContent = `Confirm each production parameter against the source${pageInfo}. Size measurements never need an edge selector; positions explicitly use centre/edge and an outer reference edge.`;
  if (source.previewUrl) { els.drawingPreview.src = source.previewUrl; els.drawingPreview.hidden = false; els.drawingPlaceholder.hidden = true; }
  else { els.drawingPreview.hidden = true; els.drawingPlaceholder.hidden = false; els.drawingPlaceholder.textContent = source.kind === 'manual' ? 'Measurements entered manually' : 'Source preview unavailable'; }
  renderDigitalDrawing(source);
  const stats = reviewStats(source);

  if (source.analysisStatus === 'error') els.aiState.textContent = `Analysis/upload error: ${source.error || 'unknown error'}`;
  else if (source.analysisStatus === 'uploading') els.aiState.textContent = 'Uploading to shared job…';
  else if (source.analysisStatus === 'analysing') els.aiState.textContent = 'Sol is analysing this drawing in the background…';
  else if (source.analysisStatus === 'awaiting') els.aiState.textContent = 'Ready for AI analysis';
  else if (sourceReady(source)) els.aiState.textContent = 'All production parameters confirmed';
  else els.aiState.textContent = 'Customer review required';
  els.aiState.className = `ai-state ${sourceReady(source) ? 'ok' : source.analysisStatus === 'error' ? 'error' : ['review','needs-review'].includes(source.analysisStatus) ? 'warn' : ''}`;
  els.reviewProgress.textContent = `${stats.confirmed} / ${stats.total} confirmed`;
  els.dimensionEmpty.hidden = stats.total > 0 || source.dimensions.length > 0;

  const uncertainties = Array.isArray(source.analysis?.uncertainties) ? source.analysis.uncertainties.filter(Boolean) : [];
  if (uncertainties.length) {
    const questions = document.createElement('section');
    questions.className = 'feature-group auxiliary-group analysis-questions';
    questions.innerHTML = `<div class="feature-group-head"><strong>Clarification needed</strong><span>${uncertainties.length}</span></div>${uncertainties.map((question) => `<p class="small"><strong>${escapeHtml(question)}</strong></p>`).join('')}<p class="small muted">Check the proposed drawing and correct only the affected measurement below.</p>`;
    els.dimensionList.appendChild(questions);
  }

  const quantities = (source.analysis?.parts || []).map((part) => ({ label: part.label || part.id || 'Panel', ...panelQuantity(part) }));
  if (quantities.some(({ status }) => status !== 'not-stated')) {
    const group = document.createElement('section');
    group.className = 'feature-group auxiliary-group panel-quantities';
    group.innerHTML = '<div class="feature-group-head"><strong>Panel quantities</strong></div>';
    quantities.forEach(({ label, status, count }, index) => {
      const part = source.analysis.parts[index];
      const text = status === 'stated' ? `${count} ${count === 1 ? 'pane' : 'panes'}` : status === 'check' ? 'Check source drawing and reanalyse' : '1 pane (one drawn; no count written)';
      const row = document.createElement('p');
      row.className = 'small';
      row.innerHTML = `<strong>${escapeHtml(label)}:</strong> ${escapeHtml(text)}`;
      if (status === 'stated') {
        const labelEl = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = paneCount(source, part, index).checked;
        input.disabled = isFrozen();
        input.addEventListener('change', () => {
          source.paneCountChecks ||= [];
          source.paneCountChecks[index] = input.checked ? { partId: part.id, count } : null;
          invalidateApproval(); render(); scheduleSave();
        });
        labelEl.append(input, ' Count verified against drawing');
        row.append(document.createElement('br'), labelEl);
      }
      group.appendChild(row);
    });
    const note = document.createElement('p');
    note.className = 'small muted';
    note.textContent = 'One DXF per shape. The signed schedule and filename state how many panes to make.';
    group.appendChild(note);
    els.dimensionList.appendChild(group);
  }

  const grouped = new Map();
  for (const slot of stats.slots) {
    if (!grouped.has(slot.section)) grouped.set(slot.section, []);
    grouped.get(slot.section).push(slot);
  }
  for (const [section, slots] of grouped) {
    const group = document.createElement('section'); group.className = 'feature-group';
    group.dataset.reviewGroup = slots.every(isPerimeterSlot) ? 'perimeter' : 'features';
    const heading = document.createElement('div'); heading.className = 'feature-group-head'; heading.innerHTML = `<strong>${escapeHtml(section)}</strong><span>${slots.filter((slot) => dimensionReadyForSlot(slot, dimensionForSlot(source, slot))).length}/${slots.length}</span>`; group.appendChild(heading);
    for (const slot of slots) group.appendChild(makeSlotCard(source, slot));
    els.dimensionList.appendChild(group);
  }

  const finishes=finishFeatures(source);
  if(finishes.length){
    const group=document.createElement('section');group.className='feature-group';group.dataset.reviewGroup='features';
    const confirmed=finishes.filter(({feature})=>feature.cutout_finish_confirmed&&['polished','unpolished'].includes(feature.cutout_finish)).length;
    group.innerHTML=`<div class="feature-group-head"><strong>Cut-out finishes</strong><span>${confirmed}/${finishes.length}</span></div>`;
    for(const item of finishes)group.appendChild(makeProcessSlotCard(source,{...item,key:`p${item.partIndex}:f${item.featureIndex}:finish`,label:`${item.feature.id||`Cut-out ${item.featureIndex+1}`} edge finish`}));
    els.dimensionList.appendChild(group);
  }

  const extras = unlinkedDimensions(source).filter((d) => !(d.confidence === 'manual' && !(Number(d.valueMm) > 0)));
  if (extras.length) {
    const extraGroup = document.createElement('section'); extraGroup.className = 'feature-group auxiliary-group';
    const heading = document.createElement('div'); heading.className = 'feature-group-head'; heading.innerHTML = `<strong>Other reads</strong><span>Do not block DXF</span>`; extraGroup.appendChild(heading);
    for (const d of extras) {
      const row = document.createElement('div'); row.className = 'unlinked-read';
      row.innerHTML = `<span><strong>${escapeHtml(d.label || 'Unlinked dimension')}</strong><small>${escapeHtml(d.rawText || `${d.valueMm ?? '—'} mm`)} · ${escapeHtml(d.confidence || 'unknown')} confidence</small></span>`;
      const actions = document.createElement('div'); actions.className = 'unlinked-actions';
      const assign = document.createElement('button'); assign.type = 'button'; assign.className = 'button quiet'; assign.textContent = 'Assign'; assign.disabled = isFrozen(); assign.addEventListener('click', () => openDimensionDialog({ existingDimension: d })); actions.appendChild(assign);
      if (d.confidence === 'manual') { const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button quiet'; remove.textContent = 'Remove'; remove.disabled = isFrozen(); remove.addEventListener('click', () => removeManualDimension(source, d)); actions.appendChild(remove); }
      row.appendChild(actions); extraGroup.appendChild(row);
    }
    els.dimensionList.appendChild(extraGroup);
  }

  const reviewOnly = (source.dimensions || []).filter((dimension) => isReviewOnlyDimension(dimension));
  if (reviewOnly.length) {
    const reviewGroup = document.createElement('section'); reviewGroup.className = 'feature-group auxiliary-group review-only-group';
    const heading = document.createElement('div'); heading.className = 'feature-group-head';
    heading.innerHTML = '<strong>Review-only measurements</strong><span>Saved · excluded from DXF</span>';
    reviewGroup.appendChild(heading);
    for (const d of reviewOnly) {
      const row = document.createElement('div'); row.className = 'unlinked-read review-only-read';
      const targetLabel = d.reviewTarget === 'overall-width' ? 'Overall width' : d.reviewTarget === 'overall-height' ? 'Overall height' : 'Reference only';
      row.innerHTML = `<span><strong>${escapeHtml(d.label || targetLabel)}</strong><small>${escapeHtml(d.valueMm ?? '—')} mm · ${escapeHtml(targetLabel)} · does not define DXF geometry</small></span>`;
      const actions = document.createElement('div'); actions.className = 'unlinked-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'button quiet'; edit.textContent = 'Edit'; edit.disabled = isFrozen(); edit.addEventListener('click', () => openDimensionDialog({ existingDimension: d })); actions.appendChild(edit);
      const confirm = document.createElement('button'); confirm.type = 'button'; confirm.className = `button quiet ${d.confirmed ? 'confirmed' : ''}`; confirm.textContent = d.confirmed ? 'Confirmed ✓' : 'Confirm'; confirm.disabled = isFrozen();
      confirm.addEventListener('click', () => { d.confirmed = !d.confirmed; invalidateApproval(); render(); scheduleSave(); }); actions.appendChild(confirm);
      if (d.confidence === 'manual') { const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'button quiet'; remove.textContent = 'Remove'; remove.disabled = isFrozen(); remove.addEventListener('click', () => removeManualDimension(source, d)); actions.appendChild(remove); }
      row.appendChild(actions); reviewGroup.appendChild(row);
    }
    els.dimensionList.appendChild(reviewGroup);
  }
}

async function createConfirmationPdf() {
  if (!jobReady() || isFrozen()) return;
  els.pdfBtn.disabled = true; els.pdfState.textContent = 'Creating confirmation PDF…';
  try {
    const epoch = approvalEpoch;
    const pdfJob = serialisableState();
    const geometry = state.sources.map(productionGeometry);
    pdfJob.paneSchedule = buildPaneSchedule(pdfJob, geometry);
    pdfJob.sources = pdfJob.sources.map((source, index) => ({ ...source, compiledGeometry: geometry[index] }));
    const bytes = await buildConfirmationPdf(pdfJob);
    const name = `${(els.jobRef.value.trim() || state.id).replace(/[^A-Za-z0-9_-]+/g, '-')}-rev-${state.revision}-confirmation.pdf`;
    const fileId = `confirmation-r${state.revision}-${id()}.pdf`;
    const file = new File([bytes], name, { type: 'application/pdf' });
    const result = await uploadFile(file, fileId, 'confirmation-pdf', pdfJob.revision, pdfJob.id);
    if (approvalEpoch !== epoch || state.id !== pdfJob.id || state.revision !== pdfJob.revision || isFrozen()) {
      throw new Error('The drawing changed while the PDF was being made. Create a new confirmation PDF.');
    }
    state.confirmationPdf = { fileId, fileKey: result.fileKey, name, url: result.url, paneSchedule: pdfJob.paneSchedule, createdAt: new Date().toISOString() };
    state.signedProof = null; els.customerConfirmed.checked = false; state.customerConfirmed = false; state.outcome = null; state.dxfFiles = [];
    await saveJob({ immediate: true }); render();
    const localUrl = URL.createObjectURL(file); window.open(localUrl, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(localUrl), 120000);
  } catch (error) {
    els.pdfState.textContent = `Could not create/save PDF: ${error.message}`; els.pdfState.className = 'signed-state error';
  } finally { renderRelease(); }
}

async function attachSignedProof(file) {
  if (!file || isFrozen() || !state.confirmationPdf?.fileKey) return;
  els.signedState.textContent = 'Saving signed confirmation…';
  try {
    const jobId = state.id, revision = state.revision, signedFor = state.confirmationPdf.fileId;
    const ext = extensionFor(file);
    const fileId = `signed-r${state.revision}-${id()}.${ext}`;
    const result = await uploadFile(file, fileId, 'signed-confirmation', revision, jobId);
    if (state.id !== jobId || state.revision !== revision || state.confirmationPdf?.fileId !== signedFor || isFrozen()) {
      throw new Error('The confirmation PDF changed. Attach the signature for the current PDF.');
    }
    state.signedProof = { fileId, fileKey: result.fileKey, name: file.name || `signed-confirmation.${ext}`, url: result.url, capturedAt: new Date().toISOString() };
    await saveJob({ immediate: true }); render();
  } catch (error) {
    els.signedState.textContent = `Signed photo could not be saved: ${error.message}`; els.signedState.className = 'signed-state error';
  }
}

async function generateDxfFiles() {
  const generated = [];
  const job = serialisableState();
  const epoch = approvalEpoch;
  const geometry = state.sources.map(productionGeometry);
  const rows = buildPaneSchedule(job, geometry);
  const matchesApproval = () => JSON.stringify(rows) === JSON.stringify(state.confirmationPdf?.paneSchedule)
    && approvalEpoch === epoch && state.id === job.id && state.revision === job.revision && canApprove();
  if (!matchesApproval()) throw new Error('The signed pane schedule has changed or is missing. Create a fresh confirmation PDF and obtain a new signature.');
  for (const row of rows) {
    const part = geometry[row.drawing-1].parts[row.part-1];
    const fileId = `dxf-r${job.revision}-${row.sourceId}-${row.part}.dxf`;
    const file = new File([buildDxf(part.entities)], row.filename, { type: 'application/dxf' });
    const uploaded = await uploadFile(file, fileId, 'dxf', job.revision, job.id);
    generated.push({ fileId, fileKey: uploaded.fileKey, name: row.filename, url: uploaded.url, sourceId: row.sourceId, partId: row.partId, quantity: row.count, createdAt: new Date().toISOString() });
  }
  const name = 'pane-schedule.csv';
  const fileId = `pane-schedule-r${job.revision}.csv`;
  const manifest = await uploadFile(new File([paneScheduleCsv(rows)], name, { type: 'text/csv' }), fileId, 'pane-schedule', job.revision, job.id);
  if (!matchesApproval()) throw new Error('The approved revision changed while the pack was being generated.');
  state.paneScheduleFile = { fileId, fileKey: manifest.fileKey, name, url: manifest.url };
  state.dxfFiles = generated;
  return generated;
}

async function lockJob(outcome) {
  if (!canApprove() || isFrozen() || releaseInProgress) return;
  releaseInProgress = true;
  const targetJob = state.id;
  const targetRev = state.revision;
  renderRelease();
  const previousStatus = state.status;
  const previousOutcome = state.outcome;
  els.releaseMessage.textContent = 'Generating deterministic DXF file(s)…';
  try {
    await generateDxfFiles();
    state.status = 'locked'; state.outcome = outcome; state.customerConfirmed = true;
    setEditable(false); render();
    const saved = await saveJob({ immediate: true });
    if (!saved) throw new Error('The locked revision could not be saved to shared storage.');
    cacheLocal(); render();
  } catch (error) {
    if (state.id === targetJob && state.revision === targetRev) {
      state.status = previousStatus; state.outcome = previousOutcome; state.dxfFiles = [];
      state.paneScheduleFile = null; setEditable(true); render();
    }
    els.releaseMessage.textContent = `Release blocked: ${error.message}`;
  } finally {
    releaseInProgress = false;
    els.productionBtn.disabled = !canApprove() || isFrozen();
    els.exportChoiceBtn.disabled = !canApprove() || isFrozen();
  }
}

function renderRelease() {
  state.customerConfirmed = Boolean(els.customerConfirmed.checked);
  const frozen = isFrozen();
  els.pdfBtn.disabled = !jobReady() || frozen || !backendOnline;
  els.productionBtn.disabled = !canApprove() || frozen || releaseInProgress;
  els.exportChoiceBtn.disabled = !canApprove() || frozen || releaseInProgress;
  els.newRevisionBtn.hidden = !frozen;
  els.sendBtn.hidden = state.status !== 'locked';
  els.sendBtn.disabled = state.status !== 'locked' || !state.dxfFiles.length;
  els.purgeJobBtn.hidden = !frozen;

  if (els.dxfState) {
    els.dxfState.textContent = state.dxfFiles.length ? `${state.dxfFiles.length} deterministic DXF file${state.dxfFiles.length === 1 ? '' : 's'} prepared.` : 'DXF files are generated only when the signed revision is released.';
    els.dxfState.className = `signed-state ${state.dxfFiles.length ? 'ok' : ''}`;
  }

  if (els.releaseDownloads) {
    els.releaseDownloads.innerHTML = '';
    const refs = state.status === 'locked'
      ? [...state.dxfFiles, state.paneScheduleFile, state.confirmationPdf, state.outcome === 'production' ? state.signedProof : null].filter(Boolean)
      : [];
    if (state.dxfFiles.length) {
      const zipButton = document.createElement('button');
      zipButton.type = 'button';
      zipButton.className = 'button primary full';
      zipButton.textContent = `Download DXF ZIP · ${state.dxfFiles.length} drawing${state.dxfFiles.length === 1 ? '' : 's'}`;
      zipButton.addEventListener('click', async () => {
        zipButton.disabled = true;
        zipButton.textContent = 'Preparing DXF ZIP…';
        try {
          const bytes = await zipFromRefs([...state.dxfFiles, state.paneScheduleFile].filter(Boolean));
          const safeJob = (els.jobRef.value.trim() || state.id).replace(/[^A-Za-z0-9_-]+/g, '-');
          saveZip(bytes, `${safeJob}-r${state.revision}-DXF.zip`);
          els.releaseMessage.textContent = 'DXF ZIP downloaded. Extract it in Android Files, then open the DXF in your CAD app.';
          els.releaseMessage.classList.remove('error');
        } catch (error) {
          els.releaseMessage.textContent = `DXF ZIP failed: ${error.message}`;
          els.releaseMessage.classList.add('error');
        } finally {
          zipButton.disabled = false;
          zipButton.textContent = `Download DXF ZIP · ${state.dxfFiles.length} drawing${state.dxfFiles.length === 1 ? '' : 's'}`;
        }
      });
      els.releaseDownloads.appendChild(zipButton);
    }
    for (const ref of refs.filter((item) => !/\.dxf$/i.test(item.name))) {
      const link = document.createElement('a');
      link.className = 'button quiet full';
      link.href = ref.url;
      link.download = ref.name;
      const kind = /\.csv$/i.test(ref.name) ? 'pane schedule' : /\.dxf$/i.test(ref.name) ? 'DXF' : /\.pdf$/i.test(ref.name) ? 'confirmation PDF' : 'signed confirmation';
      link.textContent = `Download ${kind} · ${ref.name}`;
      els.releaseDownloads.appendChild(link);
    }
    els.releaseDownloads.hidden = refs.length === 0;
  }

  if (state.status === 'locked') {
    els.releaseMessage.textContent = state.dxfFiles.length ? `Revision ${state.revision} locked. Use Share job pack to send or save the approved files.` : `Revision ${state.revision} is locked but has no DXF output.`;
  } else if (!backendOnline) {
    els.releaseMessage.textContent = 'Shared storage must be online before approval or release.';
  } else if (!jobReady()) {
    els.releaseMessage.textContent = 'Confirm every required production parameter and resolve the deterministic geometry first.';
  } else if (!state.confirmationPdf?.fileKey || !Array.isArray(state.confirmationPdf.paneSchedule)) {
    els.releaseMessage.textContent = 'Create the confirmation PDF with the pane schedule, then have the customer sign it.';
  } else if (!state.signedProof?.fileKey) {
    els.releaseMessage.textContent = 'Photograph the signed confirmation and attach it to this revision.';
  } else if (!els.customerConfirmed.checked) {
    els.releaseMessage.textContent = 'Tick the customer confirmation after checking the signed sheet.';
  } else {
    els.releaseMessage.textContent = 'Signed confirmation is stored. Ready to generate DXF files and lock this revision.';
  }
}

async function purgeCurrentJob(code, reset) {
  els.deleteCodeError.textContent = 'Deleting…';
  try {
    await apiJson(`${API.jobs}?${new URLSearchParams({ id: state.id, permanent: 'true' })}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    try { localStorage.removeItem(CACHE_KEY); } catch {}
    els.deleteCodeDialog.close(); newJob(true); els.saveState.textContent = 'Job permanently deleted from Quick DXF.'; await refreshJobs();
  } catch (error) { reset(); els.deleteCodeError.textContent = error.message; }
}

function render() {
  const statusText = state.status === 'sent' ? 'Sent' : state.status === 'locked' ? 'Locked' : 'Draft';
  els.revisionBadge.textContent = `Revision ${state.revision} · ${statusText}`;
  els.revisionBadge.className = `badge ${state.status === 'draft' ? '' : 'neutral'}`;
  renderSources(); renderDimensions();
  els.pdfState.textContent = state.confirmationPdf ? `Confirmation PDF saved · ${state.confirmationPdf.name}` : 'No confirmation PDF created for this revision.';
  els.pdfState.className = `signed-state ${state.confirmationPdf ? 'ok' : ''}`;
  els.signedState.textContent = state.signedProof ? `Signed confirmation saved · ${state.signedProof.name}` : 'No signed confirmation attached.';
  els.signedState.className = `signed-state ${state.signedProof ? 'ok' : ''}`;
  setEditable(!isFrozen()); renderRelease();
}

function restoreEmergencyCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (cached?.id && cached?.status === 'draft') hydrateJob(cached);
    else els.jobDate.value = nowDate();
  } catch { els.jobDate.value = nowDate(); }
}

[els.jobRef, els.customerName, els.customerEmail, els.staffName, els.jobDate].forEach((el) => el.addEventListener('input', () => {
  if (isFrozen()) return;
  invalidateApproval(); renderRelease(); scheduleSave();
}));
els.jobSearch.addEventListener('input', () => { clearTimeout(els.jobSearch._timer); els.jobSearch._timer = setTimeout(refreshJobs, 350); });
els.refreshJobsBtn.addEventListener('click', refreshJobs);
els.logoutBtn.addEventListener('click', logout);
els.saveJobBtn.addEventListener('click', () => saveJob({ immediate: true }));
els.newJobBtn.addEventListener('click', () => newJob(false));
els.newRevisionBtn.addEventListener('click', newRevision);
els.cameraInput.addEventListener('change', async (e) => { await addFiles([...e.target.files]); e.target.value = ''; });
els.fileInput.addEventListener('change', async (e) => { await addFiles([...e.target.files]); e.target.value = ''; });
els.manualDrawingBtn.addEventListener('click', openManualDrawing);
els.manualProfileType.addEventListener('change', syncManualProfileType);
els.addManualCutoutBtn.addEventListener('click', () => addManualCutoutRow());
els.addCornerCutoutBtn.addEventListener('click', addCornerCutoutRow);
els.addEdgeNotchBtn.addEventListener('click', addEdgeNotchRow);
els.manualDrawingForm.addEventListener('submit', createManualDrawing);
document.querySelectorAll('[data-close-manual]').forEach((button) => button.addEventListener('click', () => els.manualDrawingDialog.close()));
els.analyseBtn.addEventListener('click', () => analyseSource());
els.toughenedGlass.addEventListener('change',()=>{
  const source=activeSource();if(!source||isFrozen())return;
  source.toughened=els.toughenedGlass.value==='yes'?true:els.toughenedGlass.value==='no'?false:null;
  invalidateApproval();render();scheduleSave();
});
els.glassThickness.addEventListener('change',()=>{
  const source=activeSource();if(!source||isFrozen())return;
  const value=Number(els.glassThickness.value);source.glassThicknessMm=value>0?value:null;
  invalidateApproval();render();scheduleSave();
});
els.polishAllBtn.addEventListener('click',()=>setAllFeatureFinishes('polished'));
els.unpolishedAllBtn.addEventListener('click',()=>setAllFeatureFinishes('unpolished'));
els.addCorrectionBtn.addEventListener('click', () => openDimensionDialog());
els.pdfBtn.addEventListener('click', createConfirmationPdf);
els.signedInput.addEventListener('change', async (e) => { await attachSignedProof(e.target.files?.[0]); e.target.value = ''; });
els.customerConfirmed.addEventListener('change', () => { state.customerConfirmed = els.customerConfirmed.checked; renderRelease(); scheduleSave(); });
els.productionBtn.addEventListener('click', () => lockJob('production'));
els.exportChoiceBtn.addEventListener('click', () => lockJob('export'));
els.purgeJobBtn.addEventListener('click', () => { els.deleteCodeError.textContent = ''; deleteKeypad.reset(); els.deleteCodeDialog.showModal(); });
document.querySelectorAll('[data-close-delete]').forEach((button) => button.addEventListener('click', () => els.deleteCodeDialog.close()));

restoreEmergencyCache();
render();
const loginKeypad = makeKeypad(els.accessKeypad, els.accessDisplay, login, { submitLabel: 'Sign in' });
const deleteKeypad = makeKeypad(els.deleteKeypad, els.deleteCodeDisplay, purgeCurrentJob);
els.accessForm.addEventListener('submit', (event) => event.preventDefault());
els.deleteCodeForm.addEventListener('submit', (event) => event.preventDefault());
initialiseAccess();
