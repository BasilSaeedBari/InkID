# PaperSort — Client-Side Exam PDF Identification

PaperSort is a single-binary Go static web application that processes scanned exam PDFs **100% locally in the user's browser**. No PDFs, page images, student names, or IDs are ever uploaded to the server.

## Quickstart

Zero Node.js / npm build step required — the frontend is pure HTML, CSS, and native ES-module JavaScript embedded directly into the Go binary via `//go:embed`.

```bash
# Run directly with Go
go run ./cmd/papersort -addr :8080

# Or build a single self-contained binary
go build -o papersort ./cmd/papersort
./papersort -addr :8080
```

Then open **http://localhost:8080** in Chrome, Edge, or Brave (for native folder-to-folder copying) or Firefox/Safari (automatic ZIP download fallback).

### Development Mode (live HTML/CSS/JS editing without recompiling Go)

```bash
go run ./cmd/papersort -addr :8080 -dev-dir ./internal/webassets/dist
```

### Self-Hosted / Air-Gapped Model Serving

To serve `Xenova/trocr-small-handwritten` ONNX weights from your own server instead of Hugging Face:

```bash
go run ./cmd/papersort -addr :8080 -models-dir ./model-assets
```

Then open **Settings** in the UI and enable **Use Same-Origin Local Model Directory (`/models/`)**.

## Built-in Heuser College Template

PaperSort ships with a pre-calibrated template (**Heuser College — Exam Cover Sheet**) configured for:
- **Printed Anchor:** Top-left `HEUSER COLLEGE` logo
- **First / Middle / Last Name:** Three 15-cell comb-box rows (automatically strips dash-only placeholders like `- - - - -`)
- **Student ID:** 10-cell comb-box row (leading zeros preserved as strings; printed vertical grid dividers masked out before TrOCR)

Open any sample PDF in **Inspect & Teach** mode, toggle **Edit Template**, adjust boxes if needed, click **Capture Anchor Patch** to lock in scanner-shift registration, and click **Save Template**.

## Running Go Tests

```bash
go test ./...
```

## Docker Deployment

```bash
docker build -t papersort:latest .
docker run -p 8080:8080 papersort:latest
```
