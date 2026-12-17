import { cropCanvas, preprocessHandwritingCrop } from "./pipeline.js";

/**
 * Slice a comb-box row (such as the 10-cell Student ID or 15-cell Name box) into N cells,
 * inset each cell to remove printed vertical borders, detect blank cells via ink density,
 * and build a clean border-free stitched canvas for TrOCR line recognition.
 */
export function sliceCombCells(rowCanvas, cellCount, insetPct = 12) {
  const n = Math.max(1, Math.floor(cellCount));
  const cellW = rowCanvas.width / n;
  const cellH = rowCanvas.height;

  const cells = [];
  for (let i = 0; i < n; i++) {
    const x0 = Math.round(i * cellW);
    const x1 = Math.round((i + 1) * cellW);
    const raw = cropCanvas(rowCanvas, {
      x: x0,
      y: 0,
      width: Math.max(2, x1 - x0),
      height: cellH,
    });

    // Inset horizontally & vertically inside each cell to eliminate printed comb borders
    const insetX = Math.max(1, Math.floor(raw.canvas.width * (insetPct / 100)));
    const insetY = Math.max(1, Math.floor(raw.canvas.height * (insetPct / 100)));
    const inner = cropCanvas(raw.canvas, {
      x: insetX,
      y: insetY,
      width: Math.max(2, raw.canvas.width - insetX * 2),
      height: Math.max(2, raw.canvas.height - insetY * 2),
    });

    const proc = preprocessHandwritingCrop(inner.canvas, { insetPct: 0, padPx: 4 });
    cells.push({
      index: i,
      rawDataUrl: raw.canvas.toDataURL("image/png"),
      processedCanvas: proc.canvas,
      processedDataUrl: proc.dataUrl,
      isBlank: proc.isBlank,
      inkRatio: proc.inkRatio,
      character: proc.isBlank ? "" : "?",
      warnings: [],
    });
  }

  // Stitch non-blank cells (or all cells up to last non-blank) into a clean grid-free horizontal strip
  // so TrOCR sees crisp spaced handwriting without vertical box lines!
  let lastNonBlank = -1;
  for (let i = cells.length - 1; i >= 0; i--) {
    if (!cells[i].isBlank) {
      lastNonBlank = i;
      break;
    }
  }

  const targetH = 56;
  const gapPx = 6;
  const margin = 12;
  const activeCount = lastNonBlank + 1;

  const stitched = document.createElement("canvas");
  if (activeCount <= 0) {
    stitched.width = 64;
    stitched.height = targetH;
    const ctx = stitched.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, stitched.width, stitched.height);
  } else {
    const scaledWidths = [];
    let totalW = margin * 2 + (activeCount - 1) * gapPx;
    for (let i = 0; i < activeCount; i++) {
      const c = cells[i].processedCanvas;
      const w = cells[i].isBlank
        ? Math.round(targetH * 0.45)
        : Math.max(18, Math.round((c.width / Math.max(1, c.height)) * (targetH - 12)));
      scaledWidths.push(w);
      totalW += w;
    }

    stitched.width = totalW;
    stitched.height = targetH;
    const ctx = stitched.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, stitched.width, stitched.height);

    let cursorX = margin;
    for (let i = 0; i < activeCount; i++) {
      const w = scaledWidths[i];
      if (!cells[i].isBlank) {
        ctx.drawImage(cells[i].processedCanvas, cursorX, 6, w, targetH - 12);
      }
      cursorX += w + gapPx;
    }
  }

  return {
    cells,
    stitchedCanvas: stitched,
    stitchedDataUrl: stitched.toDataURL("image/png"),
    nonBlankCount: cells.filter((c) => !c.isBlank).length,
    allBlank: lastNonBlank === -1,
  };
}
