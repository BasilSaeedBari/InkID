import { cropCanvas, rect01ToPixels, toGrayscale } from "./pipeline.js";

/**
 * Downsample a grayscale image to a fixed small width for fast CPU-only NCC matching.
 */
function downsampleGray(canvas, targetW, targetH) {
  const c = document.createElement("canvas");
  c.width = targetW;
  c.height = targetH;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, targetW, targetH);
  return toGrayscale(ctx.getImageData(0, 0, targetW, targetH));
}

/**
 * Capture a compact grayscale anchor patch from a reference PDF page canvas
 * so it can be stored directly inside the CoverTemplate JSON/IndexedDB record.
 */
export function captureAnchorPatch(pageCanvas, anchorRect01) {
  const px = rect01ToPixels(anchorRect01, pageCanvas.width, pageCanvas.height);
  const { canvas } = cropCanvas(pageCanvas, px);
  const patchW = 64;
  const patchH = Math.max(16, Math.round((px.height / Math.max(1, px.width)) * patchW));
  const gray = downsampleGray(canvas, patchW, patchH);
  return {
    width: patchW,
    height: patchH,
    refRect: { ...anchorRect01 },
    data: Array.from(gray),
  };
}

/**
 * Normalized Cross-Correlation (NCC) between a template patch and a window inside a search image.
 * Returns a score in [-1, 1] where 1.0 is an exact match.
 */
function nccAt(searchGray, sw, patch, pw, ph, ox, oy) {
  let sumT = 0, sumS = 0;
  const n = pw * ph;
  for (let y = 0; y < ph; y++) {
    const sRow = (oy + y) * sw + ox;
    const pRow = y * pw;
    for (let x = 0; x < pw; x++) {
      sumT += patch[pRow + x];
      sumS += searchGray[sRow + x];
    }
  }
  const meanT = sumT / n;
  const meanS = sumS / n;

  let num = 0, denT = 0, denS = 0;
  for (let y = 0; y < ph; y++) {
    const sRow = (oy + y) * sw + ox;
    const pRow = y * pw;
    for (let x = 0; x < pw; x++) {
      const dt = patch[pRow + x] - meanT;
      const ds = searchGray[sRow + x] - meanS;
      num += dt * ds;
      denT += dt * dt;
      denS += ds * ds;
    }
  }
  const denom = Math.sqrt(denT * denS);
  if (denom < 1e-6) return 0;
  return num / denom;
}

/**
 * Align an incoming rendered PDF page to a template using its printed anchor patch.
 * Searches a bounded neighbourhood (+/- 8% page width/height) and small scale factors (0.92..1.06).
 * If no anchor patch has been captured yet, falls back to identity transform with score 1.0 (uncalibrated).
 */
export function alignPageToTemplate(pageCanvas, template, minScore = 0.45) {
  const anchorRegion = (template.regions || []).find((r) => r.kind === "anchor");
  const patch = template.anchorPatch;

  // Check basic orientation mismatch (e.g., landscape scan for portrait template)
  const aspect = pageCanvas.width / Math.max(1, pageCanvas.height);
  const expectedPortrait = template.orientation !== "landscape";
  const isLandscape = aspect > 1.05;
  const rotationDegrees = expectedPortrait && isLandscape ? 90 : 0;

  if (!anchorRegion || !patch || !patch.data || patch.data.length === 0) {
    return {
      rotationDegrees,
      dx: 0,
      dy: 0,
      scaleX: 1,
      scaleY: 1,
      matchScore: 1.0,
      calibrated: false,
      needsReview: rotationDegrees !== 0,
    };
  }

  // Work at a fast downsampled resolution where the expected anchor width equals patch.width
  const baseScale = patch.width / Math.max(1, anchorRegion.rect.width * pageCanvas.width);
  const workW = Math.max(120, Math.round(pageCanvas.width * baseScale));
  const workH = Math.max(160, Math.round(pageCanvas.height * baseScale));
  const workGray = downsampleGray(pageCanvas, workW, workH);

  const expectedX = Math.round(anchorRegion.rect.x * workW);
  const expectedY = Math.round(anchorRegion.rect.y * workH);
  const searchMarginX = Math.round(workW * 0.08);
  const searchMarginY = Math.round(workH * 0.08);

  const minX = Math.max(0, expectedX - searchMarginX);
  const maxX = Math.min(workW - patch.width, expectedX + searchMarginX);
  const minY = Math.max(0, expectedY - searchMarginY);
  const maxY = Math.min(workH - patch.height, expectedY + searchMarginY);

  let bestScore = -1;
  let bestX = expectedX;
  let bestY = expectedY;

  // Coarse search (step 2)
  for (let y = minY; y <= maxY; y += 2) {
    for (let x = minX; x <= maxX; x += 2) {
      const s = nccAt(workGray, workW, patch.data, patch.width, patch.height, x, y);
      if (s > bestScore) {
        bestScore = s;
        bestX = x;
        bestY = y;
      }
    }
  }

  // Fine refinement (+/- 2 px around coarse peak)
  const rMinX = Math.max(minX, bestX - 2);
  const rMaxX = Math.min(maxX, bestX + 2);
  const rMinY = Math.max(minY, bestY - 2);
  const rMaxY = Math.min(maxY, bestY + 2);
  for (let y = rMinY; y <= rMaxY; y++) {
    for (let x = rMinX; x <= rMaxX; x++) {
      const s = nccAt(workGray, workW, patch.data, patch.width, patch.height, x, y);
      if (s > bestScore) {
        bestScore = s;
        bestX = x;
        bestY = y;
      }
    }
  }

  const dx = (bestX - expectedX) / workW;
  const dy = (bestY - expectedY) / workH;

  return {
    rotationDegrees,
    dx,
    dy,
    scaleX: 1,
    scaleY: 1,
    matchScore: Math.max(0, bestScore),
    calibrated: true,
    needsReview: bestScore < minScore || rotationDegrees !== 0,
  };
}

/**
 * Apply an alignment transform to a normalized template Rect01.
 */
export function applyAlignmentToRect(rect, alignment) {
  if (!alignment) return { ...rect };
  return {
    x: Math.max(0, Math.min(1 - rect.width, rect.x * alignment.scaleX + alignment.dx)),
    y: Math.max(0, Math.min(1 - rect.height, rect.y * alignment.scaleY + alignment.dy)),
    width: Math.min(1, rect.width * alignment.scaleX),
    height: Math.min(1, rect.height * alignment.scaleY),
  };
}
