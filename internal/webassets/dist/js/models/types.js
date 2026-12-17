/**
 * Built-in default template calibrated directly from the Heuser College
 * A4 exam cover sheet (15-cell First/Middle/Last Name rows + 10-cell Student ID row
 * + top-left HEUSER COLLEGE printed logo anchor).
 */
export const HEUSER_DEFAULT_TEMPLATE = {
  id: "heuser-college-exam-v1",
  name: "Heuser College — Exam Cover Sheet (15-cell Name, 10-cell ID)",
  version: 1,
  pageAspectRatio: 0.707,
  orientation: "portrait",
  idPattern: "^\\d{10}$",
  idPrefix: "202",
  createdAt: "2026-12-17T00:00:00.000Z",
  updatedAt: "2026-12-17T00:00:00.000Z",
  anchorPatch: null, // Optional grayscale patch captured from a reference scan
  regions: [
    {
      id: "reg_anchor_logo",
      kind: "anchor",
      label: "heuser_logo_anchor",
      rect: { x: 0.095, y: 0.042, width: 0.225, height: 0.078 },
      inset: 0,
    },
    {
      id: "reg_first_name",
      kind: "name",
      label: "first_name",
      order: 1,
      cellCount: 15,
      inset: 10,
      rect: { x: 0.298, y: 0.147, width: 0.585, height: 0.025 },
    },
    {
      id: "reg_middle_name",
      kind: "name",
      label: "middle_name",
      order: 2,
      cellCount: 15,
      inset: 10,
      rect: { x: 0.298, y: 0.189, width: 0.585, height: 0.025 },
    },
    {
      id: "reg_last_name",
      kind: "name",
      label: "last_name",
      order: 3,
      cellCount: 15,
      inset: 10,
      rect: { x: 0.297, y: 0.230, width: 0.585, height: 0.025 },
    },
    {
      id: "reg_student_id",
      kind: "student_id",
      label: "student_id",
      order: 4,
      cellCount: 10,
      inset: 12,
      rect: { x: 0.296, y: 0.302, width: 0.390, height: 0.025 },
    },
  ],
};

export const GENERIC_SINGLE_NAME_TEMPLATE = {
  id: "generic-cover-v1",
  name: "Generic Cover Sheet (Single Name + 8-digit ID)",
  version: 1,
  pageAspectRatio: 0.707,
  orientation: "portrait",
  idPattern: "^\\d{6,12}$",
  createdAt: "2026-12-17T00:00:00.000Z",
  updatedAt: "2026-12-17T00:00:00.000Z",
  anchorPatch: null,
  regions: [
    {
      id: "reg_gen_anchor",
      kind: "anchor",
      label: "header_anchor",
      rect: { x: 0.08, y: 0.04, width: 0.25, height: 0.08 },
      inset: 0,
    },
    {
      id: "reg_gen_name",
      kind: "name",
      label: "full_name",
      order: 1,
      cellCount: 0,
      inset: 8,
      rect: { x: 0.25, y: 0.18, width: 0.62, height: 0.045 },
    },
    {
      id: "reg_gen_id",
      kind: "student_id",
      label: "student_id",
      order: 2,
      cellCount: 8,
      inset: 10,
      rect: { x: 0.25, y: 0.25, width: 0.42, height: 0.04 },
    },
  ],
};

export const STATUS_PRIORITY = {
  processing_error: 1,
  alignment_review_required: 2,
  roster_conflict: 3,
  duplicate_identity: 4,
  missing_id: 5,
  invalid_id_length: 6,
  missing_name: 7,
  review_required: 8,
  queued: 9,
  processing: 10,
  ready: 11,
  exported: 12,
  export_error: 0,
};

export const STATUS_LABELS = {
  queued: { text: "Queued", cls: "badge-neutral" },
  processing: { text: "Processing...", cls: "badge-info" },
  ready: { text: "Ready", cls: "badge-ok" },
  review_required: { text: "Review Required", cls: "badge-warn" },
  alignment_review_required: { text: "Alignment Review", cls: "badge-warn" },
  missing_name: { text: "Missing Name", cls: "badge-warn" },
  missing_id: { text: "Missing ID", cls: "badge-warn" },
  invalid_id_length: { text: "Invalid ID Length", cls: "badge-warn" },
  roster_conflict: { text: "Roster Conflict", cls: "badge-err" },
  duplicate_identity: { text: "Duplicate Identity", cls: "badge-err" },
  processing_error: { text: "Error", cls: "badge-err" },
  exported: { text: "Exported", cls: "badge-ok" },
  export_error: { text: "Export Error", cls: "badge-err" },
};

export function createDocumentResult(entry, index) {
  return {
    id: `doc_${index}_${Date.now()}`,
    sourceName: entry.name,
    sourceSize: entry.size || 0,
    fileHandle: entry.handle || null, // FileSystemFileHandle (Chromium)
    fileObj: entry.file || null,      // File fallback
    pageCount: null,
    status: "queued",
    selectedForExport: true,
    alignment: null,
    nameFields: [],
    idResult: {
      rawOcr: "",
      normalised: "",
      rawCropUrl: null,
      processedCropUrl: null,
      cellResults: [],
      elapsedMs: 0,
      warnings: [],
    },
    rosterMatch: null,
    approvedName: "",
    approvedStudentId: "",
    outputName: "",
    reviewReasons: [],
    timings: {},
    error: null,
    exportStatus: null,
  };
}
