const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Natural sort so paper2.pdf precedes paper10.pdf */
export function naturalCompare(a, b) {
  return collator.compare(a, b);
}

/**
 * Normalise a single handwritten name field.
 * Strips placeholder dashes (e.g., "- - - - -" written in an empty Middle Name row).
 */
export function normaliseNamePart(raw) {
  if (!raw) return "";
  let s = String(raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[|_+~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // If the entire field is just dashes, dots, slashes, or N/A placeholders -> treat as blank
  if (/^[-–—.\/\s]+$/.test(s) || /^(n\/?a|nil|none)$/i.test(s)) {
    return "";
  }
  // Remove leading/trailing stray punctuation
  s = s.replace(/^[-–—.,:;]+|[-–—.,:;]+$/g, "").trim();
  // TrOCR sometimes inserts dots between spaced comb-box letters (e.g. "m. U.H.A.M.M.M.A.D.D.")
  if ((s.match(/\./g) || []).length >= 2) {
    s = s.replace(/\.\s+/g, " ").replace(/\./g, "").replace(/\s+/g, " ").trim();
  }
  // Title-case each word (and hyphenated sub-parts): first letter uppercase, rest lowercase
  s = s
    .split(" ")
    .filter(Boolean)
    .map((word) =>
      word
        .split("-")
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ""))
        .join("-")
    )
    .join(" ");
  return s;
}

const HALLUCINATION_RE =
  /learn to edit|community portal|recent changes|upload file|wikipedia|privacy policy|terms of use/i;

/**
 * Post-OCR sanity guard for TrOCR boilerplate hallucinations on sparse/noisy crops.
 */
export function isLikelyHallucination(rawOcr, nonBlankCellCount = 0) {
  if (!rawOcr) return false;
  const raw = String(rawOcr).trim();
  if (!raw) return false;
  if (HALLUCINATION_RE.test(raw)) return true;

  const norm = normaliseNamePart(raw);
  if (!norm) return false;

  const alnumLen = norm.replace(/[^A-Za-z0-9]/g, "").length;
  if (nonBlankCellCount > 0) {
    if (alnumLen > Math.max(14, nonBlankCellCount * 2 + 4)) return true;
    const words = norm.split(/\s+/).filter(Boolean);
    if (words.length > 4 && alnumLen > nonBlankCellCount + 6) return true;
  } else if (alnumLen > 48) {
    return true;
  }

  return false;
}

/** Join ordered name fields (First, Middle, Last) cleanly without double spaces */
export function combineNameParts(parts) {
  return parts
    .map(normaliseNamePart)
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalise student ID as a STRING — NEVER parse into an integer so leading zeros survive.
 * Common OCR confusions (O->0, I/l->1, S->5) are only gently cleaned when digits-only is expected.
 */
export function normaliseStudentId(raw, digitsOnly = true) {
  if (!raw) return "";
  let s = String(raw).replace(/[\r\n\t\s]+/g, "");
  if (digitsOnly) {
    s = s
      .replace(/[oO°Ο]/g, "0")
      .replace(/[lI|]/g, "1")
      .replace(/[^0-9]/g, "");
  } else {
    s = s.replace(/[^0-9A-Za-z-]/g, "");
  }
  return s;
}

/**
 * Build a safe, deterministic cross-platform filename: {Name}_{StudentID}.pdf
 */
export function buildOutputFilename(approvedName, approvedStudentId, fallbackSourceName = "document.pdf") {
  const cleanName = (approvedName || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");

  const cleanId = (approvedStudentId || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F\s]/g, "");

  let stem = "";
  if (cleanName && cleanId) {
    stem = `${cleanName}_${cleanId}`;
  } else if (cleanName) {
    stem = cleanName;
  } else if (cleanId) {
    stem = `Unknown_${cleanId}`;
  } else {
    stem = fallbackSourceName.replace(/\.pdf$/i, "") || "unnamed_paper";
  }

  if (WINDOWS_RESERVED.test(stem)) {
    stem = `paper_${stem}`;
  }
  // Keep filename length safe for Windows MAX_PATH
  if (stem.length > 140) {
    stem = stem.slice(0, 140).replace(/[._]+$/, "");
  }
  return `${stem}.pdf`;
}

/**
 * Resolve filename collisions without ever overwriting an existing file.
 */
export function resolveCollision(desiredName, existingNamesSet) {
  if (!existingNamesSet.has(desiredName.toLowerCase())) {
    return desiredName;
  }
  const stem = desiredName.replace(/\.pdf$/i, "");
  let n = 2;
  while (existingNamesSet.has(`${stem}_${n}.pdf`.toLowerCase())) {
    n++;
  }
  return `${stem}_${n}.pdf`;
}
