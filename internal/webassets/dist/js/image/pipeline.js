/**
 * Convert RGBA ImageData to a compact 8-bit luminance Uint8Array.
 */
export function toGrayscale(imageData) {
  const { data, width, height } = imageData;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    // Rec. 601 luminance
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return gray;
}

/**
 * Convert normalized Rect01 {x, y, width, height} into clipped pixel bounds.
 */
export function rect01ToPixels(rect, pageW, pageH) {
  const x = Math.max(0, Math.min(pageW - 1, Math.round(rect.x * pageW)));
  const y = Math.max(0, Math.min(pageH - 1, Math.round(rect.y * pageH)));
  const w = Math.max(1, Math.min(pageW - x, Math.round(rect.width * pageW)));
  const h = Math.max(1, Math.min(pageH - y, Math.round(rect.height * pageH)));
  return { x, y, width: w, height: h };
}

/**
 * Crop a pixel rectangle from a full-page canvas and return both canvas & ImageData.
 */
export function cropCanvas(sourceCanvas, pxRect) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, pxRect.width);
  c.height = Math.max(1, pxRect.height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(
    sourceCanvas,
    pxRect.x,
    pxRect.y,
    pxRect.width,
    pxRect.height,
    0,
    0,
    c.width,
    c.height
  );
  return { canvas: c, imageData: ctx.getImageData(0, 0, c.width, c.height) };
}

/**
 * Compute Otsu threshold for a grayscale array.
 */
export function computeOtsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let thresh = 180;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      thresh = t;
    }
  }
  return thresh;
}

/**
 * Clean a cropped handwriting region for OCR:
 * - Applies configurable border inset (percentage of height/width) to avoid printed outer box lines.
 * - Soft contrast normalization (preserves faint pencil strokes instead of harsh binary destruction).
 * - Conservative isolated-speckle suppression.
 * - Trims excess outer whitespace and adds a clean white margin so TrOCR sees natural framing.
 */
export function preprocessHandwritingCrop(rawCanvas, options = {}) {
  const insetPct = Math.max(0, Math.min(35, options.insetPct ?? 10)) / 100;
  const padPx = options.padPx ?? 10;

  const w0 = rawCanvas.width;
  const h0 = rawCanvas.height;
  const insetY = Math.floor(h0 * insetPct);
  const insetX = Math.floor(Math.min(w0 * 0.03, h0 * insetPct));
  const cw = Math.max(4, w0 - insetX * 2);
  const ch = Math.max(4, h0 - insetY * 2);

  const inner = cropCanvas(rawCanvas, { x: insetX, y: insetY, width: cw, height: ch });
  const gray = toGrayscale(inner.imageData);

  // Estimate background (90th percentile) and ink floor (5th percentile)
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const pct = (p) => {
    const target = Math.floor(gray.length * p);
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const bgVal = Math.max(180, pct(0.9));
  const fgVal = Math.min(120, pct(0.02));
  const span = Math.max(25, bgVal - fgVal);

  // Soft contrast stretch: whiten paper background, keep grayscale anti-aliased strokes
  const cleaned = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const norm = (gray[i] - fgVal) / span;
    if (norm >= 0.86) {
      cleaned[i] = 255;
    } else if (norm <= 0) {
      cleaned[i] = 0;
    } else {
      // Gentle gamma to darken faint pencil strokes
      cleaned[i] = Math.round(Math.pow(norm / 0.86, 1.35) * 255);
    }
  }

  // Conservative 1-pixel isolated speckle removal
  const denoised = new Uint8Array(cleaned);
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const idx = y * cw + x;
      if (cleaned[idx] < 200) {
        let darkNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (cleaned[(y + dy) * cw + (x + dx)] < 210) darkNeighbors++;
          }
        }
        if (darkNeighbors === 0) denoised[idx] = 255;
      }
    }
  }

  // Bounding box of actual ink (optionally ignoring 1px border-touching strips)
  const edge = Math.max(0, Math.min(Math.floor(Math.min(cw, ch) / 4), options.ignoreEdgePx ?? 0));
  let minX = cw, maxX = -1, minY = ch, maxY = -1;
  let inkPixels = 0;
  for (let y = edge; y < ch - edge; y++) {
    for (let x = edge; x < cw - edge; x++) {
      if (denoised[y * cw + x] < 210) {
        inkPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const innerArea = Math.max(1, (cw - edge * 2) * (ch - edge * 2));
  const inkRatio = inkPixels / innerArea;
  const isBlank = inkPixels < 12 || inkRatio < 0.0025;

  if (isBlank) {
    minX = 0; maxX = cw - 1; minY = 0; maxY = ch - 1;
  }

  const trimW = Math.max(1, maxX - minX + 1);
  const trimH = Math.max(1, maxY - minY + 1);

  const outCanvas = document.createElement("canvas");
  outCanvas.width = trimW + padPx * 2;
  outCanvas.height = trimH + padPx * 2;
  const ctx = outCanvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);

  const imgData = ctx.createImageData(trimW, trimH);
  for (let y = 0; y < trimH; y++) {
    for (let x = 0; x < trimW; x++) {
      const v = denoised[(minY + y) * cw + (minX + x)];
      const p = (y * trimW + x) * 4;
      imgData.data[p] = v;
      imgData.data[p + 1] = v;
      imgData.data[p + 2] = v;
      imgData.data[p + 3] = 255;
    }
  }
  ctx.putImageData(imgData, padPx, padPx);

  return {
    canvas: outCanvas,
    dataUrl: outCanvas.toDataURL("image/png"),
    inkRatio,
    inkPixels,
    isBlank,
    bbox: { width: isBlank ? 0 : trimW, height: isBlank ? 0 : trimH },
    sourceWidth: cw,
    sourceHeight: ch,
  };
}

/**
 * Detect whether a cell's ink bounding box is a thin horizontal dash/line placeholder
 * (e.g. "- - - -" written in an empty Middle Name row or a stray horizontal border fragment).
 */
export function isDashStroke(bboxW, bboxH, cellW, cellH) {
  if (!bboxW || !bboxH || !cellH) return false;
  if (bboxH <= 2 && bboxW >= cellW * 0.5) return true;
  return bboxH < cellH * 0.25 && (bboxW / bboxH) > 2.2;
}

export function canvasToDataUrl(canvas) {
  return canvas.toDataURL("image/png");
}
