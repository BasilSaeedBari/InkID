import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "./config.js";
import { createDocumentResult } from "./models/types.js";
import { listTemplates, saveTemplate } from "./storage/templates.js";
import {
  detectFsCapabilities,
  parseFallbackFileList,
  pickInputDirectoryNative,
  pickOutputDirectoryNative,
} from "./fs/browserFs.js";
import {
  exportToNativeDirectory,
  exportToZipFallback,
  generateBatchReportCsv,
  triggerBlobDownload,
} from "./fs/exporter.js";
import { parseRosterCsv } from "./roster/matcher.js";
import { ManualNoOpRecognizer, TrOcrWorkerRecognizer } from "./ocr/recognizer.js";
import { flagDuplicateIdentities, processSingleDocument } from "./pipeline/processor.js";
import { renderResultsTable, updateBatchStats } from "./ui/batchView.js";
import { InspectorController } from "./ui/inspector.js";
import { showToast } from "./ui/toast.js";

const state = {
  settings: loadSettings(),
  fsCaps: detectFsCapabilities(),
  templates: [],
  activeTemplate: null,
  inputDirHandle: null,
  outputDirHandle: null,
  roster: [],
  results: [],
  ignoredCount: 0,
  isProcessing: false,
  isPaused: false,
  cancelRequested: false,
  recognizer: null,
};

let inspector = null;

async function init() {
  applyTheme(state.settings.theme);
  setupFsBanner();

  state.templates = await listTemplates();
  state.activeTemplate = state.templates[0];
  populateTemplateDropdown();

  inspector = new InspectorController(state, {
    onDocUpdated: () => {
      flagDuplicateIdentities(state.results);
      renderResultsTable(state, openInInspector);
      updateBatchStats(state);
    },
    onSaveTemplate: handleSaveTemplate,
  });

  bindTopbar();
  bindBatchControls();
  bindInspectorNav();
  bindSettingsModal();
  bindKeyboardShortcuts();

  updateBatchStats(state);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
}

function setupFsBanner() {
  const pill = document.getElementById("fsModePill");
  const banner = document.getElementById("compatBanner");
  if (state.fsCaps.mode === "native_fs") {
    pill.textContent = "Native Folder Mode (Chromium)";
    pill.className = "badge badge-ok";
    banner.classList.add("hidden");
  } else {
    pill.textContent = "ZIP Fallback Mode";
    pill.className = "badge badge-warn";
    banner.textContent =
      "Your browser does not support direct folder writing (File System Access API). InkID will read PDFs via folder upload and export renamed copies + CSV report as a local ZIP download.";
    banner.classList.remove("hidden");
    document.getElementById("outputFolderLabel").textContent = "ZIP download (automatic in fallback mode)";
    document.getElementById("btnSelectOutput").disabled = true;
  }
}

function populateTemplateDropdown() {
  const sel = document.getElementById("globalTemplateSelect");
  sel.innerHTML = state.templates
    .map((t) => `<option value="${t.id}">${t.name}</option>`)
    .join("");
  if (state.activeTemplate) {
    sel.value = state.activeTemplate.id;
  }
}

function setMode(mode) {
  const isInspect = mode === "inspect";
  document.getElementById("viewUse").classList.toggle("active", !isInspect);
  document.getElementById("viewInspect").classList.toggle("active", isInspect);
  document.getElementById("btnModeUse").classList.toggle("active", !isInspect);
  document.getElementById("btnModeInspect").classList.toggle("active", isInspect);
  if (isInspect && !inspector.currentDocId && state.results.length > 0) {
    inspector.openDocument(state.results[0].id);
  }
}

function openInInspector(docId) {
  setMode("inspect");
  inspector.openDocument(docId);
}

function setModelStatus(status, label) {
  const pill = document.getElementById("modelStatusBadge");
  pill.className = `status-pill status-${status}`;
  document.getElementById("modelStatusText").textContent = label;
}

async function ensureRecognizer() {
  const enableOcr = document.getElementById("chkEnableOcr").checked;
  if (!enableOcr) {
    return new ManualNoOpRecognizer();
  }
  if (!state.recognizer || state.recognizer.modelId !== state.settings.modelId) {
    if (state.recognizer) await state.recognizer.dispose();
    state.recognizer = new TrOcrWorkerRecognizer(state.settings.modelId, state.settings.useLocalModels);
  }
  if (!state.recognizer.isLoaded) {
    setModelStatus("loading", "OCR: Downloading...");
    const progWrap = document.getElementById("modelProgressWrap");
    progWrap.classList.remove("hidden");
    try {
      const fileProgress = new Map();
      let maxOverallPct = 0;
      await state.recognizer.load((p) => {
        if (p.file && p.total > 0) {
          fileProgress.set(p.file, { loaded: p.loaded || 0, total: p.total });
        }
        let overallPct = Math.round(p.progress || 0);
        if (fileProgress.size > 0) {
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const entry of fileProgress.values()) {
            sumLoaded += entry.loaded;
            sumTotal += entry.total;
          }
          if (sumTotal > 0) {
            overallPct = Math.round((sumLoaded / sumTotal) * 100);
          }
        }
        maxOverallPct = Math.max(maxOverallPct, Math.min(99, overallPct));
        document.getElementById("modelProgressFile").textContent = `${p.status}: ${p.file}`;
        document.getElementById("modelProgressPct").textContent = `${maxOverallPct}%`;
        document.getElementById("modelProgressBar").style.width = `${maxOverallPct}%`;
        setModelStatus("loading", `OCR: ${maxOverallPct}%`);
      });
      setModelStatus("ready", "OCR: Ready (WASM)");
      progWrap.classList.add("hidden");
    } catch (err) {
      setModelStatus("error", "OCR: Load Failed");
      progWrap.classList.add("hidden");
      showToast(`OCR model failed to load: ${err.message}. You can uncheck OCR to use Manual Mode.`, "error", 6000);
      throw err;
    }
  }
  return state.recognizer;
}

function bindTopbar() {
  document.getElementById("btnModeUse").addEventListener("click", () => setMode("use"));
  document.getElementById("btnModeInspect").addEventListener("click", () => setMode("inspect"));

  document.getElementById("globalTemplateSelect").addEventListener("change", (e) => {
    const found = state.templates.find((t) => t.id === e.target.value);
    if (found) {
      state.activeTemplate = found;
      inspector.drawOverlay();
      showToast(`Switched template to "${found.name}"`, "info");
    }
  });

  document.getElementById("btnThemeToggle").addEventListener("click", () => {
    state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
    applyTheme(state.settings.theme);
    saveSettings(state.settings);
  });
}

function bindBatchControls() {
  // Input folder picker
  document.getElementById("btnSelectInput").addEventListener("click", async () => {
    if (state.fsCaps.mode === "native_fs") {
      try {
        const picked = await pickInputDirectoryNative();
        loadInputEntries(picked);
      } catch (err) {
        if (err.name !== "AbortError") showToast(err.message, "error");
      }
    } else {
      document.getElementById("fallbackInputDir").click();
    }
  });

  document.getElementById("fallbackInputDir").addEventListener("change", (e) => {
    if (!e.target.files?.length) return;
    loadInputEntries(parseFallbackFileList(e.target.files));
    e.target.value = "";
  });

  // Output folder picker
  document.getElementById("btnSelectOutput").addEventListener("click", async () => {
    try {
      state.outputDirHandle = await pickOutputDirectoryNative(state.inputDirHandle);
      document.getElementById("outputFolderLabel").textContent = `Selected: ${state.outputDirHandle.name}`;
      showToast(`Output folder set to "${state.outputDirHandle.name}"`, "ok");
    } catch (err) {
      if (err.name !== "AbortError") showToast(err.message, "error", 5000);
    }
  });

  // Optional Roster CSV
  document.getElementById("btnSelectRoster").addEventListener("click", () => {
    document.getElementById("rosterFileInput").click();
  });
  document.getElementById("rosterFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    state.roster = parseRosterCsv(text);
    document.getElementById("rosterLabel").textContent = `${file.name} (${state.roster.length} students)`;
    document.getElementById("btnClearRoster").classList.remove("hidden");
    showToast(`Imported ${state.roster.length} students from roster CSV.`, "ok");
    e.target.value = "";
  });
  document.getElementById("btnClearRoster").addEventListener("click", () => {
    state.roster = [];
    document.getElementById("rosterLabel").textContent = "Columns: student_id,name";
    document.getElementById("btnClearRoster").classList.add("hidden");
  });

  // Warmup OCR model
  document.getElementById("btnPreloadModel").addEventListener("click", async () => {
    try {
      await ensureRecognizer();
      showToast("Local TrOCR model is cached and ready.", "ok");
    } catch {
      // handled in ensureRecognizer
    }
  });

  // Batch Start / Pause / Cancel
  document.getElementById("btnStartBatch").addEventListener("click", startBatchProcessing);
  document.getElementById("btnPauseBatch").addEventListener("click", () => {
    state.isPaused = !state.isPaused;
    document.getElementById("btnPauseBatch").textContent = state.isPaused ? "Resume" : "Pause";
    document.getElementById("batchStageLabel").textContent = state.isPaused ? "Paused" : "Running";
  });
  document.getElementById("btnCancelBatch").addEventListener("click", () => {
    state.cancelRequested = true;
    state.isPaused = false;
    showToast("Cancelling after current PDF...", "info");
  });

  // Search, Filter, Select All
  document.getElementById("searchResults").addEventListener("input", () => renderResultsTable(state, openInInspector));
  document.getElementById("filterStatus").addEventListener("change", () => renderResultsTable(state, openInInspector));
  document.getElementById("chkSelectAllExport").addEventListener("change", (e) => {
    const checked = e.target.checked;
    for (const r of state.results) {
      if (r.status !== "processing_error") r.selectedForExport = checked;
    }
    renderResultsTable(state, openInInspector);
    updateBatchStats(state);
  });

  // Export CSV only
  document.getElementById("btnExportCsvOnly").addEventListener("click", () => {
    const csv = generateBatchReportCsv(state.results);
    triggerBlobDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), "inkid_report.csv");
  });

  // Export Copies (explicit user action)
  document.getElementById("btnExportApproved").addEventListener("click", handleExportCopies);
}

function loadInputEntries(picked) {
  state.inputDirHandle = picked.dirHandle;
  state.ignoredCount = picked.ignoredCount;
  state.results = picked.pdfEntries.map((entry, i) => createDocumentResult(entry, i));

  document.getElementById("inputFolderLabel").textContent =
    `${picked.dirName} (${state.results.length} PDF${state.results.length === 1 ? "" : "s"})`;
  document.getElementById("ignoredFilesNote").textContent =
    picked.ignoredCount > 0 ? `(${picked.ignoredCount} non-PDF files ignored)` : "";
  document.getElementById("currentFileLabel").textContent =
    `Loaded ${state.results.length} PDFs. Click "Start Processing" to begin.`;

  renderResultsTable(state, openInInspector);
  updateBatchStats(state);
  showToast(`Discovered ${state.results.length} PDFs in "${picked.dirName}".`, "ok");
}

async function startBatchProcessing() {
  if (state.results.length === 0 || state.isProcessing) return;

  let recognizer;
  try {
    recognizer = await ensureRecognizer();
  } catch {
    return;
  }

  state.isProcessing = true;
  state.isPaused = false;
  state.cancelRequested = false;

  document.getElementById("btnStartBatch").disabled = true;
  document.getElementById("btnPauseBatch").classList.remove("hidden");
  document.getElementById("btnCancelBatch").classList.remove("hidden");
  document.getElementById("batchStageLabel").textContent = "Running";
  document.getElementById("batchStageLabel").className = "badge badge-info";

  const enableOcr = document.getElementById("chkEnableOcr").checked;

  for (let i = 0; i < state.results.length; i++) {
    while (state.isPaused && !state.cancelRequested) {
      await new Promise((r) => setTimeout(r, 150));
    }
    if (state.cancelRequested) break;

    const doc = state.results[i];
    document.getElementById("currentFileLabel").textContent =
      `Processing (${i + 1}/${state.results.length}): ${doc.sourceName}`;

    await processSingleDocument(doc, {
      template: state.activeTemplate,
      settings: state.settings,
      recognizer,
      roster: state.roster,
      enableOcr,
      onStage: (stage) => {
        document.getElementById("batchStageLabel").textContent = stage;
      },
    });

    renderResultsTable(state, openInInspector);
    updateBatchStats(state);
    // Yield to browser paint loop so UI stays 100% responsive
    await new Promise((r) => setTimeout(r, 10));
  }

  flagDuplicateIdentities(state.results);
  state.isProcessing = false;
  document.getElementById("btnPauseBatch").classList.add("hidden");
  document.getElementById("btnCancelBatch").classList.add("hidden");
  document.getElementById("batchStageLabel").textContent = state.cancelRequested ? "Cancelled" : "Complete";
  document.getElementById("batchStageLabel").className = state.cancelRequested ? "badge badge-warn" : "badge badge-ok";
  document.getElementById("currentFileLabel").textContent = state.cancelRequested
    ? "Batch cancelled by user."
    : "Batch processing complete. Review flagged rows before exporting.";

  renderResultsTable(state, openInInspector);
  updateBatchStats(state);
}

async function handleExportCopies() {
  const policy = state.settings.collisionPolicy || "suffix";
  try {
    let summary;
    if (state.fsCaps.mode === "native_fs") {
      if (!state.outputDirHandle) {
        state.outputDirHandle = await pickOutputDirectoryNative(state.inputDirHandle);
        document.getElementById("outputFolderLabel").textContent = `Selected: ${state.outputDirHandle.name}`;
      }
      summary = await exportToNativeDirectory(state.results, state.outputDirHandle, policy, (done, total, name) => {
        document.getElementById("currentFileLabel").textContent = `Exporting (${done}/${total}): ${name}`;
      });
    } else {
      summary = await exportToZipFallback(state.results, policy, (done, total, name) => {
        document.getElementById("currentFileLabel").textContent = `Packaging ZIP (${done}/${total}): ${name}`;
      });
    }

    renderResultsTable(state, openInInspector);
    updateBatchStats(state);
    showToast(
      `Export complete: ${summary.copied} copied, ${summary.skipped} skipped, ${summary.errors} errors.`,
      summary.errors > 0 ? "error" : "ok",
      5000
    );
  } catch (err) {
    if (err.name !== "AbortError") {
      showToast(`Export failed: ${err.message}`, "error", 5000);
    }
  }
}

function bindInspectorNav() {
  document.getElementById("btnBackToUse").addEventListener("click", () => setMode("use"));

  const stepDoc = (delta) => {
    if (state.results.length === 0) return;
    const idx = state.results.findIndex((r) => r.id === inspector.currentDocId);
    const nextIdx = Math.max(0, Math.min(state.results.length - 1, (idx === -1 ? 0 : idx) + delta));
    inspector.openDocument(state.results[nextIdx].id);
  };

  document.getElementById("btnInspectPrev").addEventListener("click", () => stepDoc(-1));
  document.getElementById("btnInspectNext").addEventListener("click", () => stepDoc(1));

  // Open single PDF directly in Inspect & Teach mode
  document.getElementById("btnLoadSamplePdf").addEventListener("click", () => {
    document.getElementById("singlePdfInput").click();
  });
  document.getElementById("singlePdfInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const doc = createDocumentResult({ name: file.name, size: file.size, file }, state.results.length);
    state.results.unshift(doc);
    renderResultsTable(state, openInInspector);
    updateBatchStats(state);
    await inspector.openDocument(doc.id);
    e.target.value = "";
  });

  // Re-run recognition on current PDF
  document.getElementById("btnRerunCurrent").addEventListener("click", async () => {
    const doc = inspector.getCurrentDoc();
    if (!doc) return;
    let recognizer;
    try {
      recognizer = await ensureRecognizer();
    } catch {
      return;
    }
    showToast(`Re-running extraction on ${doc.sourceName}...`, "info");
    await processSingleDocument(doc, {
      template: state.activeTemplate,
      settings: state.settings,
      recognizer,
      roster: state.roster,
      enableOcr: document.getElementById("chkEnableOcr").checked,
    });
    flagDuplicateIdentities(state.results);
    inspector.renderRightPane(doc);
    inspector.drawOverlay();
    renderResultsTable(state, openInInspector);
    updateBatchStats(state);
    showToast("Extraction updated.", "ok");
  });

  // Export / Import template JSON
  document.getElementById("btnExportTemplateJson").addEventListener("click", () => {
    const tpl = state.activeTemplate;
    if (!tpl) return;
    const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: "application/json" });
    triggerBlobDownload(blob, `${tpl.id}.template.json`);
  });

  document.getElementById("btnImportTemplateJson").addEventListener("click", () => {
    document.getElementById("importTemplateInput").click();
  });
  document.getElementById("importTemplateInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const tpl = JSON.parse(await file.text());
      if (!tpl.id || !Array.isArray(tpl.regions)) throw new Error("Invalid template JSON");
      await saveTemplate(tpl);
      state.templates = await listTemplates();
      state.activeTemplate = state.templates.find((t) => t.id === tpl.id) || state.templates[0];
      populateTemplateDropdown();
      inspector.drawOverlay();
      showToast(`Imported template "${tpl.name}".`, "ok");
    } catch (err) {
      showToast(`Import failed: ${err.message}`, "error");
    }
    e.target.value = "";
  });
}

async function handleSaveTemplate() {
  const cur = state.activeTemplate;
  if (!cur) return;
  const newName = prompt("Save template preset as:", cur.name);
  if (!newName) return;
  const copy = structuredClone(cur);
  if (newName !== cur.name) {
    copy.id = `tpl_${Date.now()}`;
    copy.version = 1;
  } else {
    copy.version = (copy.version || 1) + 1;
  }
  copy.name = newName.trim();
  await saveTemplate(copy);
  state.templates = await listTemplates();
  state.activeTemplate = state.templates.find((t) => t.id === copy.id) || copy;
  populateTemplateDropdown();
  showToast(`Saved template "${copy.name}" (v${copy.version}).`, "ok");
}

function bindSettingsModal() {
  const dlg = document.getElementById("settingsDialog");
  document.getElementById("btnOpenSettings").addEventListener("click", () => {
    document.getElementById("setRenderScale").value = state.settings.renderScale;
    document.getElementById("setAlignThreshold").value = state.settings.alignmentThreshold;
    document.getElementById("setModelId").value = state.settings.modelId;
    document.getElementById("setUseLocalModels").checked = state.settings.useLocalModels;
    document.getElementById("setCollisionPolicy").value = state.settings.collisionPolicy;
    dlg.showModal();
  });

  document.getElementById("btnSaveSettings").addEventListener("click", () => {
    state.settings.renderScale = parseFloat(document.getElementById("setRenderScale").value) || 2.0;
    state.settings.alignmentThreshold = parseFloat(document.getElementById("setAlignThreshold").value) || 0.45;
    state.settings.modelId = document.getElementById("setModelId").value.trim() || DEFAULT_SETTINGS.modelId;
    state.settings.useLocalModels = document.getElementById("setUseLocalModels").checked;
    state.settings.collisionPolicy = document.getElementById("setCollisionPolicy").value;
    saveSettings(state.settings);
    dlg.close();
    showToast("Settings saved.", "ok");
  });

  document.getElementById("btnResetSettings").addEventListener("click", () => {
    state.settings = { ...DEFAULT_SETTINGS };
    saveSettings(state.settings);
    applyTheme(state.settings.theme);
    dlg.close();
    showToast("Settings reset to defaults.", "info");
  });
}

function bindKeyboardShortcuts() {
  window.addEventListener("keydown", (e) => {
    const inInspect = document.getElementById("viewInspect").classList.contains("active");
    if (!inInspect) return;

    const tag = (e.target?.tagName || "").toLowerCase();
    const isTyping = tag === "input" || tag === "textarea" || tag === "select";

    if (e.key === "Escape") {
      setMode("use");
      return;
    }
    if (e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      inspector.saveApproval();
      return;
    }
    if (isTyping) return;

    if (e.key === "ArrowUp") {
      e.preventDefault();
      document.getElementById("btnInspectPrev").click();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      document.getElementById("btnInspectNext").click();
    } else if (e.key.toLowerCase() === "r") {
      e.preventDefault();
      document.getElementById("btnRerunCurrent").click();
    }
  });
}

init();
