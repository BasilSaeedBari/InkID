import { PINNED_URLS } from "../config.js";
import { buildOutputFilename, resolveCollision } from "../pipeline/normalize.js";
import { readSourcePdfBytes } from "./browserFs.js";

function csvEscape(val) {
  const s = val == null ? "" : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateBatchReportCsv(results) {
  const headers = [
    "Source Filename",
    "Output Filename",
    "Raw OCR Name",
    "Approved Name",
    "Raw OCR ID",
    "Approved ID",
    "Roster Match Status",
    "Review Status",
    "Alignment Score",
    "Processing Duration (ms)",
    "Export Status",
    "Notes",
  ];

  const rows = [headers.map(csvEscape).join(",")];
  for (const r of results) {
    const rawName = (r.nameFields || []).map((f) => f.rawOcr).filter(Boolean).join(" ");
    const totalMs = Object.values(r.timings || {}).reduce((a, b) => a + b, 0);
    rows.push(
      [
        r.sourceName,
        r.outputName || "",
        rawName,
        r.approvedName || "",
        r.idResult?.rawOcr || "",
        r.approvedStudentId || "",
        r.rosterMatch ? (r.rosterMatch.conflict ? "conflict" : r.rosterMatch.isUnique ? "matched" : "ambiguous") : "none",
        r.status,
        r.alignment ? r.alignment.matchScore.toFixed(3) : "",
        Math.round(totalMs),
        r.exportStatus || "not_exported",
        r.error || (r.reviewReasons || []).join("; "),
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return rows.join("\r\n");
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Copy original PDF bytes unchanged into the selected native output directory.
 * Never overwrites existing files silently.
 */
export async function exportToNativeDirectory(results, outputDirHandle, collisionPolicy = "suffix", onProgress) {
  const existingNames = new Set();
  for await (const [name] of outputDirHandle.entries()) {
    existingNames.add(name.toLowerCase());
  }

  let copied = 0;
  let skipped = 0;
  let errors = 0;

  const selected = results.filter((r) => r.selectedForExport && r.status !== "processing_error");
  for (let i = 0; i < selected.length; i++) {
    const doc = selected[i];
    try {
      const desired = buildOutputFilename(doc.approvedName, doc.approvedStudentId, doc.sourceName);
      let finalName = desired;
      if (existingNames.has(desired.toLowerCase())) {
        if (collisionPolicy === "skip") {
          doc.exportStatus = "skipped_collision";
          skipped++;
          continue;
        }
        finalName = resolveCollision(desired, existingNames);
      }

      const bytes = await readSourcePdfBytes(doc);
      const outHandle = await outputDirHandle.getFileHandle(finalName, { create: true });
      const writable = await outHandle.createWritable();
      await writable.write(bytes);
      await writable.close();

      existingNames.add(finalName.toLowerCase());
      doc.outputName = finalName;
      doc.status = "exported";
      doc.exportStatus = "copied";
      copied++;
    } catch (err) {
      doc.status = "export_error";
      doc.exportStatus = `error: ${err.message}`;
      errors++;
    }
    onProgress?.(i + 1, selected.length, doc.sourceName);
  }

  // Also write papersort_report.csv into output folder (never overwriting)
  try {
    const reportCsv = generateBatchReportCsv(results);
    const reportName = resolveCollision("papersort_report.csv", existingNames).replace(/\.pdf$/i, ".csv");
    const repHandle = await outputDirHandle.getFileHandle(reportName, { create: true });
    const writable = await repHandle.createWritable();
    await writable.write(new TextEncoder().encode(reportCsv));
    await writable.close();
  } catch (err) {
    console.warn("Could not write CSV report into output folder:", err);
  }

  return { copied, skipped, errors };
}

/**
 * Fallback ZIP export using pinned fflate (store-only compression since PDFs are already compressed).
 */
export async function exportToZipFallback(results, collisionPolicy = "suffix", onProgress) {
  const fflate = await import(PINNED_URLS.fflateModule);
  const existingNames = new Set();
  const zipEntries = {};

  let copied = 0;
  let skipped = 0;
  let errors = 0;

  const selected = results.filter((r) => r.selectedForExport && r.status !== "processing_error");
  for (let i = 0; i < selected.length; i++) {
    const doc = selected[i];
    try {
      const desired = buildOutputFilename(doc.approvedName, doc.approvedStudentId, doc.sourceName);
      let finalName = desired;
      if (existingNames.has(desired.toLowerCase())) {
        if (collisionPolicy === "skip") {
          doc.exportStatus = "skipped_collision";
          skipped++;
          continue;
        }
        finalName = resolveCollision(desired, existingNames);
      }

      const bytes = await readSourcePdfBytes(doc);
      // Level 0 = store without wasting CPU re-compressing PDF streams
      zipEntries[finalName] = [bytes, { level: 0 }];
      existingNames.add(finalName.toLowerCase());
      doc.outputName = finalName;
      doc.status = "exported";
      doc.exportStatus = "zipped";
      copied++;
    } catch (err) {
      doc.status = "export_error";
      doc.exportStatus = `error: ${err.message}`;
      errors++;
    }
    onProgress?.(i + 1, selected.length, doc.sourceName);
  }

  const csvBytes = new TextEncoder().encode(generateBatchReportCsv(results));
  zipEntries["papersort_report.csv"] = [csvBytes, { level: 6 }];

  const zipped = fflate.zipSync(zipEntries);
  const blob = new Blob([zipped], { type: "application/zip" });
  const stamp = new Date().toISOString().slice(0, 10);
  triggerBlobDownload(blob, `PaperSort_Export_${stamp}.zip`);

  return { copied, skipped, errors };
}
