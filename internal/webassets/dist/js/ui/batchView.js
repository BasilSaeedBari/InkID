import { STATUS_LABELS, STATUS_PRIORITY } from "../models/types.js";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderResultsTable(state, onInspectDoc) {
  const tbody = document.getElementById("resultsTableBody");
  const search = (document.getElementById("searchResults").value || "").trim().toLowerCase();
  const filter = document.getElementById("filterStatus").value;

  let rows = [...state.results];

  // Priority-sort: problematic items first
  rows.sort((a, b) => {
    const pa = STATUS_PRIORITY[a.status] ?? 50;
    const pb = STATUS_PRIORITY[b.status] ?? 50;
    if (pa !== pb) return pa - pb;
    return a.sourceName.localeCompare(b.sourceName, undefined, { numeric: true });
  });

  if (filter === "needs_attention") {
    rows = rows.filter((r) => !["ready", "exported", "queued"].includes(r.status));
  } else if (filter !== "all") {
    rows = rows.filter((r) => r.status === filter);
  }

  if (search) {
    rows = rows.filter((r) => {
      const hay = `${r.sourceName} ${r.approvedName} ${r.approvedStudentId} ${r.outputName}`.toLowerCase();
      return hay.includes(search);
    });
  }

  if (rows.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="8">${
      state.results.length === 0
        ? 'No PDFs loaded yet. Select an input folder above, or open a sample PDF in <strong>Inspect &amp; Teach</strong> mode.'
        : "No documents match the current filter/search."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((doc) => {
      const badge = STATUS_LABELS[doc.status] || { text: doc.status, cls: "badge-neutral" };
      const rosterBadge = !doc.rosterMatch
        ? '<span class="muted small">—</span>'
        : doc.rosterMatch.conflict
          ? '<span class="badge badge-err">Conflict</span>'
          : doc.rosterMatch.isUnique
            ? '<span class="badge badge-ok">Matched</span>'
            : '<span class="badge badge-warn">Ambiguous</span>';

      const rawName = (doc.nameFields || []).map((f) => f.rawOcr).filter(Boolean).join(" ");
      const nameSub =
        rawName && rawName !== doc.approvedName
          ? `<div class="muted small">OCR: ${escapeHtml(rawName)}</div>`
          : "";

      const disabledChk = doc.status === "processing_error" ? "disabled" : "";
      const checkedAttr = doc.selectedForExport && !disabledChk ? "checked" : "";

      return `
        <tr data-doc-id="${escapeHtml(doc.id)}">
          <td class="col-check" data-no-inspect="1">
            <input type="checkbox" class="row-export-chk" data-doc-id="${escapeHtml(doc.id)}" ${checkedAttr} ${disabledChk} />
          </td>
          <td class="mono small">${escapeHtml(doc.sourceName)}</td>
          <td>
            <div class="strong">${escapeHtml(doc.approvedName || "—")}</div>
            ${nameSub}
          </td>
          <td class="mono">${escapeHtml(doc.approvedStudentId || "—")}</td>
          <td>${rosterBadge}</td>
          <td><span class="badge ${badge.cls}" title="${escapeHtml((doc.reviewReasons || []).join("; "))}">${escapeHtml(badge.text)}</span></td>
          <td class="mono small">${escapeHtml(doc.outputName || "—")}</td>
          <td><button type="button" class="btn btn-ghost btn-sm btn-row-inspect" data-doc-id="${escapeHtml(doc.id)}">Inspect</button></td>
        </tr>
      `;
    })
    .join("");

  // Bind row clicks & export checkbox toggles
  tbody.querySelectorAll("tr[data-doc-id]").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if (e.target.closest("[data-no-inspect]")) return;
      const docId = tr.getAttribute("data-doc-id");
      onInspectDoc(docId);
    });
  });

  tbody.querySelectorAll(".row-export-chk").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const docId = chk.getAttribute("data-doc-id");
      const doc = state.results.find((r) => r.id === docId);
      if (doc) doc.selectedForExport = chk.checked;
      updateBatchStats(state);
    });
  });
}

export function updateBatchStats(state) {
  const total = state.results.length;
  const done = state.results.filter((r) => r.status !== "queued" && r.status !== "processing").length;
  const ready = state.results.filter((r) => r.status === "ready" || r.status === "exported").length;
  const errors = state.results.filter((r) => r.status === "processing_error" || r.status === "export_error").length;
  const review = done - ready - errors;

  document.getElementById("progressCounts").textContent = `${done} / ${total} PDFs`;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  document.getElementById("progressPercent").textContent = `${pct}%`;
  document.getElementById("progressBar").style.width = `${pct}%`;

  document.getElementById("statReady").textContent = String(ready);
  document.getElementById("statReview").textContent = String(Math.max(0, review));
  document.getElementById("statErrors").textContent = String(errors);

  const timedDocs = state.results.filter((r) => r.timings && Object.keys(r.timings).length > 0);
  if (timedDocs.length > 0) {
    const totalMs = timedDocs.reduce(
      (sum, d) => sum + Object.values(d.timings).reduce((a, b) => a + b, 0),
      0
    );
    const avg = Math.round(totalMs / timedDocs.length);
    document.getElementById("statAvgMs").textContent = avg >= 1000 ? `${(avg / 1000).toFixed(1)}s` : `${avg}ms`;
  } else {
    document.getElementById("statAvgMs").textContent = "—";
  }

  const hasExportable = state.results.some((r) => r.selectedForExport && r.status !== "processing_error");
  document.getElementById("btnExportApproved").disabled = !hasExportable || state.isProcessing;
  document.getElementById("btnExportCsvOnly").disabled = total === 0;
  document.getElementById("btnStartBatch").disabled = total === 0 || state.isProcessing;
}
