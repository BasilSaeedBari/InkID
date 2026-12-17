import { STATUS_LABELS } from "../models/types.js";
import { readSourcePdfBytes } from "../fs/browserFs.js";
import { renderPdfPage } from "../pdf/renderer.js";
import { applyAlignmentToRect, captureAnchorPatch } from "../image/registration.js";
import { buildOutputFilename } from "../pipeline/normalize.js";
import { showToast } from "./toast.js";

const REGION_COLORS = {
  name: "#2563eb",
  student_id: "#16a34a",
  anchor: "#d97706",
  ignore: "#64748b",
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class InspectorController {
  constructor(state, callbacks) {
    this.state = state;
    this.callbacks = callbacks; // { onDocUpdated, onTemplateChanged, onRerunDoc, onSaveTemplate }

    this.currentDocId = null;
    this.currentPageNum = 1;
    this.totalPages = 1;
    this.zoom = 1.0;
    this.showOverlay = true;
    this.editMode = false;
    this.selectedRegionId = null;

    this.renderedCanvas = null; // current full-res rendered page canvas
    this.dragState = null;

    this.pdfCanvas = document.getElementById("pdfPageCanvas");
    this.overlayCanvas = document.getElementById("overlayCanvas");

    this._bindEvents();
  }

  _bindEvents() {
    document.getElementById("btnZoomIn").addEventListener("click", () => this.setZoom(this.zoom + 0.15));
    document.getElementById("btnZoomOut").addEventListener("click", () => this.setZoom(this.zoom - 0.15));
    document.getElementById("btnZoomFit").addEventListener("click", () => this.fitToStage());

    document.getElementById("chkShowOverlay").addEventListener("change", (e) => {
      this.showOverlay = e.target.checked;
      this.drawOverlay();
    });

    document.getElementById("chkEditTemplate").addEventListener("change", (e) => {
      this.editMode = e.target.checked;
      document.getElementById("templateEditBar").classList.toggle("hidden", !this.editMode);
      document.getElementById("regionInspectorCard").classList.toggle("hidden", !this.editMode || !this.selectedRegionId);
      this.drawOverlay();
    });

    document.getElementById("btnPagePrev").addEventListener("click", () => this.changePage(this.currentPageNum - 1));
    document.getElementById("btnPageNext").addEventListener("click", () => this.changePage(this.currentPageNum + 1));

    // Add region buttons
    document.querySelectorAll("[data-add-region]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.getAttribute("data-add-region");
        const tpl = this.state.activeTemplate;
        if (!tpl) return;
        const id = `reg_${kind}_${Date.now()}`;
        const newReg = {
          id,
          kind,
          label: `${kind}_${tpl.regions.length + 1}`,
          order: tpl.regions.length + 1,
          cellCount: kind === "student_id" ? 10 : 0,
          inset: kind === "anchor" ? 0 : 10,
          rect: { x: 0.25, y: 0.20, width: 0.40, height: 0.04 },
        };
        tpl.regions.push(newReg);
        this.selectedRegionId = id;
        this._syncRegionForm();
        this.drawOverlay();
        showToast(`Added ${kind} region. Drag to position it.`, "info");
      });
    });

    document.getElementById("btnDeleteRegion").addEventListener("click", () => {
      const tpl = this.state.activeTemplate;
      if (!tpl || !this.selectedRegionId) return;
      tpl.regions = tpl.regions.filter((r) => r.id !== this.selectedRegionId);
      this.selectedRegionId = null;
      this._syncRegionForm();
      this.drawOverlay();
    });

    // Region property inputs
    const updateSelectedRegion = () => {
      const reg = this._getSelectedRegion();
      if (!reg) return;
      reg.label = document.getElementById("regLabel").value.trim() || reg.label;
      reg.kind = document.getElementById("regKind").value;
      reg.order = parseInt(document.getElementById("regOrder").value || "0", 10);
      reg.cellCount = parseInt(document.getElementById("regCells").value || "0", 10);
      reg.inset = parseInt(document.getElementById("regInset").value || "10", 10);
      this.drawOverlay();
    };
    ["regLabel", "regKind", "regOrder", "regCells", "regInset"].forEach((id) => {
      document.getElementById(id).addEventListener("input", updateSelectedRegion);
      document.getElementById(id).addEventListener("change", updateSelectedRegion);
    });

    // Capture anchor patch from current page
    document.getElementById("btnCaptureAnchor").addEventListener("click", () => {
      if (!this.renderedCanvas) {
        showToast("Open a PDF first to capture the printed anchor patch.", "error");
        return;
      }
      const tpl = this.state.activeTemplate;
      const anchor = tpl?.regions.find((r) => r.kind === "anchor");
      if (!anchor) {
        showToast("Add an Anchor region over a printed logo or header first.", "error");
        return;
      }
      tpl.anchorPatch = captureAnchorPatch(this.renderedCanvas, anchor.rect);
      showToast("Printed anchor patch captured! Save the template to persist it.", "ok");
    });

    // Save template preset
    document.getElementById("btnSaveTemplateAs").addEventListener("click", () => {
      this.callbacks.onSaveTemplate?.();
    });

    // Live filename preview while editing approved name / ID
    const updatePreview = () => {
      const doc = this.getCurrentDoc();
      const name = document.getElementById("inputApprovedName").value;
      const sid = document.getElementById("inputApprovedId").value;
      document.getElementById("previewOutputFilename").textContent = buildOutputFilename(
        name,
        sid,
        doc?.sourceName || "document.pdf"
      );
    };
    document.getElementById("inputApprovedName").addEventListener("input", updatePreview);
    document.getElementById("inputApprovedId").addEventListener("input", updatePreview);

    document.getElementById("btnSaveApproval").addEventListener("click", () => this.saveApproval());
    document.getElementById("btnMarkIllegible").addEventListener("click", () => {
      const doc = this.getCurrentDoc();
      if (!doc) return;
      doc.status = "review_required";
      if (!doc.reviewReasons.includes("Manually flagged for review")) {
        doc.reviewReasons.push("Manually flagged for review");
      }
      this.renderRightPane(doc);
      this.callbacks.onDocUpdated?.(doc);
      showToast("Document flagged for review.", "info");
    });

    // Interactive mouse drag / resize on overlay canvas
    this.overlayCanvas.addEventListener("mousedown", (e) => this._onMouseDown(e));
    window.addEventListener("mousemove", (e) => this._onMouseMove(e));
    window.addEventListener("mouseup", () => this._onMouseUp());
  }

  getCurrentDoc() {
    return this.state.results.find((r) => r.id === this.currentDocId) || null;
  }

  _getSelectedRegion() {
    return this.state.activeTemplate?.regions.find((r) => r.id === this.selectedRegionId) || null;
  }

  async openDocument(docId) {
    this.currentDocId = docId;
    this.currentPageNum = 1;
    const doc = this.getCurrentDoc();
    if (!doc) return;

    const idx = this.state.results.findIndex((r) => r.id === docId);
    document.getElementById("inspectDocCounter").textContent =
      `${idx + 1} / ${this.state.results.length} · ${doc.sourceName}`;

    this.renderRightPane(doc);
    await this._renderCurrentPdfPage(doc);
  }

  async changePage(newPage) {
    const doc = this.getCurrentDoc();
    if (!doc || newPage < 1 || newPage > this.totalPages) return;
    this.currentPageNum = newPage;
    await this._renderCurrentPdfPage(doc);
  }

  async _renderCurrentPdfPage(doc) {
    try {
      const bytes = await readSourcePdfBytes(doc);
      const rendered = await renderPdfPage(bytes, this.currentPageNum, this.state.settings.renderScale || 2.0);
      this.renderedCanvas = rendered.canvas;
      this.totalPages = rendered.pageCount;

      document.getElementById("pageIndicator").textContent = `Page ${rendered.pageNumber} / ${rendered.pageCount}`;
      document.getElementById("btnPagePrev").disabled = rendered.pageNumber <= 1;
      document.getElementById("btnPageNext").disabled = rendered.pageNumber >= rendered.pageCount;

      this.fitToStage();
    } catch (err) {
      showToast(`Could not render PDF: ${err.message}`, "error");
    }
  }

  fitToStage() {
    if (!this.renderedCanvas) return;
    const stage = document.getElementById("pdfStage");
    const availW = Math.max(300, stage.clientWidth - 36);
    this.zoom = Math.min(1.5, Math.max(0.25, availW / this.renderedCanvas.width));
    this._paintPdfCanvas();
  }

  setZoom(nextZoom) {
    if (!this.renderedCanvas) return;
    this.zoom = Math.min(2.5, Math.max(0.25, nextZoom));
    this._paintPdfCanvas();
  }

  _paintPdfCanvas() {
    if (!this.renderedCanvas) return;
    const w = Math.round(this.renderedCanvas.width * this.zoom);
    const h = Math.round(this.renderedCanvas.height * this.zoom);
    this.pdfCanvas.width = w;
    this.pdfCanvas.height = h;
    this.overlayCanvas.width = w;
    this.overlayCanvas.height = h;

    const ctx = this.pdfCanvas.getContext("2d");
    ctx.drawImage(this.renderedCanvas, 0, 0, w, h);
    document.getElementById("zoomLabel").textContent = `${Math.round(this.zoom * 100)}%`;
    this.drawOverlay();
  }

  drawOverlay() {
    const ctx = this.overlayCanvas.getContext("2d");
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    if (!this.showOverlay || this.currentPageNum !== 1) return;

    const tpl = this.state.activeTemplate;
    if (!tpl) return;
    const doc = this.getCurrentDoc();
    const w = this.overlayCanvas.width;
    const h = this.overlayCanvas.height;

    for (const reg of tpl.regions) {
      // In Edit Template mode, show unshifted template coords; in Inspect mode, show aligned coords
      const rect = this.editMode ? reg.rect : applyAlignmentToRect(reg.rect, doc?.alignment);
      const x = rect.x * w;
      const y = rect.y * h;
      const rw = rect.width * w;
      const rh = rect.height * h;

      const color = REGION_COLORS[reg.kind] || "#2563eb";
      const isSelected = reg.id === this.selectedRegionId;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 3 : 1.75;
      ctx.fillStyle = isSelected ? `${color}2e` : `${color}18`;
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeRect(x, y, rw, rh);

      // Draw vertical comb-cell guides if cellCount > 1
      if (reg.cellCount && reg.cellCount > 1) {
        ctx.strokeStyle = `${color}77`;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        for (let i = 1; i < reg.cellCount; i++) {
          const cx = x + (rw * i) / reg.cellCount;
          ctx.beginPath();
          ctx.moveTo(cx, y);
          ctx.lineTo(cx, y + rh);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      // Label pill
      ctx.font = "600 11px sans-serif";
      const tag = `${reg.label}`;
      const tw = ctx.measureText(tag).width + 8;
      ctx.fillStyle = color;
      ctx.fillRect(x, Math.max(0, y - 16), tw, 15);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(tag, x + 4, Math.max(11, y - 4));

      // Corner resize handles when selected in Edit Template mode
      if (this.editMode && isSelected) {
        const hs = 8;
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        const corners = [
          [x, y],
          [x + rw, y],
          [x, y + rh],
          [x + rw, y + rh],
        ];
        for (const [cx, cy] of corners) {
          ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
          ctx.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
        }
      }
      ctx.restore();
    }
  }

  _syncRegionForm() {
    const reg = this._getSelectedRegion();
    const card = document.getElementById("regionInspectorCard");
    card.classList.toggle("hidden", !this.editMode || !reg);
    if (!reg) return;
    document.getElementById("regLabel").value = reg.label || "";
    document.getElementById("regKind").value = reg.kind || "name";
    document.getElementById("regOrder").value = reg.order ?? 0;
    document.getElementById("regCells").value = reg.cellCount ?? 0;
    document.getElementById("regInset").value = reg.inset ?? 10;
    document.getElementById("regCoordsReadout").value =
      `${reg.rect.x.toFixed(3)}, ${reg.rect.y.toFixed(3)}, ${reg.rect.width.toFixed(3)}×${reg.rect.height.toFixed(3)}`;
  }

  _onMouseDown(e) {
    const tpl = this.state.activeTemplate;
    if (!tpl || this.currentPageNum !== 1) return;
    const rectBounds = this.overlayCanvas.getBoundingClientRect();
    const mx = (e.clientX - rectBounds.left) / this.overlayCanvas.width;
    const my = (e.clientY - rectBounds.top) / this.overlayCanvas.height;
    const doc = this.getCurrentDoc();

    // Check corner handle hit if editing and a region is selected
    if (this.editMode && this.selectedRegionId) {
      const sel = this._getSelectedRegion();
      if (sel) {
        const tolX = 10 / this.overlayCanvas.width;
        const tolY = 10 / this.overlayCanvas.height;
        const corners = [
          { name: "nw", x: sel.rect.x, y: sel.rect.y },
          { name: "ne", x: sel.rect.x + sel.rect.width, y: sel.rect.y },
          { name: "sw", x: sel.rect.x, y: sel.rect.y + sel.rect.height },
          { name: "se", x: sel.rect.x + sel.rect.width, y: sel.rect.y + sel.rect.height },
        ];
        for (const c of corners) {
          if (Math.abs(mx - c.x) <= tolX && Math.abs(my - c.y) <= tolY) {
            this.dragState = { mode: "resize", corner: c.name, reg: sel, startX: mx, startY: my, orig: { ...sel.rect } };
            return;
          }
        }
      }
    }

    // Check region body hit
    for (let i = tpl.regions.length - 1; i >= 0; i--) {
      const reg = tpl.regions[i];
      const r = this.editMode ? reg.rect : applyAlignmentToRect(reg.rect, doc?.alignment);
      if (mx >= r.x && mx <= r.x + r.width && my >= r.y && my <= r.y + r.height) {
        this.selectedRegionId = reg.id;
        this._syncRegionForm();
        this.drawOverlay();
        this._highlightCropCard(reg.id);
        if (this.editMode) {
          this.dragState = { mode: "move", reg, startX: mx, startY: my, orig: { ...reg.rect } };
        }
        return;
      }
    }

    this.selectedRegionId = null;
    this._syncRegionForm();
    this.drawOverlay();
  }

  _onMouseMove(e) {
    if (!this.dragState) return;
    const bounds = this.overlayCanvas.getBoundingClientRect();
    const mx = Math.max(0, Math.min(1, (e.clientX - bounds.left) / this.overlayCanvas.width));
    const my = Math.max(0, Math.min(1, (e.clientY - bounds.top) / this.overlayCanvas.height));
    const dx = mx - this.dragState.startX;
    const dy = my - this.dragState.startY;
    const { orig, reg, mode, corner } = this.dragState;

    if (mode === "move") {
      reg.rect.x = Math.max(0, Math.min(1 - orig.width, orig.x + dx));
      reg.rect.y = Math.max(0, Math.min(1 - orig.height, orig.y + dy));
    } else if (mode === "resize") {
      let x0 = orig.x, y0 = orig.y, x1 = orig.x + orig.width, y1 = orig.y + orig.height;
      if (corner.includes("w")) x0 = Math.min(x1 - 0.02, orig.x + dx);
      if (corner.includes("e")) x1 = Math.max(x0 + 0.02, orig.x + orig.width + dx);
      if (corner.includes("n")) y0 = Math.min(y1 - 0.01, orig.y + dy);
      if (corner.includes("s")) y1 = Math.max(y0 + 0.01, orig.y + orig.height + dy);
      reg.rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }

    this._syncRegionForm();
    this.drawOverlay();
  }

  _onMouseUp() {
    this.dragState = null;
  }

  _highlightCropCard(regionId) {
    document.querySelectorAll(".crop-item").forEach((el) => {
      el.classList.toggle("selected", el.getAttribute("data-region-id") === regionId);
    });
  }

  renderRightPane(doc) {
    if (!doc) return;
    const badge = STATUS_LABELS[doc.status] || { text: doc.status, cls: "badge-neutral" };
    const statusEl = document.getElementById("inspectStatusBadge");
    statusEl.textContent = badge.text;
    statusEl.className = `badge ${badge.cls}`;

    // Alignment readout
    const alignEl = document.getElementById("alignmentReadout");
    if (doc.alignment) {
      const a = doc.alignment;
      alignEl.textContent = a.calibrated
        ? `Alignment: dx=${(a.dx * 100).toFixed(2)}% dy=${(a.dy * 100).toFixed(2)}% · NCC=${a.matchScore.toFixed(2)}`
        : `Alignment: uncalibrated (capture anchor patch in Edit Template)`;
    } else {
      alignEl.textContent = "Alignment: —";
    }

    // Review reasons
    const reasonsEl = document.getElementById("reviewReasonsList");
    reasonsEl.innerHTML = (doc.reviewReasons || [])
      .map((r) => `<span class="badge badge-warn">${escapeHtml(r)}</span>`)
      .join("");

    // Roster suggestion box
    const rosterEl = document.getElementById("rosterSuggestionBox");
    if (doc.rosterMatch) {
      const rm = doc.rosterMatch;
      rosterEl.className = `roster-box ${rm.conflict ? "conflict" : ""}`;
      rosterEl.innerHTML = `
        <div>
          <strong>Roster ${rm.conflict ? "Conflict" : "Suggestion"}:</strong>
          ${escapeHtml(rm.name)} (<span class="mono">${escapeHtml(rm.studentId)}</span>)
          <div class="small muted">${escapeHtml(rm.reason)}</div>
        </div>
        <button type="button" id="btnAcceptRoster" class="btn btn-primary btn-sm">Use Roster</button>
      `;
      document.getElementById("btnAcceptRoster").addEventListener("click", () => {
        document.getElementById("inputApprovedName").value = rm.name;
        document.getElementById("inputApprovedId").value = rm.studentId;
        document.getElementById("previewOutputFilename").textContent = buildOutputFilename(
          rm.name,
          rm.studentId,
          doc.sourceName
        );
      });
    } else {
      rosterEl.className = "roster-box hidden";
      rosterEl.innerHTML = "";
    }

    // Approved inputs
    document.getElementById("inputApprovedName").value = doc.approvedName || "";
    document.getElementById("inputApprovedId").value = doc.approvedStudentId || "";
    document.getElementById("previewOutputFilename").textContent =
      doc.outputName || buildOutputFilename(doc.approvedName, doc.approvedStudentId, doc.sourceName);

    // Name crops
    const nameContainer = document.getElementById("nameCropsContainer");
    if (!doc.nameFields || doc.nameFields.length === 0) {
      nameContainer.innerHTML = '<p class="muted small">No name crops yet. Click "Re-run (R)" to extract.</p>';
    } else {
      nameContainer.innerHTML = doc.nameFields
        .map(
          (nf) => `
        <div class="crop-item" data-region-id="${escapeHtml(nf.regionId)}">
          <div class="crop-item-head">
            <strong>${escapeHtml(nf.label)}</strong>
            <span class="muted">${nf.isBlank ? "Blank" : `${Math.round(nf.elapsedMs || 0)} ms`}</span>
          </div>
          <div class="crop-pair">
            <figure>
              <figcaption>Raw Crop</figcaption>
              <img src="${nf.rawCropUrl}" alt="Raw ${escapeHtml(nf.label)}" />
            </figure>
            <figure>
              <figcaption>Cleaned OCR Input</figcaption>
              <img src="${nf.processedCropUrl}" alt="Processed ${escapeHtml(nf.label)}" />
            </figure>
          </div>
          <div class="crop-ocr-line">
            <span>Raw OCR: <code class="mono">${escapeHtml(nf.rawOcr || "—")}</code></span>
            <span>Normalised: <strong>${escapeHtml(nf.normalised || "—")}</strong></span>
          </div>
        </div>
      `
        )
        .join("");
    }

    // Student ID crop & cell strip
    const idContainer = document.getElementById("idCropsContainer");
    const idr = doc.idResult;
    if (!idr || !idr.rawCropUrl) {
      idContainer.innerHTML = '<p class="muted small">No student ID crop yet.</p>';
    } else {
      const cellsHtml =
        idr.cellResults && idr.cellResults.length > 0
          ? `<div class="cells-strip">
              ${idr.cellResults
                .map(
                  (c) => `
                <div class="cell-box ${c.isBlank ? "blank" : ""}" title="Cell ${c.index + 1}">
                  <img src="${c.processedDataUrl}" alt="Cell ${c.index + 1}" />
                  <span>${c.isBlank ? "·" : escapeHtml(c.character)}</span>
                </div>
              `
                )
                .join("")}
             </div>`
          : "";

      idContainer.innerHTML = `
        <div class="crop-item" data-region-id="${escapeHtml(idr.regionId || "")}">
          <div class="crop-item-head">
            <strong>student_id</strong>
            <span class="muted">${Math.round(idr.elapsedMs || 0)} ms</span>
          </div>
          <div class="crop-pair">
            <figure>
              <figcaption>Raw ID Row</figcaption>
              <img src="${idr.rawCropUrl}" alt="Raw Student ID" />
            </figure>
            <figure>
              <figcaption>Grid-Removed OCR Input</figcaption>
              <img src="${idr.processedCropUrl}" alt="Processed Student ID" />
            </figure>
          </div>
          <div class="crop-ocr-line">
            <span>Raw OCR: <code class="mono">${escapeHtml(idr.rawOcr || "—")}</code></span>
            <span>Normalised ID: <strong class="mono">${escapeHtml(idr.normalised || "—")}</strong></span>
          </div>
          ${cellsHtml}
        </div>
      `;
    }

    // Bind crop-click -> highlight corresponding PDF overlay
    document.querySelectorAll(".crop-item[data-region-id]").forEach((el) => {
      el.addEventListener("click", () => {
        const rid = el.getAttribute("data-region-id");
        if (!rid) return;
        this.selectedRegionId = rid;
        this._syncRegionForm();
        this.drawOverlay();
        this._highlightCropCard(rid);
      });
    });
  }

  saveApproval() {
    const doc = this.getCurrentDoc();
    if (!doc) return;
    doc.approvedName = document.getElementById("inputApprovedName").value.trim();
    doc.approvedStudentId = document.getElementById("inputApprovedId").value.trim();
    doc.outputName = buildOutputFilename(doc.approvedName, doc.approvedStudentId, doc.sourceName);
    doc.status = doc.approvedName || doc.approvedStudentId ? "ready" : "review_required";
    doc.reviewReasons = [];
    this.renderRightPane(doc);
    this.callbacks.onDocUpdated?.(doc);
    showToast(`Saved: ${doc.outputName}`, "ok");
  }
}
