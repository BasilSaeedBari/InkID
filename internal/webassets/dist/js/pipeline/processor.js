import { readSourcePdfBytes } from "../fs/browserFs.js";
import { renderPdfPage } from "../pdf/renderer.js";
import { alignPageToTemplate, applyAlignmentToRect } from "../image/registration.js";
import {
  cropCanvas,
  preprocessHandwritingCrop,
  rect01ToPixels,
  canvasToDataUrl,
} from "../image/pipeline.js";
import { cellCanvasToMnist28, sliceCombCells, stitchCombCells } from "../image/cells.js";
import {
  buildOutputFilename,
  combineNameParts,
  isLikelyHallucination,
  normaliseNamePart,
  normaliseStudentId,
} from "./normalize.js";
import { matchAgainstRoster } from "../roster/matcher.js";

/**
 * Slightly pad comb-box regions vertically so slight scan shifts still capture
 * the full printed top/bottom borders for projection-based grid removal.
 */
function padRectVertically(rect, padFraction = 0.12) {
  const padY = rect.height * padFraction;
  const y = Math.max(0, rect.y - padY);
  const bottom = Math.min(1, rect.y + rect.height + padY);
  return {
    x: rect.x,
    y,
    width: rect.width,
    height: Math.max(0.005, bottom - y),
  };
}

/**
 * Process a single DocumentResult through Stages 1–9.
 * Releases the full-page PDF canvas immediately after extracting compact crop thumbnails.
 */
export async function processSingleDocument(doc, options) {
  const { template, settings, recognizer, roster, enableOcr, onStage } = options;
  const timings = {};
  const reviewReasons = [];

  doc.status = "processing";
  doc.error = null;
  doc.reviewReasons = [];

  try {
    // Stage 1 & 2: Read PDF bytes & render page 1 only
    onStage?.("rendering");
    const tRender0 = performance.now();
    const pdfBytes = await readSourcePdfBytes(doc);
    const rendered = await renderPdfPage(pdfBytes, 1, settings.renderScale || 2.0);
    timings.renderMs = performance.now() - tRender0;
    doc.pageCount = rendered.pageCount;

    // Stage 3: Page registration / alignment
    onStage?.("alignment");
    const tAlign0 = performance.now();
    const alignment = alignPageToTemplate(rendered.canvas, template, settings.alignmentThreshold ?? 0.45);
    timings.alignMs = performance.now() - tAlign0;
    doc.alignment = alignment;

    if (alignment.needsReview) {
      reviewReasons.push(
        alignment.rotationDegrees !== 0
          ? `Page orientation appears rotated (${alignment.rotationDegrees}°)`
          : `Low anchor match score (${alignment.matchScore.toFixed(2)})`
      );
    }

    // Stage 4: Crop & recognise Name regions in template order
    onStage?.("name_ocr");
    const nameRegions = (template.regions || [])
      .filter((r) => r.kind === "name")
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    const nameFields = [];
    let totalNameOcrMs = 0;

    for (const reg of nameRegions) {
      const alignedRect = applyAlignmentToRect(reg.rect, alignment);
      const isComb = Boolean(reg.cellCount && reg.cellCount > 1);
      const cropRect = isComb ? padRectVertically(alignedRect, 0.12) : alignedRect;
      const pxRect = rect01ToPixels(cropRect, rendered.width, rendered.height);
      const rawCrop = cropCanvas(rendered.canvas, pxRect);

      let procDataUrl;
      let isBlank = false;
      let isPlaceholderDash = false;
      let nonBlankCellCount = 0;
      if (isComb) {
        const sliced = sliceCombCells(rawCrop.canvas, reg.cellCount, reg.inset ?? 10);
        procDataUrl = sliced.stitchedDataUrl;
        isBlank = sliced.allBlank;
        isPlaceholderDash = Boolean(sliced.isPlaceholderDash);
        nonBlankCellCount = sliced.nonBlankCount;
      } else {
        const proc = preprocessHandwritingCrop(rawCrop.canvas, { insetPct: reg.inset ?? 10 });
        procDataUrl = proc.dataUrl;
        isBlank = proc.isBlank;
      }

      let rawOcr = "";
      let normalised = "";
      let elapsedMs = 0;
      const warnings = [];

      if (isPlaceholderDash) {
        warnings.push("Placeholder dashes detected (treated as blank)");
      } else if (isBlank) {
        warnings.push("Field appears blank");
      } else if (enableOcr && recognizer) {
        const res = await recognizer.recognizeLine(procDataUrl);
        rawOcr = res.text || "";
        elapsedMs = res.elapsedMs || 0;
        totalNameOcrMs += elapsedMs;
        if (res.warnings?.length) warnings.push(...res.warnings);

        if (isLikelyHallucination(rawOcr, nonBlankCellCount)) {
          warnings.push("OCR output flagged as likely hallucination — please review");
          reviewReasons.push(`Name field "${reg.label}" OCR output flagged for review`);
        } else {
          const singleWord = isComb && (reg.label === "first_name" || reg.order === 1);
          normalised = normaliseNamePart(rawOcr, { singleWord });
        }
      }

      nameFields.push({
        regionId: reg.id,
        label: reg.label,
        rawOcr,
        normalised,
        rawCropUrl: canvasToDataUrl(rawCrop.canvas),
        processedCropUrl: procDataUrl,
        isBlank,
        elapsedMs,
        warnings,
      });
    }
    doc.nameFields = nameFields;
    timings.nameOcrMs = totalNameOcrMs;

    // Stage 5: Crop & recognise Student ID region
    onStage?.("id_ocr");
    const idRegion = (template.regions || []).find((r) => r.kind === "student_id");
    const idResult = {
      regionId: idRegion?.id || null,
      rawOcr: "",
      normalised: "",
      rawCropUrl: null,
      processedCropUrl: null,
      cellResults: [],
      elapsedMs: 0,
      warnings: [],
    };

    if (idRegion) {
      const alignedRect = applyAlignmentToRect(idRegion.rect, alignment);
      const cellCount = idRegion.cellCount || 0;
      const isComb = cellCount > 1;
      const cropRect = isComb ? padRectVertically(alignedRect, 0.25) : alignedRect;
      const pxRect = rect01ToPixels(cropRect, rendered.width, rendered.height);
      const rawCrop = cropCanvas(rendered.canvas, pxRect);
      idResult.rawCropUrl = canvasToDataUrl(rawCrop.canvas);

      let slicedCells = null;
      let usedDigitCnn = false;
      if (isComb) {
        const sliced = sliceCombCells(rawCrop.canvas, cellCount, idRegion.inset ?? 12);
        slicedCells = sliced.cells;
        idResult.processedCropUrl = sliced.stitchedDataUrl;
        idResult.cellResults = sliced.cells.map((c) => ({
          index: c.index,
          rawDataUrl: c.rawDataUrl,
          processedDataUrl: c.processedDataUrl,
          isBlank: c.isBlank,
          character: c.isBlank ? "" : "?",
          confidence: c.confidence ?? null,
          warnings: c.warnings,
        }));

        if (sliced.allBlank) {
          idResult.warnings.push("Student ID row appears blank");
        } else if (enableOcr && recognizer) {
          const nonBlankOrig = sliced.cells.filter((c) => !c.isBlank);
          const nonBlankOut = idResult.cellResults.filter((c) => !c.isBlank);

          // Primary pass: TrOCR on the clean grid-removed row strip
          const rowRes = await recognizer.recognizeLine(sliced.stitchedDataUrl);
          idResult.rawOcr = rowRes.text || "";
          idResult.elapsedMs = rowRes.elapsedMs || 0;
          const rowDigits = normaliseStudentId(idResult.rawOcr, true);

          if (rowDigits.length === nonBlankOut.length && nonBlankOut.length > 0) {
            // TrOCR returned all N digits: use it as primary, with optional fast MNIST-12 check
            idResult.normalised = rowDigits;
            for (let k = 0; k < nonBlankOut.length; k++) {
              nonBlankOut[k].character = rowDigits[k];
            }
            if (typeof recognizer.recognizeDigits === "function") {
              try {
                const patches = nonBlankOrig.map((c) =>
                  cellCanvasToMnist28(c.squareCanvas || c.processedCanvas)
                );
                const dRes = await recognizer.recognizeDigits(patches);
                idResult.elapsedMs += dRes?.elapsedMs || 0;
                if (dRes && dRes.digits && dRes.digits.length === nonBlankOut.length) {
                  let overrode = false;
                  const disagreed = [];
                  for (let k = 0; k < nonBlankOut.length; k++) {
                    const pred = dRes.predictions[k];
                    nonBlankOut[k].confidence = pred.confidence;
                    if (pred.digit !== rowDigits[k]) {
                      if (pred.confidence >= 0.99) {
                        nonBlankOut[k].character = pred.digit;
                        nonBlankOut[k].warnings.push(
                          `Digit CNN (99%+) overrode TrOCR "${rowDigits[k]}" -> "${pred.digit}"`
                        );
                        overrode = true;
                      } else {
                        disagreed.push(nonBlankOut[k].index + 1);
                      }
                    }
                  }
                  if (overrode) {
                    idResult.normalised = nonBlankOut.map((c) => c.character).join("");
                    idResult.rawOcr = `${rowDigits} (CNN: ${dRes.digits})`;
                  } else if (disagreed.length > 0) {
                    idResult.warnings.push(
                      `TrOCR (${rowDigits}) & Digit CNN (${dRes.digits}) disagreed on cell(s): ${disagreed.join(", ")}`
                    );
                  }
                }
              } catch {
                // MNIST-12 check is optional when TrOCR already returned all N digits
              }
            }
            usedDigitCnn = true;
          } else if (typeof recognizer.recognizeDigits === "function" && nonBlankOrig.length > 0) {
            // TrOCR dropped or merged digits: rescue with MNIST-12 (1 digit per non-blank cell)
            try {
              const patches = nonBlankOrig.map((c) =>
                cellCanvasToMnist28(c.squareCanvas || c.processedCanvas)
              );
              const dRes = await recognizer.recognizeDigits(patches);
              if (dRes && dRes.digits && dRes.digits.length === nonBlankOut.length) {
                idResult.rawOcr = rowDigits ? `${dRes.digits} (TrOCR: ${rowDigits})` : dRes.digits;
                idResult.normalised = dRes.digits;
                idResult.elapsedMs += dRes.elapsedMs || 0;
                const lowConfCells = [];
                for (let k = 0; k < nonBlankOut.length; k++) {
                  const pred = dRes.predictions[k];
                  nonBlankOut[k].character = pred.digit;
                  nonBlankOut[k].confidence = pred.confidence;
                  if (pred.confidence < 0.65) {
                    lowConfCells.push(nonBlankOut[k].index + 1);
                    nonBlankOut[k].warnings.push(
                      `Low digit confidence (${Math.round(pred.confidence * 100)}%)`
                    );
                  }
                }
                if (lowConfCells.length > 0) {
                  idResult.warnings.push(
                    `Low confidence on ID cell(s): ${lowConfCells.join(", ")}`
                  );
                  reviewReasons.push(
                    `Student ID has low-confidence digit(s) at position ${lowConfCells.join(", ")}`
                  );
                }
                usedDigitCnn = true;
              }
            } catch (cnnErr) {
              console.warn("Digit CNN unavailable, falling back to TrOCR split:", cnnErr);
            }
          }
        }
      } else {
        const proc = preprocessHandwritingCrop(rawCrop.canvas, { insetPct: idRegion.inset ?? 10 });
        idResult.processedCropUrl = proc.dataUrl;
        if (!proc.isBlank && enableOcr && recognizer) {
          const res = await recognizer.recognizeLine(proc.dataUrl);
          idResult.rawOcr = res.text || "";
          idResult.elapsedMs = res.elapsedMs || 0;
        }
      }

      if (!usedDigitCnn) {
        idResult.normalised = normaliseStudentId(idResult.rawOcr, true);

        // If row OCR digit count mismatches non-blank cells, try 2-half split first
        const nonBlankCells = idResult.cellResults.filter((c) => !c.isBlank);
        if (
          slicedCells &&
          nonBlankCells.length >= 6 &&
          idResult.normalised.length !== nonBlankCells.length &&
          enableOcr &&
          recognizer
        ) {
          const mid = Math.ceil(slicedCells.length / 2);
          const leftStitch = stitchCombCells(slicedCells.slice(0, mid));
          const rightStitch = stitchCombCells(slicedCells.slice(mid));
          let halfDigits = "";
          if (!leftStitch.allBlank) {
            const lr = await recognizer.recognizeLine(leftStitch.dataUrl);
            idResult.elapsedMs += lr.elapsedMs || 0;
            halfDigits += normaliseStudentId(lr.text || "", true);
          }
          if (!rightStitch.allBlank) {
            const rr = await recognizer.recognizeLine(rightStitch.dataUrl);
            idResult.elapsedMs += rr.elapsedMs || 0;
            halfDigits += normaliseStudentId(rr.text || "", true);
          }
          if (halfDigits.length > idResult.normalised.length) {
            idResult.normalised = halfDigits;
            idResult.warnings.push("Used two-half Student ID OCR split");
          }
        }

        // If still mismatched, run per-cell fallback and keep whichever recovers more digits
        if (
          nonBlankCells.length > 0 &&
          idResult.normalised.length !== nonBlankCells.length &&
          enableOcr &&
          recognizer
        ) {
          let perCellDigits = "";
          for (const cell of nonBlankCells) {
            const cellRes = await recognizer.recognizeLine(cell.processedDataUrl);
            idResult.elapsedMs += cellRes.elapsedMs || 0;
            const d = normaliseStudentId(cellRes.text || "", true);
            cell.character = d ? d[0] : "?";
            if (d) perCellDigits += d[0];
          }
          if (perCellDigits.length > idResult.normalised.length) {
            idResult.normalised = perCellDigits;
            idResult.warnings.push("Used per-cell digit recognition fallback");
          } else if (idResult.normalised) {
            // Reset all non-blank cells before mapping shorter row OCR so stale predictions don't linger
            for (const cell of nonBlankCells) cell.character = "?";
            let dIdx = 0;
            for (const cell of nonBlankCells) {
              if (dIdx < idResult.normalised.length) {
                cell.character = idResult.normalised[dIdx++];
              }
            }
          }
          if (idResult.normalised.length < nonBlankCells.length) {
            idResult.warnings.push("Some Student ID cells could not be read");
          }
        } else if (nonBlankCells.length > 0 && idResult.normalised) {
          for (const cell of nonBlankCells) cell.character = "?";
          let dIdx = 0;
          for (const cell of nonBlankCells) {
            if (dIdx < idResult.normalised.length) {
              cell.character = idResult.normalised[dIdx++];
            }
          }
        }
      }

      // Template-level idPrefix normalization (e.g., "202" for Heuser College)
      const idPrefix =
        template.idPrefix || (template.id === "heuser-college-exam-v1" ? "202" : "");
      if (idPrefix && idResult.normalised.length >= idPrefix.length) {
        const foundPrefix = idResult.normalised.slice(0, idPrefix.length);
        if (foundPrefix !== idPrefix) {
          let diffs = 0;
          for (let i = 0; i < idPrefix.length; i++) {
            if (foundPrefix[i] !== idPrefix[i]) diffs++;
          }
          if (diffs === 1) {
            idResult.normalised = idPrefix + idResult.normalised.slice(idPrefix.length);
            const nonBlankOut = idResult.cellResults.filter((c) => !c.isBlank);
            for (let i = 0; i < idPrefix.length && i < nonBlankOut.length; i++) {
              nonBlankOut[i].character = idPrefix[i];
            }
            idResult.warnings.push(`Corrected ID prefix "${foundPrefix}" -> "${idPrefix}"`);
          }
        }
      }
    }
    doc.idResult = idResult;
    timings.idOcrMs = idResult.elapsedMs;

    // Stage 7 & 8: Validation & optional Roster Matching
    onStage?.("validation");
    const combinedName = combineNameParts(nameFields.map((f) => f.normalised));
    const normId = idResult.normalised;

    const rosterMatch = matchAgainstRoster(combinedName, normId, roster);
    doc.rosterMatch = rosterMatch;

    // Default approved values: prefer canonical roster spelling ONLY on non-conflicting exact ID match
    let approvedName = combinedName;
    let approvedId = normId;
    if (rosterMatch && !rosterMatch.conflict && rosterMatch.isUnique && normId === rosterMatch.studentId) {
      approvedName = rosterMatch.name;
    }

    doc.approvedName = approvedName;
    doc.approvedStudentId = approvedId;
    doc.outputName = buildOutputFilename(approvedName, approvedId, doc.sourceName);

    // Determine conservative review status
    let status = "ready";

    if (!enableOcr) {
      status = "review_required";
      reviewReasons.push("Manual mode (OCR disabled)");
    }
    if (alignment.needsReview) {
      status = "alignment_review_required";
    }
    if (rosterMatch?.conflict) {
      status = "roster_conflict";
      reviewReasons.push(rosterMatch.reason);
    } else if (rosterMatch && !rosterMatch.isUnique) {
      if (status === "ready") status = "review_required";
      reviewReasons.push(rosterMatch.reason);
    }

    if (!approvedName) {
      if (status === "ready") status = "missing_name";
      reviewReasons.push("Candidate name could not be extracted");
    }

    if (!approvedId) {
      if (status === "ready") status = "missing_id";
      reviewReasons.push("Student ID could not be extracted");
    } else if (template.idPattern) {
      try {
        // Guard against legacy unescaped "^d{...}" string literals saved in IndexedDB
        const pat = template.idPattern.replace(/\^d\{/g, "^\\d{");
        const re = new RegExp(pat);
        if (!re.test(approvedId)) {
          if (status === "ready") status = "invalid_id_length";
          reviewReasons.push(`ID "${approvedId}" does not match expected pattern (${pat})`);
        }
      } catch {
        // ignore invalid user regex
      }
    }

    // If roster is loaded and exact ID was NOT found in roster, ask for review
    if (roster && roster.length > 0 && approvedId && !roster.some((r) => r.studentId === approvedId)) {
      if (status === "ready") status = "review_required";
      reviewReasons.push("Extracted ID was not found in the imported class roster");
    }

    doc.status = status;
    doc.reviewReasons = reviewReasons;
    doc.timings = timings;
  } catch (err) {
    doc.status = "processing_error";
    doc.error = err?.message || String(err);
    doc.reviewReasons = [doc.error];
    doc.timings = timings;
  }

  return doc;
}

/**
 * Scan all processed documents in the batch to flag duplicate student identities
 * (distinct from mere filename collisions).
 */
export function flagDuplicateIdentities(results) {
  const byId = new Map();
  for (const r of results) {
    if (!r.approvedStudentId || r.status === "processing_error") continue;
    const key = r.approvedStudentId.trim();
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(r);
  }

  for (const [id, docs] of byId.entries()) {
    if (docs.length > 1) {
      for (const d of docs) {
        if (d.status === "ready" || d.status === "review_required") {
          d.status = "duplicate_identity";
        }
        const msg = `Duplicate Student ID "${id}" appears in ${docs.length} PDFs`;
        if (!d.reviewReasons.includes(msg)) {
          d.reviewReasons.push(msg);
        }
      }
    }
  }
}
