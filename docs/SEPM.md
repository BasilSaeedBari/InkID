# InkID — Software Engineering & Project Management (SEPM) Documentation

## 1. Project Overview & Problem Statement
Academic institutions often receive large batches of scanned exam cover sheets (e.g., from scanners or mobile apps like TapScanner) with generic filenames. Manually opening each PDF, reading handwritten Student Names and Student IDs, and renaming files is slow and error-prone.

**InkID** is a privacy-first, client-side web application served by a lightweight static Go binary. All PDF rendering, image registration, comb-grid removal, handwriting OCR (via TrOCR ONNX in a Web Worker), roster matching, and file renaming run **100% locally in the user's browser**. No PDFs, images, or student records are ever uploaded to a server.

---

## 2. Scope & Stakeholders
- **Primary Users:** Faculty, teaching assistants, and exam coordinators.
- **In Scope:**
  - Client-side PDF page-1 rendering via `pdf.js`.
  - Multi-scale printed-anchor registration (`0.92..1.06`) for scan shift and zoom compensation.
  - Projection-based comb-box grid detection and removal for 15-cell Name and 10-cell Student ID fields.
  - Dash-placeholder filtering (`- - - -`) and post-OCR hallucination guards.
  - Row-level TrOCR recognition with per-cell digit recognition fallback for Student IDs.
  - Optional CSV class roster matching and conflict detection.
  - Non-destructive export via File System Access API (direct folder copy) or ZIP archive fallback (`fflate`).
- **Out of Scope:** Server-side OCR, database persistence of student PII, or modifying original PDF files.

---

## 3. Requirements Specification

### 3.1 Functional Requirements
| ID | Requirement | Status |
| :--- | :--- | :--- |
| FR-1 | Load batches of PDF files from a local folder or file picker without uploading them. | Implemented |
| FR-2 | Align scanned pages to a cover-sheet template using a printed anchor patch (`NCC` + multi-scale search). | Implemented |
| FR-3 | Extract and clean comb-box regions (First, Middle, Last Name; Student ID) by removing horizontal/vertical grid lines. | Implemented |
| FR-4 | Detect blank cells and dash-only placeholder rows (`- - - -`) prior to OCR to prevent hallucinations. | Implemented |
| FR-5 | Run TrOCR handwriting recognition in a background Web Worker, with per-cell fallback for mismatched Student IDs. | Implemented |
| FR-6 | Match extracted names/IDs against an optional CSV roster and flag conflicts, duplicates, or low-confidence items for review. | Implemented |
| FR-7 | Export renamed copies (`{Name}_{StudentID}.pdf`) and an `inkid_report.csv` audit log without altering source files. | Implemented |

### 3.2 Non-Functional Requirements
- **Privacy & Security:** Zero-upload architecture; HTTP server rejects `POST`/`PUT`/`DELETE` with `405 Method Not Allowed` and enforces strict `Content-Security-Policy` headers.
- **Portability:** Single static Go binary (`CGO_ENABLED=0`) embedding all frontend assets via `//go:embed`.
- **Zero Frontend Build Step:** Pure HTML, CSS, and native ES-module JavaScript.
- **Performance:** Sequential Web Worker OCR with single-threaded WASM (`numThreads = 1`) and immediate release of full-page canvases after region cropping.

---

## 4. System Architecture

### 4.1 Server Layer (`cmd/inkid`, `internal/httpserver`, `internal/webassets`)
- Serves embedded static assets (`internal/webassets/dist`) or a local `-dev-dir` during development.
- Exposes `/healthz` for container health checks and optional `/models/` for air-gapped ONNX model hosting.

### 4.2 Browser Pipeline (`internal/webassets/dist/js/`)
- `pdf/renderer.js`: Renders page 1 of each PDF at configurable scale (`2.0` default).
- `image/registration.js`: Multi-scale Normalized Cross-Correlation (NCC) alignment against `template.anchorPatch`.
- `image/cells.js` & `image/pipeline.js`: Horizontal border projection erasure, periodic vertical divider grid fitting, residual edge-line removal, contrast stretching, and dash-stroke geometry detection.
- `ocr/recognizer.js` & `ocr/ocrWorker.js`: Manages `Xenova/trocr-small-handwritten` (quantized `q8` WASM) in a dedicated Web Worker.
- `pipeline/processor.js` & `pipeline/normalize.js`: Orchestrates Stages 1–9, hallucination sanity checks, per-cell Student ID fallback, and filename normalization.
- `roster/matcher.js`: Matches extracted IDs and names against an imported CSV roster.
- `fs/exporter.js`: Writes renamed PDFs and `inkid_report.csv` to the target directory or a downloadable ZIP.

---

## 5. Risk Register & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Scan shift / zoom causes comb-grid lines to leak into OCR | High | Multi-scale anchor alignment (`0.92..1.06`), 12% vertical crop padding, and projection-based horizontal/vertical grid fitting. |
| Sparse dashes (`- - - -`) trigger TrOCR boilerplate hallucinations | High | Geometry-based `isDashStroke` check skips TrOCR on dash-only rows; `isLikelyHallucination` flags abnormal outputs for review. |
| Row-level Student ID OCR drops or misaligns digits | Medium | Per-cell digit recognition fallback runs automatically when row OCR digit count mismatches non-blank cell count. |
| Browser lacks File System Access API (Firefox/Safari) | Low | Automatic fallback to client-side ZIP generation (`InkID_Export_YYYY-MM-DD.zip`) via `fflate`. |
| Duplicate Student IDs or filename collisions | Medium | `flagDuplicateIdentities` flags duplicate IDs for review; `resolveCollision` appends `_2`, `_3` suffixes or skips per settings. |

---

## 6. Verification & Quality Assurance
- **Go Server Tests:** `go test ./...` verifies `/healthz`, static serving, cache headers, CSP headers, and rejection of non-GET/HEAD requests.
- **JS Module Verification:** `bun` assertions verify `isLikelyHallucination`, `isDashStroke`, `normaliseNamePart`, `normaliseStudentId`, and `applyAlignmentToRect`.
- **Sample Dataset Calibration:** Projection thresholds and dash-geometry heuristics are validated against real scanned exam sheets in `RAW_Data/`.

---

## 7. Deployment & Operations
- **CI/CD:** GitHub Actions (`.github/workflows/docker-publish.yml`) runs `go test ./...`, builds the multi-stage Alpine Docker image, and pushes `ghcr.io/basilsaeedbari/inkid:main`.
- **Production Hosting:** Deployed via Portainer using `docker-compose.yml` behind Caddy reverse proxy on `inkid.basilsaeedbari.com` and `sara.basilsaeedbari.com` (`proxy-net`, port `8080`).
