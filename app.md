# PaperSort — Client-Side Exam PDF Identification

> **Product and technical specification**  
> Status: Draft  
> Primary implementation: Go-hosted static web application  
> Processing location: User's browser (CPU-first)  
> Data handling: Local files only; no PDF uploads and no server-side OCR

---

## 1. Summary

PaperSort is a browser-based tool for processing batches of scanned exam papers and producing correctly named copies of the original PDFs.

A typical input folder contains roughly 200 scanned PDFs from one class. Each PDF begins with a standard college cover sheet. The cover sheet contains a handwritten candidate name and a handwritten student ID, usually written into fixed boxes. Today, a person opens every PDF, reads those two fields, and manually renames the file. This is repetitive, slow, and prone to typing mistakes.

PaperSort automates the repetitive part:

1. The user opens the website and selects an input folder and an output folder.
2. The user chooses or creates a template describing where the name and student-ID fields are on the cover sheet.
3. The application reads the first page of each PDF locally in the browser.
4. It aligns the page to the template, crops only the relevant regions, cleans those crops, and recognises the handwriting using pre-trained models.
5. It displays the source PDFs, extracted crops, OCR text, confidence indicators, and any validation or roster suggestions.
6. The user reviews and corrects uncertain results.
7. On export, PaperSort makes copies of the original PDFs in the output folder, using the approved `Name_ID.pdf` filenames. The original files are never modified.

The application is deliberately split into two modes:

- **Use mode:** the fast operational workflow for processing a class batch and exporting the renamed copies.
- **Inspect / Teach mode:** a visual, interactive workflow for inspecting a PDF, seeing exactly which pixels were scanned, understanding what the OCR extracted, correcting the result, and adjusting the template.

The product should feel fast and responsive on an ordinary CPU-only computer. The Go server is only responsible for serving the website and its static assets. It must not receive, store, or process the students' PDFs.

### The central design principle

**Use deterministic computer-vision steps wherever the problem is geometric; use a pre-trained handwriting recogniser only for the genuinely handwritten content; require human review whenever the evidence is ambiguous.**

There is no requirement to train a model. A pre-trained model may be used for inference, but the application must not fine-tune it or send the user's scans to a training service.

---

## 2. Goals and non-goals

### 2.1 Goals

- Process a folder containing hundreds of PDFs without a person opening each one manually.
- Work without uploading documents to a server.
- Run recognition locally in the browser, using CPU as the baseline execution target.
- Read only the first page during normal batch processing.
- Extract only the name and student-ID regions, not perform OCR on the entire page.
- Support cover sheets with multiple name fields, such as First Name, Middle Name, and Last Name.
- Support student IDs written in individual character cells.
- Use a reusable template so the user does not have to mark the same layout for every paper.
- Accommodate small scan shifts, scaling differences, and 90°/180° rotations where possible.
- Display the source PDF and the exact regions used for recognition.
- Allow manual editing before export.
- Optionally use a class roster to help resolve handwriting ambiguity and standardise names.
- Export copies with deterministic, safe filenames and never overwrite an existing file silently.
- Be deployable as a small Go application, preferably as one self-contained binary or container.
- Keep working when the browser is processing a batch: progress, cancellation, and errors must remain visible.

### 2.2 Non-goals for the first release

- Training, fine-tuning, or hosting a custom machine-learning model.
- Uploading PDFs to a cloud OCR provider.
- OCR of every page or extraction of exam answers and marks.
- Editing, compressing, re-rendering, or otherwise modifying the source PDFs.
- Automatically deciding every ambiguous handwritten character without review.
- Supporting arbitrary forms with no template configuration.
- Multi-user accounts, databases, cloud storage, or a server-side job queue.
- Treating the OCR output as an official student identity record without human verification.

---

## 3. Architecture at a glance

### 3.1 Deployment architecture

The deployed application is a Go web server that serves static frontend files. It does not implement a document-processing API.

```mermaid
flowchart TB
    Admin[Administrator / Teacher] --> Browser[Browser: PaperSort]
    subgraph Device[User's computer]
        Browser --> Picker[Browser folder/file picker]
        Picker --> Input[(Input folder: original PDFs)]
        Browser --> PDFJS[PDF.js: first-page rendering]
        PDFJS --> CV[Deterministic image processing]
        CV --> OCR[Pre-trained OCR / ONNX Runtime Web]
        OCR --> Review[Review and inspection UI]
        Review --> Export[Copy original PDF bytes]
        Export --> Output[(Output folder / ZIP)]
        Roster[(Optional local CSV roster)] --> Review
    end
    Server[Go static server] --> Browser
    Server --> Assets[HTML, CSS, JS, WASM, model assets]
    Assets --> Browser
```

The browser downloads the application, libraries, and model files from the Go server. After that, the user's PDFs, roster, crops, OCR results, and corrections stay in the browser.

### 3.2 Responsibilities

| Component | Responsibility | Runs where |
|---|---|---|
| Go server | Serve the compiled web application and static assets | Server |
| Frontend UI | Folder selection, template editor, progress, review, inspection, export controls | Browser main thread |
| PDF.js | Parse PDF metadata and render page 1 to a canvas | Browser worker / browser |
| Alignment and image pipeline | Grayscale conversion, registration, cropping, line removal, thresholding, cell segmentation | Browser worker |
| OCR adapter | Run the selected pre-trained handwriting model | Browser worker, CPU-first |
| Roster matcher | Match OCR candidates against an optional local class roster | Browser worker |
| Review store | Keep per-file results, user edits, and processing state for the current session | Browser memory / IndexedDB only if explicitly enabled |
| Exporter | Copy original bytes to the output directory or create a ZIP fallback | Browser |

### 3.3 Important distinction: Go application versus browser application

The application should be a **Go project for deployment and server ownership**, but the document-processing code must run in the browser. Browser APIs such as the File System Access API, canvas, PDF.js, and ONNX Runtime Web are JavaScript/WebAssembly technologies. Trying to force all of that into Go server-side code would defeat the privacy and no-upload requirements.

The recommended compromise is:

- Go owns the executable, HTTP server, configuration, build, and deployment.
- The browser frontend is TypeScript/JavaScript and is compiled into static assets.
- Go embeds those compiled assets into the final binary using `embed`.
- The deployed server needs no Node.js process, Python process, database, or OCR runtime.
- Node.js is only a build-time tool if Vite or another frontend bundler is used.

From the administrator's perspective, deployment is still one Go application.

---

## 4. Suggested technology stack

| Area | Recommended technology | Notes |
|---|---|---|
| Server | Go `net/http` | Small, dependency-light static server |
| Static asset packaging | Go `embed` | Embed the compiled frontend and optional model assets |
| Frontend | TypeScript | Good type safety for file handles, job state, and OCR results |
| Frontend bundler | Vite or esbuild | Build-time only; no Node server in production |
| PDF parsing/rendering | PDF.js (`pdfjs-dist`) | Render page 1; load later pages only in the inspector if requested |
| Image operations | Canvas / `OffscreenCanvas` / `ImageData` | Start with simple, specialised algorithms; avoid a large CV dependency initially |
| OCR runtime | ONNX Runtime Web, optionally through Transformers.js | CPU/WASM first; browser-side inference |
| Initial handwriting model candidate | `Xenova/trocr-small-handwritten` | Benchmark on actual cover sheets before committing to it |
| Optional roster import | CSV parser | Keep the initial supported format simple |
| ZIP fallback | `fflate` or another small ZIP library | Used where writing to a selected output directory is unavailable |
| Local persistence | IndexedDB | Store template presets and optional session recovery, not documents by default |
| Tests | Go tests + Vitest / Playwright | Include real scan fixtures with identifying data removed or synthetic test scans |

Pin dependency versions and model revisions. Do not use floating `latest` versions for production assets.

### 4.1 Handwriting recognition: what is and is not deterministic

Finding a rectangle, aligning a page, slicing character cells, and copying a PDF are deterministic operations. Reading a person's handwriting is not.

A pre-trained handwriting model can be used without training a new model. The initial candidate is TrOCR small handwritten, which has a browser-compatible ONNX distribution. It is a real handwriting recogniser, but it is not a tiny digit-only classifier. Its quantized encoder and decoder files are tens of megabytes combined. It therefore needs a first-use download, caching, and a real CPU benchmark.

There is also a domain mismatch to test: general handwriting datasets are not identical to students writing block capitals inside printed boxes. The model may perform well on some students and poorly on others. The application must not promise a fixed accuracy percentage until it has been tested on representative papers from the actual college.

For student IDs, evaluate two approaches:

1. **One-line recognition:** remove or mask the printed cell borders, then recognise the complete ID line.
2. **Per-cell recognition:** crop each character cell and pass it to a pre-trained ten-class digit recogniser, if a suitable browser-compatible model with a suitable licence can be found and validated.

A digit-only classifier cannot output a letter, but it can still confuse `0` with `6`, `1` with `7`, and so on. It is not automatically correct merely because its output vocabulary contains only digits. A generic MNIST model may also behave poorly on characters written in narrow printed boxes. Benchmark before choosing it.

**Recommended first implementation:** build an OCR adapter interface and test TrOCR on name fields and complete ID fields. Keep per-cell digit recognition as a replaceable optimisation after collecting benchmark results. Do not hard-wire the rest of the app to one model.

### 4.2 CPU-first execution

- CPU/WASM is the baseline. WebGPU is optional and must never be required.
- Run OCR in a Web Worker so the interface remains responsive.
- Load the model once per processing session and reuse it for all documents.
- Process a bounded number of documents concurrently. Start with one OCR worker and benchmark two; do not create 200 model instances.
- Use quantized ONNX weights where the chosen model supports them.
- Cache model and WASM assets with the browser Cache API.
- Keep full-page images and intermediate image buffers short-lived.
- Make render scale configurable and avoid rendering every page at unnecessarily high resolution.
- Measure PDF rendering, image processing, model inference, and export separately.

The slowest part is likely to be handwriting model inference, not checking a directory or copying file bytes. It is important not to claim that 200 documents will finish in a few seconds until a representative CPU benchmark proves it.

---

## 5. User workflow

### 5.1 First visit

1. The user opens the PaperSort URL.
2. The app checks browser capabilities and displays a clear compatibility message.
3. The app checks whether its core assets and OCR model are cached.
4. If the model is not cached, the app explains the initial model download size and progress.
5. The user selects **Use mode** or **Inspect / Teach mode**.

### 5.2 Use mode: normal class processing

1. Select the input folder containing PDFs.
2. Select a different output folder for renamed copies.
3. Select a saved cover-sheet template, or create one from a sample PDF.
4. Optionally import a class roster CSV.
5. Preview the first sample and verify the template fields.
6. Start processing.
7. The app processes PDFs one at a time or with a small bounded worker pool.
8. The results table fills as documents finish.
9. Uncertain, invalid, unmatched, or duplicate results appear at the top of the review queue.
10. The user clicks any row to inspect the underlying PDF and extraction overlay.
11. The user edits fields as needed.
12. The user selects the results to export and starts export.
13. The app copies the original PDF bytes to the output folder using the approved filenames.
14. A final report lists copied files, skipped files, and errors.

### 5.3 Inspect / Teach mode

This is not model training. It is a visual explanation and correction mode.

The user can:

- Open a source PDF and view its first page.
- See the expected name and ID boxes drawn over the original page.
- See the detected page alignment and anchor match.
- View each raw crop and processed crop.
- View each name field separately (for example First, Middle, and Last).
- View each ID cell and its candidate character.
- See the OCR result exactly as returned by the model.
- See the final normalised result and any roster suggestion.
- Edit the extracted name or ID.
- Mark a field as blank, illegible, or not present.
- Adjust the template rectangles and anchor region.
- Re-run recognition on the current PDF after changing a crop or preprocessing setting.
- Save the corrected template as a reusable local preset.

The visual mode must distinguish between:

- **OCR output:** what the model originally returned.
- **Suggested result:** a possible roster-normalised identity.
- **Approved result:** what will be used in the exported filename.

Corrections must not silently rewrite the OCR output. Preserve the raw result so an administrator can understand what happened.

---

## 6. Template system

### 6.1 Why templates are necessary

The cover-sheet layout is repeated across a class batch. The app should not run expensive document understanding on every full page merely to rediscover the same boxes.

A template defines the locations and properties of the fields on a known cover sheet. The user creates it once and reuses it for all papers with that layout.

The uploaded example cover sheet has separate First Name, Middle Name, and Last Name rows, plus a boxed student-ID row. The template system must support this structure rather than assuming that every institution prints a single name rectangle.

### 6.2 Template editor

The template editor should provide:

- A rendered first-page preview.
- Rectangle tools for adding, moving, resizing, and deleting regions.
- A region type selector: `name`, `student_id`, `anchor`, or `ignore`.
- A label for each name region: `first_name`, `middle_name`, `last_name`, or custom.
- A field order for combining multiple name regions.
- A digit-cell count for the student-ID field.
- Optional per-cell separators or explicit cell boundaries.
- A configurable inset/padding value to avoid printed borders.
- A preview showing the exact crop that will be passed to OCR.
- A button to test the template on the currently selected sample.

### 6.3 Normalised coordinates

Store template coordinates relative to the PDF page, not as hard-coded pixel positions.

For a page with width `W` and height `H`, store each rectangle as:

```json
{
  "x": 0.31,
  "y": 0.27,
  "width": 0.48,
  "height": 0.055
}
```

The values are fractions in the range `0..1`. At render time, convert them to pixels using the actual rendered page dimensions.

This supports different PDF scan resolutions while keeping the region in the same physical location on the page. It does not by itself correct a shifted or rotated scan; that is handled by page registration.

### 6.4 Anchor region

An anchor is a small piece of **printed** content that is stable across the cover sheets, such as a logo, a printed label, or a distinctive corner of the form. It must not contain handwriting.

The template may define one or more anchor patches. For each incoming page, the alignment pipeline searches a limited neighbourhood around the expected location and compares the patch using a deterministic image similarity method such as normalised cross-correlation or sum of absolute differences.

The result is an estimated translation `(dx, dy)` and a match score. The app records that transform and applies it to the field rectangles.

If anchor matching is weak, do not pretend the crops are reliable. Mark the PDF as `alignment_review_required` and let the user inspect it.

### 6.5 Supported geometric variation

Initial release should support:

- Translation / scanner offset.
- Small scale differences, where detectable from page dimensions or anchor geometry.
- 90° and 180° rotation detection or correction.
- Small variations in raster resolution.

Perspective correction and heavily warped pages should be considered later. They are not necessary for ordinary flatbed scans and can introduce errors if applied carelessly.

---

## 7. PDF processing pipeline

The pipeline must be explicit, observable, and modular. Each stage produces a result that can be inspected in the visual mode.

### Stage 0 — Discover and validate input files

- Read only files with a `.pdf` extension (case-insensitive).
- Sort using a natural filename order so `paper2.pdf` appears before `paper10.pdf`.
- Default to the selected folder's immediate contents; recursive traversal may be an optional setting.
- Ignore non-PDF files and report how many were ignored.
- Do not read every PDF into memory at once.
- Check the output folder is not the same directory as the input folder where the browser API allows identity comparison.
- Do not include previously generated output files in a new input batch by accident.

### Stage 1 — Open the PDF and inspect metadata

- Use PDF.js to open one file.
- Read page count and first-page dimensions.
- Render only page 1 for the recognition pipeline.
- Do not render pages 2 onward during batch processing.
- Record malformed, encrypted, password-protected, empty, or unsupported PDFs as explicit file-level errors.

The first page is assumed to be the cover sheet. If the page is missing or the expected template is not found, do not attempt to infer a name from a later page automatically in the first release.

### Stage 2 — Render the first page

- Render page 1 to a canvas or `OffscreenCanvas` at a controlled scale.
- Use the page's actual PDF dimensions and the template's normalised coordinates.
- Prefer a render scale that preserves the original scan detail without creating unnecessarily large bitmaps.
- Keep the render scale and pixel dimensions in the processing record.
- Reuse buffers where practical.

The PDF renderer should retain the original PDF bytes or a file handle reference for later inspection and export. The rendered page is only a temporary image used for extraction and preview.

### Stage 3 — Page registration / alignment

1. Apply orientation detection or template-known orientation checks.
2. Search for the configured printed anchor region(s).
3. Estimate translation and, where supported, scale correction.
4. Calculate a match score and compare it with the template's acceptance threshold.
5. Save the transform and confidence status.
6. Apply the transform to all field rectangles.

If registration fails, keep the raw page available in the inspector and mark the PDF for manual correction. Do not continue as though the coordinates were confirmed.

### Stage 4 — Crop name fields

A template may contain one or more name regions. For the example cover sheet, these might be three separate crops:

- First name
- Middle name
- Last name

For each region:

- Crop using the aligned page coordinates.
- Preserve an untouched copy of the original crop for display.
- Apply only the configured inset needed to remove printed borders.
- Convert to grayscale.
- Apply controlled contrast normalisation and, if needed, adaptive thresholding.
- Remove isolated scan speckles conservatively.
- Trim outer whitespace and add a small white margin around the handwriting.
- Preserve faint pen or pencil strokes; do not over-threshold them away.

Avoid simplistic border removal that deletes every dark row or column. A handwritten letter can touch a border, and aggressive line removal can remove part of the character. Prefer geometry-aware insets or narrowly targeted printed-line masks.

Run the OCR model on each name crop independently when the template defines multiple fields. Combine the returned strings in template order, preserving the original field-level results for review.

### Stage 5 — Crop and process the student-ID field

The ID is a special case because each character may have its own printed cell.

1. Crop the ID row using the aligned template rectangle.
2. Detect or use configured vertical cell boundaries.
3. If configured cell count is `N`, create exactly `N` cell crops.
4. Inset each crop to avoid the cell border.
5. Determine whether a cell is blank using ink density and connected components.
6. Normalise the handwriting within each cell while preserving the original crop.
7. Recognise each cell or recognise the complete ID line, depending on the selected OCR strategy.
8. Combine the characters in their original left-to-right order.
9. Validate the result against the expected ID pattern and configured cell count.

Student IDs are strings, not numbers. **Never parse them into an integer.** A leading zero is meaningful and must be preserved.

The system must distinguish:

- A confidently recognised digit.
- A likely blank cell.
- An uncertain character.
- A cell that contains multiple marks or writing outside its expected area.
- A missing or damaged ID region.

A blank cell must not simply be deleted if IDs are fixed-width; the resulting ID position would shift. The template should specify whether blank cells are allowed and how to handle them.

### Stage 6 — Handwriting recognition

Implement an interface independent of the selected model:

```ts
export interface RecognitionResult {
  text: string;
  alternatives?: string[];
  elapsedMs: number;
  modelId: string;
  warnings: string[];
}

export interface HandwritingRecognizer {
  load(onProgress?: (progress: ModelLoadProgress) => void): Promise<void>;
  recognizeLine(image: ImageData | ImageBitmap): Promise<RecognitionResult>;
  dispose?(): Promise<void>;
}
```

The interface should permit replacing TrOCR later without rewriting the PDF pipeline or UI.

Model output is not ground truth. Do not interpret a generated string as certain merely because the model returned it. If the inference library exposes token scores, they must be evaluated and calibrated before being presented as a probability. Otherwise use transparent status labels and heuristic evidence rather than inventing a percentage.

### Stage 7 — Normalisation and validation

Keep the raw OCR text and a separate normalised candidate.

Name normalisation may:

- Trim leading and trailing whitespace.
- Collapse repeated internal spaces.
- Join configured name fields in order.
- Remove obvious line breaks.
- Keep legitimate punctuation and Unicode letters where possible.

Student-ID normalisation may:

- Remove whitespace and non-digit separators only when the configured ID format expects digits.
- Preserve all digits and leading zeros.
- Validate expected length.
- Mark uncertain or missing cells rather than silently guessing.

Do not automatically title-case all OCR text. Student handwriting may include intended capitalisation, initials, or compound names. Roster matching is the preferred way to obtain a canonical spelling.

### Stage 8 — Optional roster matching

The user may import a CSV containing at least:

```csv
student_id,name
0012345678,Example Student
0012345679,Another Student
```

Roster matching is a correction aid, not an excuse to replace uncertain OCR invisibly.

Recommended matching rules:

1. An exact ID match identifies a roster row. Compare the OCR name against that row as a consistency check.
2. If the ID is uncertain but the name strongly matches one unique roster entry, show that row as a suggestion; require review unless the configured acceptance policy and uniqueness margin are satisfied.
3. If name and ID point to different students, flag a conflict and require review.
4. If multiple roster entries are plausible, do not auto-select one.
5. Never fuzzy-correct a student ID solely because another ID is numerically close. Adjacent IDs can belong to different students.
6. Use a clear score margin between the best and second-best name candidates before presenting a unique suggestion.
7. Keep the OCR text, roster suggestion, and final approved identity as separate values.

The roster can turn a slightly imperfect handwritten name into a standard filename when the evidence is strong. It cannot guarantee correctness, and it must not silently force a nearest match.

### Stage 9 — Filename generation

Default filename format:

```text
{Name}_{StudentID}.pdf
```

Example:

```text
Muhammad_Bilal_Qadri_0012345678.pdf
```

Rules:

- Use the approved result, not the raw OCR result, for the filename.
- Replace whitespace in the name with underscores.
- Remove or replace platform-invalid filename characters.
- Preserve Unicode letters where practical.
- Trim trailing periods and spaces.
- Protect against reserved Windows filenames and empty names.
- Preserve the student ID as a string, including leading zeros.
- Keep the original input filename in the report for traceability.
- Resolve collisions without overwriting. Default policy: append `_2`, `_3`, etc., or require review when the collision appears to be two different PDFs with the same identity.

A duplicate identity and a filename collision are not necessarily the same thing. The review screen should show both cases distinctly.

### Stage 10 — Review queue

Every processed document receives a state, for example:

- `ready`
- `review_required`
- `alignment_review_required`
- `missing_name`
- `missing_id`
- `invalid_id_length`
- `roster_conflict`
- `duplicate_identity`
- `processing_error`

Review order should put the most problematic records first. The user should be able to filter by status and search by source filename, extracted name, or ID.

### Stage 11 — Export copies

Export is a separate, explicit user action. It must never start automatically when OCR completes.

For each approved result:

1. Reopen the source file through its file handle or `File` object.
2. Obtain the original PDF bytes.
3. Create a new file in the output directory with the approved name.
4. Stream or write the original bytes unchanged.
5. Confirm the write completed before marking the item exported.
6. Record the source filename, output filename, and export status.

Do not reconstruct the PDF from the rendered canvas. The exported document must be a byte-for-byte copy of the original file, except for its filename and destination.

If the browser does not support writing to a selected directory, package the renamed copies and a CSV report into a ZIP file for download.

---

## 8. User interface specification

### 8.1 Main application layout

The main screen should prioritise the batch workflow, not technical details.

**Top bar**

- Product name and version.
- Mode switch: `Use` / `Inspect & Teach`.
- Template selector.
- Model status indicator (not loaded / downloading / ready / error).
- Settings.

**Batch setup panel**

- Input folder selector.
- Output folder selector.
- Selected template.
- Optional roster CSV selector.
- File count and basic validation summary.
- Start processing button.

**Processing panel**

- Overall progress: completed / total.
- Current source filename.
- Current stage: rendering, alignment, name OCR, ID OCR, validation, or complete.
- Elapsed time and measured average time per file.
- Pause / resume where practical.
- Cancel button.
- Error count.

**Results panel**

A table with columns similar to:

| Source PDF | Extracted name | Student ID | Status | Output filename |
|---|---|---|---|---|
| `scan_001.pdf` | Example Student | `0012345678` | Ready | `Example_Student_0012345678.pdf` |

Rows must be clickable. Clicking a row opens the inspector for that PDF.

### 8.2 Inspector layout

The inspector should be a split view:

**Left side: original PDF**

- Page navigation, initially page 1.
- Zoom controls.
- Fit-to-width / fit-to-page.
- Original rendered page.
- Overlay showing name, ID, and anchor rectangles.
- Toggle overlays on/off.
- Highlight the currently selected field.

**Right side: extraction details**

- Raw name crop(s).
- Processed name crop(s).
- OCR text for each name field.
- Raw ID row crop.
- Individual ID-cell crops and recognised characters, if per-cell mode is enabled.
- OCR output and normalised candidate.
- Roster suggestion and match explanation, if enabled.
- Final editable name and ID fields.
- Status and reason for review.
- Re-run recognition button.

The user should be able to click a crop on the right and see its corresponding rectangle highlighted on the PDF on the left. Likewise, clicking a rectangle on the PDF should select the corresponding crop and text field.

### 8.3 Template editing inside Inspect / Teach mode

- Drag to draw a region.
- Drag handles to resize an existing region.
- Move regions without changing their relative dimensions.
- Assign a region type and label.
- Set the ID cell count.
- Configure anchor patch(es).
- Re-run crop extraction immediately to preview changes.
- Save as a new template version; do not silently mutate a template currently used by another batch.

### 8.4 Keyboard workflow

For efficient review of a large class:

- `Arrow Up` / `Arrow Down`: previous / next result.
- `Tab`: next editable field.
- `Enter`: accept current suggested result, where safe.
- `Ctrl+Enter`: save the current correction.
- `R`: re-run OCR for the current document.
- `Esc`: close inspector / return to results.

Provide visible keyboard hints. Avoid shortcuts that interfere with ordinary text editing.

---

## 9. Data model

### 9.1 Template

```ts
export interface Rect01 {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TemplateRegion {
  id: string;
  kind: "name" | "student_id" | "anchor" | "ignore";
  label: string;
  rect: Rect01;
  order?: number;
  cellCount?: number;
  inset?: number;
}

export interface CoverTemplate {
  id: string;
  name: string;
  version: number;
  pageAspectRatio: number;
  regions: TemplateRegion[];
  orientation: "portrait" | "landscape" | "auto";
  idPattern?: string;
  createdAt: string;
  updatedAt: string;
}
```

### 9.2 Per-document processing result

```ts
export interface DocumentResult {
  id: string;
  sourceName: string;
  sourceSize: number;
  pageCount?: number;

  status:
    | "queued"
    | "processing"
    | "ready"
    | "review_required"
    | "alignment_review_required"
    | "processing_error"
    | "exported"
    | "export_error";

  alignment?: {
    rotationDegrees: 0 | 90 | 180 | 270;
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
    matchScore: number;
  };

  nameFields: Array<{
    label: string;
    rawOcr: string;
    normalised: string;
    elapsedMs: number;
    warnings: string[];
  }>;

  idResult: {
    rawOcr: string;
    normalised: string;
    cellResults?: Array<{
      index: number;
      character: string;
      isBlank: boolean;
      warnings: string[];
    }>;
    elapsedMs: number;
    warnings: string[];
  };

  rosterMatch?: {
    studentId: string;
    name: string;
    score: number;
    isUnique: boolean;
    reason: string;
  };

  approvedName?: string;
  approvedStudentId?: string;
  outputName?: string;
  reviewReasons: string[];
  timings: Record<string, number>;
  error?: string;
}
```

The in-memory result may also contain file handles, image bitmaps, or object URLs, but those runtime objects should not be serialised into template or report JSON.

### 9.3 Batch report

Export a CSV report alongside the copied PDFs or inside the ZIP. Suggested columns:

- Source filename
- Output filename
- Raw OCR name
- Approved name
- Raw OCR ID
- Approved ID
- Roster match status
- Review status
- Alignment score
- Processing duration
- Export status
- Error / review note

The report is useful for auditing and troubleshooting. It must not contain image crops or the original PDF bytes.

---

## 10. Go server design

### 10.1 Runtime responsibilities

The Go server should be intentionally boring. It serves the web application, optional model assets, and a small health endpoint.

Suggested routes:

| Route | Purpose |
|---|---|
| `/` | Serve the application entry point |
| `/assets/*` | Serve hashed frontend assets |
| `/models/*` | Serve pinned model and tokenizer files if bundled locally |
| `/healthz` | Optional health check for container orchestration |

There should be no `/upload`, `/process`, `/ocr`, or `/rename` endpoint. The absence of these endpoints is an architectural guarantee that PDFs are not sent to the server.

### 10.2 Project layout

One possible layout:

```text
papersort/
├── go.mod
├── go.sum
├── cmd/
│   └── papersort/
│       └── main.go
├── internal/
│   ├── httpserver/
│   │   ├── server.go
│   │   └── headers.go
│   └── webassets/
│       ├── embed.go
│       └── dist/                 # generated frontend build, embedded by Go
├── web/
│   ├── package.json
│   ├── package-lock.json
│   ├── vite.config.ts
│   ├── index.html
│   └── src/
│       ├── app/
│       ├── components/
│       ├── workers/
│       ├── pdf/
│       ├── image/
│       ├── ocr/
│       ├── roster/
│       ├── export/
│       ├── templates/
│       └── styles/
├── model-assets/
│   ├── README.md
│   ├── manifest.json
│   └── checksums.txt
├── scripts/
│   ├── build-frontend.sh
│   └── verify-model-assets.sh
├── Dockerfile
└── README.md
```

The exact directory names can change, but keep the Go server separate from browser processing modules.

### 10.3 Embedding static assets

Use `//go:embed` to include the compiled frontend in the Go binary. The frontend build must run before `go build`, and the build should fail clearly if the expected `dist` directory is missing.

Serve static files with correct content types and cache headers:

- `index.html`: revalidate / no-cache so deployments update correctly.
- Hashed JS/CSS: long-lived immutable cache.
- Model files: long-lived cache when filenames or manifest revisions are immutable.
- Service worker: revalidate so it can update promptly.

Enable gzip or Brotli delivery if the deployment environment supports precompressed assets. Do not recompress already compressed model weights unnecessarily.

### 10.4 Configuration

Keep configuration small:

- Listen address / port.
- Optional base path, if hosting under a subpath is required.
- Optional request logging level.
- Optional static asset directory override for development.

The server must not need a database, API key, external OCR account, or cloud storage credentials.

### 10.5 Deployment

Recommended deployment options:

- One Linux Go binary behind Caddy, Nginx, or a reverse proxy.
- One small Docker image containing the Go binary.
- HTTPS in production.

The website should be served over HTTPS because browser directory and file APIs require a secure context in supported browsers. Localhost development is generally treated as a secure context.

---

## 11. Browser file access and compatibility

### 11.1 Preferred path: File System Access API

In Chromium-based browsers that support it, use `showDirectoryPicker()` to select:

- Input directory in read mode.
- Output directory in read/write mode.

This provides the closest experience to a desktop application: read source PDFs directly and create copies in the selected output directory.

The user must explicitly grant access through the browser picker. Do not try to bypass permission prompts or access arbitrary files silently.

### 11.2 Fallback path

The directory picker API is not supported in every major browser. Provide a fallback:

- Input: `<input type="file" webkitdirectory multiple>` where supported, or multi-file PDF selection.
- Output: create a ZIP file containing the renamed copies and the batch report, then let the user download it.

Display which mode is active so the user understands why output is being downloaded as a ZIP rather than written directly to a folder.

### 11.3 Browser support target

Prioritise current desktop Chromium browsers (Chrome, Edge, Brave) for the full folder-to-folder workflow. Treat Firefox and Safari as fallback-mode browsers unless and until their current file-system API support has been tested and confirmed.

Do feature detection at runtime. Do not rely only on user-agent strings.

---

## 12. Privacy, security, and data handling

Privacy is a core product requirement, not an optional setting.

- PDF bytes are read from local browser file handles.
- The first page is rendered locally.
- OCR is executed locally.
- Roster data is parsed locally.
- Crops, raw OCR text, approved names, and IDs remain local.
- Export writes to the user-selected output folder or creates a local ZIP download.
- No PDF or crop is sent to the Go server.
- No analytics or session replay should be enabled by default.
- Do not put student names, IDs, source filenames, or OCR text into URL query parameters or server logs.
- Do not add a remote OCR API as a hidden fallback.
- The model and its runtime assets should be served from the same origin where practical, so the application can be self-hosted and work without third-party model requests.

If session recovery or persistent local history is added, it must be opt-in and explain exactly what is stored. The default should be to discard document results when the session is closed.

Use a restrictive Content Security Policy compatible with the selected WASM runtime. If WASM multithreading is enabled, configure and test the required cross-origin isolation headers deliberately; do not add them blindly because they can affect cross-origin resources. The single-threaded WASM path must remain available.

---

## 13. Performance plan

### 13.1 Performance philosophy

The app should make cheap deterministic decisions first and invoke expensive OCR only on small, relevant crops.

The application must not:

- Upload a PDF for processing.
- Render every page in every PDF.
- OCR the full cover sheet.
- Load a separate OCR model for every document.
- Keep 200 full-page bitmaps in memory.
- Run OCR synchronously on the UI thread.

### 13.2 Resource lifecycle

For each PDF:

1. Open the source file.
2. Load the PDF document.
3. Render the first page.
4. Locate anchors and crop relevant regions.
5. Copy the small crop buffers required for OCR and review thumbnails.
6. Release the full-page canvas and temporary buffers.
7. Destroy the PDF.js document instance once no longer needed.
8. Continue to the next PDF.

The inspector can reopen the source PDF on demand when a user clicks a result. It does not need every PDF rendered and retained throughout the batch.

Keep only lightweight result metadata and small thumbnails for the review table. Large page renders should be released when the inspector closes.

### 13.3 Worker strategy

- Keep the UI thread for rendering controls, input, and progress updates.
- Use a processing worker for document orchestration and image operations.
- Keep one long-lived OCR runtime instance in a worker.
- Start with one document being OCR-processed at a time.
- Benchmark limited concurrency only after measuring memory and CPU use.
- Use transferable `ImageBitmap` / typed-array buffers where practical to avoid copying large pixel arrays.

If the ONNX runtime uses multi-threaded WASM, its internal thread count and the number of app-level workers must be tuned together. More workers can make the app slower by oversubscribing CPU cores and duplicating model memory.

### 13.4 Model caching and offline use

- Cache model weights and tokenizer/config files through the browser Cache API.
- Cache ONNX Runtime WASM assets as well.
- Display model download progress and total size when known.
- Pin the model revision and store checksums in a manifest.
- Prefer serving model files from the Go app's own origin.
- Provide an optional service worker to cache the application shell.

After the first successful download, the app should be able to run without contacting the model host, provided all required files are cached and the browser has not evicted them. Do not promise offline operation until it has been tested in a fresh browser profile and after a restart.

### 13.5 Benchmark requirements

Create a repeatable benchmark set of representative PDFs. It should include:

- Clean handwriting.
- Messy handwriting.
- Joined-up/cursive handwriting.
- Block capitals.
- Faint pen or pencil.
- Digits that commonly look alike.
- Empty middle-name fields.
- Misaligned or slightly rotated scans.
- Different scan resolutions.
- A malformed or password-protected PDF.

Measure at least:

| Metric | Why it matters |
|---|---|
| PDF open time | Parser overhead |
| First-page render time | Rasterisation cost |
| Registration time | Template alignment cost |
| Crop/preprocess time | Deterministic image pipeline cost |
| Name OCR time | Model performance on names |
| ID OCR time | Model performance on IDs |
| Total per-document time | Actual batch throughput |
| Peak memory | Stability across hundreds of files |
| Name exact-match rate | Name recognition quality |
| ID exact-match rate | Most important identity field quality |
| Review-required percentage | Human effort remaining |
| False auto-accept rate | Most important safety metric |

A fast system that silently assigns the wrong student is worse than a slower system that asks for review. Optimise for low false-accept rates first, then throughput.

Do not publish a throughput estimate such as "200 papers in three minutes" until it has been measured on a named reference machine and a representative batch.

---

## 14. Error handling and edge cases

Every failure should be associated with the source filename and a human-readable explanation. One broken PDF must not abort the whole batch.

| Situation | Required behaviour |
|---|---|
| Invalid PDF | Mark as processing error; continue with next file |
| Password-protected PDF | Mark as unsupported / password required; do not upload it anywhere |
| Empty PDF | Mark as invalid |
| No first page | Mark as invalid |
| Wrong cover-sheet template | Flag alignment / template mismatch |
| Anchor not found | Require inspection; do not trust field coordinates |
| Page shifted | Apply detected transform if within the configured range |
| 90° / 180° rotation | Correct if confidently detected; otherwise require review |
| Name region blank | Flag missing name |
| ID cell blank | Preserve cell position and flag according to template rules |
| ID length mismatch | Require review |
| OCR returns no text | Require review |
| OCR model fails to load | Keep batch paused or allow a clearly labelled non-OCR/manual mode |
| Roster conflict | Require review |
| Duplicate output filename | Never overwrite; resolve via policy or ask user |
| Output permission denied | Show error and allow retry / choose another output folder |
| User cancels | Stop scheduling new PDFs; complete or safely abort the current operation |
| Browser tab closes | No promise of background completion; allow reprocessing or optional local session recovery |

The app should distinguish a document-level error from a field-level uncertainty. A page may render correctly while only its ID is uncertain.

---

## 15. Testing strategy

### 15.1 Unit tests

Test pure functions independently:

- Normalised-coordinate to pixel-coordinate conversion.
- Rectangle clipping at page boundaries.
- Filename sanitisation.
- Leading-zero ID preservation.
- Fixed-width ID validation.
- Natural filename sorting.
- Roster CSV parsing.
- Name similarity ranking and uniqueness margin.
- Collision resolution.
- Anchor similarity calculation.
- Cell-boundary generation.

### 15.2 Integration tests

- Load a PDF fixture and render its first page.
- Apply a template and verify the expected crop dimensions.
- Run the selected OCR adapter and validate result structure.
- Reopen a result in the inspector and verify overlays correspond to the stored rectangles and transform.
- Export a source PDF and compare source and destination bytes using a cryptographic hash.
- Verify a second export cannot overwrite the first output silently.
- Verify ZIP fallback contains the expected PDF copies and CSV report.

### 15.3 Browser tests

Use Playwright for:

- Template creation and editing.
- Selecting files through test fixtures.
- Processing progress and cancellation.
- Review table filtering and keyboard navigation.
- Clicking a PDF result and opening the inspector.
- Overlay/crop synchronisation.
- Manual correction.
- Roster suggestions and conflicts.
- Export and error handling.

Directory picker support can be tested through browser-specific integration tests or a small manual test matrix because native picker dialogs are not always fully automatable.

### 15.4 Real handwriting evaluation

Build a labelled evaluation set from permitted college scans. For each sample, record the correct name and ID independently of the OCR output. Use this to compute exact-match rates and false-accept rates.

Do not use the same small set only to tune thresholds and then report its accuracy as an unbiased result. Keep a separate holdout sample where possible.

Student records are sensitive. Use synthetic or anonymised data in the repository and automated CI. Real student scans should remain in an authorised local test environment, not be committed to source control.

---

## 16. Delivery phases

### Phase 1 — Static Go shell and file workflow

- Go server serves embedded frontend.
- Browser capability detection.
- Input folder and output folder selection.
- PDF listing and first-page rendering.
- Non-destructive copy/export without OCR, using manually entered names.
- ZIP fallback for unsupported directory writing.

**Exit condition:** a user can select a folder of PDFs, manually set names, and export byte-identical copies with new filenames.

### Phase 2 — Template editor and deterministic extraction

- Create and save a template.
- Define multiple name regions and ID region.
- Configure digit-cell count.
- Implement anchor matching and page translation correction.
- Crop and display the exact regions.
- Add alignment status and failure handling.

**Exit condition:** the app can reliably crop the correct regions from a representative batch without OCR.

### Phase 3 — OCR integration

- Implement the recognizer interface.
- Integrate the first pre-trained handwriting model.
- Run inference in a Web Worker using CPU/WASM.
- Add model download progress and caching.
- Benchmark name and ID recognition independently.
- Add raw OCR display and basic validation.

**Exit condition:** OCR runs locally and its quality/performance is measured against a labelled evaluation set.

### Phase 4 — Review and Inspect / Teach mode

- Clickable results table.
- PDF inspector with region overlays.
- Raw and processed crop display.
- Field-level OCR results and manual correction.
- Template adjustment and re-run recognition.
- Confidence/review reasons.

**Exit condition:** a user can understand and correct any result without opening a separate PDF viewer.

### Phase 5 — Roster matching and safe export

- CSV roster import.
- Exact ID matching and conservative fuzzy-name suggestions.
- Conflict and duplicate handling.
- Approved filename generation.
- Export original PDF bytes.
- Batch report CSV and final summary.

**Exit condition:** the user can review a batch and produce a complete set of correctly named copies without changing the originals.

### Phase 6 — Performance and deployment hardening

- Memory profiling across 200+ PDFs.
- OCR concurrency tuning.
- Model and asset caching.
- Offline-after-first-load testing.
- Security headers and CSP.
- Docker / binary deployment documentation.
- Browser compatibility testing.

**Exit condition:** the application is stable on a reference CPU-only machine and deployable as a Go service.

---

## 17. Acceptance criteria

The first production-ready release is acceptable when all of the following are true:

1. The Go server serves the full application without a database or processing API.
2. No PDF bytes, page images, crops, student names, or student IDs are transmitted to the server.
3. The user can select an input directory and a separate output directory in a supported browser.
4. The app processes only page 1 during batch recognition.
5. The user can define and reuse a template with multiple name fields and a fixed-width ID field.
6. The app detects registration failure and does not silently trust misaligned crops.
7. OCR runs locally on CPU/WASM without blocking the interface.
8. The raw OCR output remains visible even after a manual or roster correction.
9. The user can click any result and inspect the original PDF, the scanned regions, the processed crops, and the extracted text.
10. The user can edit the approved name and ID before export.
11. IDs retain leading zeros.
12. Exported files are byte-for-byte copies of the originals.
13. Source files are never renamed, modified, or deleted.
14. Existing output files are never silently overwritten.
15. A batch-level report identifies successes, skipped files, review-required files, and errors.
16. The app has been benchmarked on a representative CPU-only machine and a representative labelled scan set.
17. Model and dependency versions are pinned and their licences are documented.

---

## 18. Open decisions before implementation

These are implementation choices, not blockers to starting the project:

- Is the first supported deployment limited to Chrome / Edge / Brave on Windows, or should ZIP fallback be treated as equally important from day one?
- Are the cover-sheet templates identical for every class, or are there multiple variants by subject, teacher, or exam session?
- Is the student ID always a fixed number of digits? Does it ever contain letters or leading zeros?
- Is the name always separated into First / Middle / Last fields, or do some versions have one large name field?
- Will a roster CSV normally be available? If so, what are the exact column headings and ID format?
- Should the default policy require human approval for every file, or may very strong, validated results be pre-approved while remaining editable?
- What is the minimum acceptable CPU hardware? This is needed to set a realistic throughput target.

The template system, recognizer interface, and conservative review workflow should keep the application adaptable while these details are confirmed.

---

## 19. Recommended initial implementation decisions

To avoid overengineering the first version, start with the following concrete choices:

1. **One Go binary** serves the embedded frontend.
2. **TypeScript frontend** handles browser APIs and UI; Node.js is build-time only.
3. **PDF.js** renders page 1 at a controlled scale.
4. **One reusable template** describes name regions, ID region, cell count, and printed anchor.
5. **Pure TypeScript image processing** handles grayscale, crop, registration, and basic cleanup.
6. **One long-lived CPU/WASM OCR worker** runs the initial pretrained handwriting model.
7. **No automatic acceptance based on an uncalibrated model score.** Use explicit validation and conservative review states.
8. **Optional CSV roster** helps standardise identity, but conflicting evidence always goes to review.
9. **Inspector is a first-class feature**, not a later debugging tool. Store enough per-file metadata to reproduce and explain every crop.
10. **Export copies the original bytes** into the output directory; never regenerate the PDF.

This gives the project a small, testable core. The first meaningful milestone should be deterministic: selecting a folder, applying one template to 20 sample PDFs, and displaying correctly aligned name and ID crops. Once that works, handwriting OCR can be integrated and benchmarked without changing the rest of the architecture.

---

## 20. Reference documentation

The following references describe the key browser and runtime capabilities. Pin the exact library/model revisions used by the implementation; documentation and model repositories can change.

- Go `embed` package: <https://pkg.go.dev/embed>
- Go `net/http` package: <https://pkg.go.dev/net/http>
- PDF.js project: <https://github.com/mozilla/pdf.js>
- PDF.js examples: <https://mozilla.github.io/pdf.js/examples/>
- Transformers.js documentation: <https://huggingface.co/docs/transformers.js>
- Transformers.js environment and browser caching: <https://huggingface.co/docs/transformers.js/en/api/env>
- TrOCR small handwritten browser-compatible model: <https://huggingface.co/Xenova/trocr-small-handwritten>
- TrOCR ONNX model files: <https://huggingface.co/Xenova/trocr-small-handwritten/tree/main/onnx>
- MDN `showDirectoryPicker()` documentation: <https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker>
- MDN File System API: <https://developer.mozilla.org/en-US/docs/Web/API/File_System_API>

---

## Final product rule

**PaperSort is a local document-processing tool delivered as a website. The server delivers code; the browser processes student papers.**

The system should be extremely fast at everything that can be deterministic, transparent about the limits of handwriting recognition, and conservative whenever a wrong student identity could be exported.
