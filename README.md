# InkID — Client-Side Exam PDF Identification

**InkID** is a privacy-first, single-binary Go web application that identifies handwritten student names and IDs on scanned exam cover sheets and exports cleanly renamed PDF copies (`{Name}_{StudentID}.pdf`) — **100% locally in the browser**. No PDFs, page images, or student records are ever uploaded to a server.

> Full engineering specification: [SEPM Documentation](docs/SEPM.md)

---

## How InkID Processes Documents

Each PDF is processed entirely client-side through a 9-stage pipeline:

```mermaid
flowchart TD
    A["1. Local PDF Folder / File Input"] --> B["2. Render Page 1 (pdf.js)"]
    B --> C["3. Multi-Scale Anchor Alignment (NCC 0.92..1.06)"]
    C --> D["4. Crop & Pad Name / Student ID Comb Regions"]
    D --> E["5. Projection-Based Grid Removal<br/>(Horizontal Bars + Periodic Vertical Dividers)"]
    E --> F{"6. Blank or Dash-Only<br/>Placeholder?"}
    F -- "Yes (- - - -)" --> G["Skip TrOCR (Treat as Blank)"]
    F -- "No (Real Ink)" --> H["7. TrOCR Web Worker Recognition"]
    H --> I{"Student ID Length<br/>Mismatches Cells?"}
    I -- "Yes" --> J["Per-Cell Digit OCR Fallback"]
    I -- "No" --> K["8. Normalize, Hallucination Guard & Roster Match"]
    J --> K
    G --> K
    K --> L{"Needs Review?"}
    L -- "Flagged" --> M["Manual Review in Inspector"]
    L -- "Ready" --> N["9. Non-Destructive Export<br/>({Name}_{StudentID}.pdf + inkid_report.csv)"]
    M --> N
```

### Key Capabilities
- **Projection-Based Comb-Grid Removal:** Detects and erases printed top/bottom horizontal borders and fits a periodic `(offset, step)` grid to vertical dividers, preventing stray `|` bars from leaking into OCR.
- **Dash-Placeholder & Hallucination Guard:** Detects thin horizontal strokes (`- - - -`) before calling TrOCR and flags abnormal or boilerplate OCR outputs for human review.
- **Per-Cell Student ID Fallback:** Automatically falls back to per-cell digit recognition when row-level OCR drops or misaligns digits, preserving leading zeros as strings.
- **Zero-Upload Privacy:** The Go server serves only static assets (`//go:embed`) and rejects `POST`/`PUT`/`DELETE` requests.

---

## Quickstart (Local)

Zero Node.js / npm build step required — the frontend is pure HTML, CSS, and native ES-module JavaScript.

```bash
# Run directly with Go
go run ./cmd/inkid -addr :8080

# Or build a single self-contained binary
go build -o inkid ./cmd/inkid
./inkid -addr :8080
```

Open **http://localhost:8080** in Chrome, Edge, or Brave (for direct folder-to-folder export via File System Access API) or Firefox/Safari (automatic ZIP export fallback).

### Development Mode (Live Frontend Editing)

```bash
go run ./cmd/inkid -addr 127.0.0.1:8080 -dev-dir ./internal/webassets/dist
```

### Self-Hosted / Air-Gapped Model Serving

```bash
go run ./cmd/inkid -addr :8080 -models-dir ./model-assets
```

Enable **Use Same-Origin Local Model Directory (`/models/`)** in **Settings**.

---

## Docker & Portainer Deployment

GitHub Actions (`.github/workflows/docker-publish.yml`) automatically runs `go test ./...`, builds the multi-stage Alpine image, and publishes `ghcr.io/basilsaeedbari/inkid:main`.

Deploy in **Portainer** using `docker-compose.yml` (configured for Caddy on `proxy-net`):

```yaml
version: '3.8'

services:
  inkid:
    image: ghcr.io/basilsaeedbari/inkid:main
    container_name: inkid_web
    restart: unless-stopped
    environment:
      - TZ=Asia/Karachi
    networks:
      - proxy-net
    labels:
      caddy: inkid.basilsaeedbari.com, sara.basilsaeedbari.com
      caddy.reverse_proxy: "{{upstreams 8080}}"

networks:
  proxy-net:
    external: true
```

---

## Testing

```bash
# Run Go HTTP server & security tests
go test ./...
```
