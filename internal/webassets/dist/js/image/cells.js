import {
  cropCanvas,
  isDashStroke,
  preprocessHandwritingCrop,
  toGrayscale,
} from "./pipeline.js";

/**
 * Compute adaptive dark-pixel threshold for a grayscale buffer using the 90th-percentile background.
 */
function computeDarkThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const target = Math.floor(gray.length * 0.9);
  let acc = 0;
  let bgVal = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) {
      bgVal = v;
      break;
    }
  }
  const bg = Math.max(180, bgVal);
  return Math.min(225, bg - 25);
}

/**
 * Detect printed top/bottom horizontal borders via row dark-pixel projection,
 * erase continuous horizontal grid rows on a working canvas, and return the safe [yStart, yEnd) band.
 */
function cleanHorizontalBorders(rowCanvas, insetPct) {
  const w = rowCanvas.width;
  const h = rowCanvas.height;
  const work = document.createElement("canvas");
  work.width = w;
  work.height = h;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(rowCanvas, 0, 0);

  const imgData = ctx.getImageData(0, 0, w, h);
  const gray = toGrayscale(imgData);
  const darkThresh = computeDarkThreshold(gray);

  const hCov = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let darkCount = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      if (gray[rowOff + x] < darkThresh) darkCount++;
    }
    hCov[y] = darkCount / Math.max(1, w);
  }

  const topBandEnd = Math.floor(h * 0.35);
  const botBandStart = Math.ceil(h * 0.65);

  let yTop = -1;
  for (let y = 0; y < topBandEnd; y++) {
    if (hCov[y] >= 0.4) yTop = y;
  }

  let yBot = -1;
  for (let y = h - 1; y >= botBandStart; y--) {
    if (hCov[y] >= 0.4) yBot = y;
  }

  // Erase only true continuous horizontal border rows (>= 48% dark coverage)
  // so digits touching near the top/bottom border are not clipped.
  const eraseRow = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    if ((y < topBandEnd || y >= botBandStart) && hCov[y] >= 0.48) {
      eraseRow[y] = 1;
    } else if (hCov[y] >= 0.6) {
      eraseRow[y] = 1;
    }
  }

  const data = imgData.data;
  for (let y = 0; y < h; y++) {
    if (!eraseRow[y]) continue;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);

  const fallbackInset = Math.min(Math.max(1, Math.floor(h * (Math.min(insetPct, 6) / 100))), 3);
  let yStart = yTop >= 0 ? yTop + 1 : fallbackInset;
  let yEnd = yBot >= 0 ? yBot : h - fallbackInset;

  if (yEnd - yStart < 8) {
    yStart = fallbackInset;
    yEnd = Math.max(yStart + 8, h - fallbackInset);
  }

  return {
    canvas: work,
    gray,
    darkThresh,
    yStart: Math.max(0, Math.min(h - 2, yStart)),
    yEnd: Math.max(2, Math.min(h, yEnd)),
  };
}

/**
 * Fit a periodic vertical comb-divider grid (offset + i * step) to the row's vertical dark-pixel projection,
 * then refine each interior divider locally to snap onto the printed vertical lines.
 */
function detectVerticalDividers(gray, w, h, yStart, yEnd, n, darkThresh) {
  const innerY0 = Math.min(h - 1, yStart + 2);
  const innerY1 = Math.max(innerY0 + 1, yEnd - 2);
  const bandH = Math.max(1, innerY1 - innerY0);

  const vCov = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let darkCount = 0;
    for (let y = innerY0; y < innerY1; y++) {
      if (gray[y * w + x] < darkThresh) darkCount++;
    }
    vCov[x] = darkCount / bandH;
  }

  const nomW = w / n;
  let bestScore = -1;
  let bestOff = 0;
  let bestStep = nomW;

  const minStep = nomW * 0.92;
  const maxStep = nomW * 1.08;
  const stepCount = 25;
  const minOff = -nomW * 0.25;
  const maxOff = nomW * 0.25;
  const offCount = 21;

  for (let si = 0; si < stepCount; si++) {
    const step = minStep + ((maxStep - minStep) * si) / (stepCount - 1);
    for (let oi = 0; oi < offCount; oi++) {
      const off = minOff + ((maxOff - minOff) * oi) / (offCount - 1);
      let score = 0;
      for (let i = 1; i < n; i++) {
        const cx = Math.round(off + i * step);
        if (cx >= 0 && cx < w) {
          let s = vCov[cx];
          if (cx > 0) s = Math.max(s, vCov[cx - 1] * 0.7);
          if (cx + 1 < w) s = Math.max(s, vCov[cx + 1] * 0.7);
          score += s;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestOff = off;
        bestStep = step;
      }
    }
  }

  const dividers = new Array(n + 1);
  dividers[0] = Math.max(0, Math.min(w - 2, Math.round(bestOff)));
  dividers[n] = Math.max(dividers[0] + 2, Math.min(w, Math.round(bestOff + n * bestStep)));

  for (let i = 1; i < n; i++) {
    const base = Math.round(bestOff + i * bestStep);
    let peakX = base;
    let peakVal = base >= 0 && base < w ? vCov[base] : 0;
    for (let dx = -2; dx <= 2; dx++) {
      const cx = base + dx;
      if (cx >= 0 && cx < w && vCov[cx] > peakVal && vCov[cx] >= 0.35) {
        peakVal = vCov[cx];
        peakX = cx;
      }
    }
    dividers[i] = Math.max(0, Math.min(w, peakX));
  }

  return dividers;
}

/**
 * Erase residual printed vertical divider segments near the left/right edges (or isolated 1-2px full-height bars)
 * inside a single cropped cell canvas.
 */
function eraseResidualVerticalLines(cellCanvas) {
  const w = cellCanvas.width;
  const h = cellCanvas.height;
  if (w < 4 || h < 4) return cellCanvas;

  const ctx = cellCanvas.getContext("2d", { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h);
  const gray = toGrayscale(imgData);
  const darkThresh = computeDarkThreshold(gray);

  const colCov = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let dark = 0;
    for (let y = 0; y < h; y++) {
      if (gray[y * w + x] < darkThresh) dark++;
    }
    colCov[x] = dark / h;
  }

  const edgeStrip = Math.max(3, Math.min(6, Math.floor(w * 0.18)));
  const eraseCol = new Uint8Array(w);
  for (let x = 0; x < w; x++) {
    const inEdge = x < edgeStrip || x >= w - edgeStrip;
    if (inEdge && colCov[x] >= 0.6) {
      eraseCol[x] = 1;
    } else if (colCov[x] >= 0.78) {
      // Isolated 1px-wide vertical grid line that survived inside an empty cell
      const leftCov = x > 0 ? colCov[x - 1] : 0;
      const rightCov = x + 1 < w ? colCov[x + 1] : 0;
      if (leftCov < 0.2 && rightCov < 0.2) {
        eraseCol[x] = 1;
      }
    }
  }

  const data = imgData.data;
  let changed = false;
  for (let x = 0; x < w; x++) {
    if (!eraseCol[x]) continue;
    changed = true;
    for (let y = 0; y < h; y++) {
      const p = (y * w + x) * 4;
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
    }
  }
  if (changed) {
    ctx.putImageData(imgData, 0, 0);
  }
  return cellCanvas;
}

/**
 * Center a preprocessed cell canvas inside a square white canvas (preserving aspect ratio)
 * so narrow digits like "1" or "6" are never horizontally stretched.
 */
function centerInSquareCanvas(srcCanvas) {
  const side = Math.max(srcCanvas.width, srcCanvas.height, 16);
  const sq = document.createElement("canvas");
  sq.width = side;
  sq.height = side;
  const ctx = sq.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, side, side);
  const ox = Math.floor((side - srcCanvas.width) / 2);
  const oy = Math.floor((side - srcCanvas.height) / 2);
  ctx.drawImage(srcCanvas, ox, oy);
  return sq;
}

/**
 * Convert a preprocessed square cell canvas into a 28x28 white-on-black Float32Array(784)
 * normalized to [0, 1] for MNIST ONNX digit classification.
 */
export function cellCanvasToMnist28(cellCanvas) {
  const c28 = document.createElement("canvas");
  c28.width = 28;
  c28.height = 28;
  const ctx = c28.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 28, 28);
  // Fit into centered 22x22 inner box (3px margin on each side)
  ctx.drawImage(cellCanvas, 3, 3, 22, 22);
  const gray = toGrayscale(ctx.getImageData(0, 0, 28, 28));
  const out = new Float32Array(784);
  for (let i = 0; i < 784; i++) {
    const inv = (255 - gray[i]) / 255;
    out[i] = inv < 0.12 ? 0 : Math.min(1, inv * 1.25);
  }
  return out;
}

/**
 * Stitch a subset of sliced comb cells into a clean white-padded horizontal strip for TrOCR.
 */
export function stitchCombCells(cells) {
  let lastNonBlank = -1;
  for (let i = cells.length - 1; i >= 0; i--) {
    if (!cells[i].isBlank) {
      lastNonBlank = i;
      break;
    }
  }

  const targetH = 56;
  const gapPx = 8;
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
      if (!cells[i].isBlank && cells[i].processedCanvas) {
        ctx.drawImage(cells[i].processedCanvas, cursorX, 6, w, targetH - 12);
      }
      cursorX += w + gapPx;
    }
  }

  return {
    canvas: stitched,
    dataUrl: stitched.toDataURL("image/png"),
    allBlank: lastNonBlank === -1,
  };
}

/**
 * Slice a comb-box row (such as the 10-cell Student ID or 15-cell Name box) into N cells,
 * detect & remove horizontal/vertical printed comb borders via projections, detect blank and
 * dash-placeholder cells, and build a clean border-free stitched canvas for TrOCR line recognition.
 */
export function sliceCombCells(rowCanvas, cellCount, insetPct = 12) {
  const n = Math.max(1, Math.floor(cellCount));
  const cleanedRow = cleanHorizontalBorders(rowCanvas, insetPct);
  const dividers = detectVerticalDividers(
    cleanedRow.gray,
    rowCanvas.width,
    rowCanvas.height,
    cleanedRow.yStart,
    cleanedRow.yEnd,
    n,
    cleanedRow.darkThresh
  );

  const cellH = Math.max(2, cleanedRow.yEnd - cleanedRow.yStart);
  const cells = [];

  for (let i = 0; i < n; i++) {
    const x0 = dividers[i];
    const x1 = Math.max(x0 + 2, dividers[i + 1]);
    const raw = cropCanvas(cleanedRow.canvas, {
      x: x0,
      y: cleanedRow.yStart,
      width: x1 - x0,
      height: cellH,
    });

    // Small horizontal margin (4-5%) to clear divider anti-aliasing without clipping strokes
    const marginX = Math.max(1, Math.min(3, Math.round(raw.canvas.width * 0.05)));
    const inner = cropCanvas(raw.canvas, {
      x: marginX,
      y: 0,
      width: Math.max(2, raw.canvas.width - marginX * 2),
      height: raw.canvas.height,
    });
    eraseResidualVerticalLines(inner.canvas);

    const proc = preprocessHandwritingCrop(inner.canvas, {
      insetPct: 0,
      padPx: 4,
      ignoreEdgePx: 1,
    });
    const isDash =
      !proc.isBlank &&
      isDashStroke(proc.bbox.width, proc.bbox.height, proc.sourceWidth, proc.sourceHeight);

    const squareCanvas = centerInSquareCanvas(proc.canvas);

    cells.push({
      index: i,
      rawDataUrl: raw.canvas.toDataURL("image/png"),
      processedCanvas: proc.canvas,
      squareCanvas,
      processedDataUrl: squareCanvas.toDataURL("image/png"),
      isBlank: proc.isBlank,
      isDash,
      inkRatio: proc.inkRatio,
      character: proc.isBlank ? "" : "?",
      confidence: null,
      warnings: [],
    });
  }

  // If all non-blank cells in the row are thin horizontal dashes (e.g. "- - - -"),
  // treat the entire row as a placeholder blank so TrOCR is not called on sparse dashes.
  const nonDashCount = cells.filter((c) => !c.isBlank && !c.isDash).length;
  const dashCount = cells.filter((c) => c.isDash).length;
  const isPlaceholderDash = nonDashCount === 0 && dashCount > 0;
  if (isPlaceholderDash) {
    for (const c of cells) {
      c.isBlank = true;
      c.character = "";
    }
  }

  // Stitch non-blank cells (up to last non-blank) into a clean grid-free horizontal strip
  // so TrOCR sees crisp spaced handwriting without vertical box lines.
  const stitchedRes = stitchCombCells(cells);

  return {
    cells,
    stitchedCanvas: stitchedRes.canvas,
    stitchedDataUrl: stitchedRes.dataUrl,
    nonBlankCount: cells.filter((c) => !c.isBlank).length,
    allBlank: stitchedRes.allBlank,
    isPlaceholderDash,
  };
}
