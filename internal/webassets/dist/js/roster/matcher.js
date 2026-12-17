import { normaliseStudentId } from "../pipeline/normalize.js";

/**
 * Simple, RFC-4180-tolerant CSV parser for class rosters.
 * Expects columns: student_id (or id), name (or full_name / student_name).
 */
export function parseRosterCsv(csvText) {
  const lines = csvText.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const splitRow = (line) => {
    const out = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, ""));
  let idIdx = headers.findIndex((h) => ["student_id", "studentid", "id", "roll", "roll_no", "erp"].includes(h));
  let nameIdx = headers.findIndex((h) => ["name", "full_name", "fullname", "student_name", "candidate_name"].includes(h));

  let startRow = 1;
  if (idIdx === -1 || nameIdx === -1) {
    // Fallback: assume col 0 = student_id, col 1 = name without header
    idIdx = 0;
    nameIdx = 1;
    startRow = 0;
  }

  const entries = [];
  for (let i = startRow; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    const studentId = normaliseStudentId(cols[idIdx] || "", false);
    const name = (cols[nameIdx] || "").replace(/\s+/g, " ").trim();
    if (!studentId && !name) continue;
    entries.push({ studentId, name, normName: name.toLowerCase() });
  }
  return entries;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function nameSimilarity(a, b) {
  const na = (a || "").toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
  const nb = (b || "").toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const dist = levenshtein(na, nb);
  return Math.max(0, 1 - dist / Math.max(na.length, nb.length));
}

/**
 * Conservative roster matching:
 * 1. Exact ID match -> checks name consistency; flags conflict if name strongly matches a different student.
 * 2. Never fuzzy-corrects a student ID by numeric proximity.
 * 3. Name-only match requires high similarity (>= 0.72) AND clear uniqueness margin (>= 0.12 over #2).
 */
export function matchAgainstRoster(ocrName, ocrId, roster) {
  if (!roster || roster.length === 0) return null;

  const exactIdRow = ocrId ? roster.find((r) => r.studentId === ocrId) : null;

  // Score all roster rows by name similarity
  const ranked = roster
    .map((row) => ({ row, score: nameSimilarity(ocrName, row.name) }))
    .sort((a, b) => b.score - a.score);

  const bestName = ranked[0] || null;
  const secondName = ranked[1] || null;
  const margin = bestName ? bestName.score - (secondName ? secondName.score : 0) : 0;

  if (exactIdRow) {
    const idRowNameScore = nameSimilarity(ocrName, exactIdRow.name);
    // Conflict check: OCR name clearly matches a DIFFERENT student much better
    if (
      bestName &&
      bestName.row.studentId !== exactIdRow.studentId &&
      bestName.score >= 0.78 &&
      idRowNameScore < 0.45
    ) {
      return {
        studentId: exactIdRow.studentId,
        name: exactIdRow.name,
        score: idRowNameScore,
        isUnique: false,
        conflict: true,
        reason: `Conflict: ID ${ocrId} belongs to "${exactIdRow.name}", but handwritten name resembles "${bestName.row.name}" (${Math.round(bestName.score * 100)}%).`,
      };
    }

    return {
      studentId: exactIdRow.studentId,
      name: exactIdRow.name,
      score: idRowNameScore,
      isUnique: true,
      conflict: false,
      reason: `Exact ID match (${exactIdRow.studentId}); name similarity ${Math.round(idRowNameScore * 100)}%.`,
    };
  }

  // No exact ID match -> check conservative unique name suggestion (or near-ID + unique name)
  if (bestName) {
    const isUnique = margin >= 0.12;
    const idDist = ocrId && bestName.row.studentId ? levenshtein(ocrId, bestName.row.studentId) : Infinity;
    const nearIdMatch = isUnique && idDist <= 2 && bestName.score >= 0.6;
    if (bestName.score >= 0.72 || nearIdMatch) {
      return {
        studentId: bestName.row.studentId,
        name: bestName.row.name,
        score: bestName.score,
        isUnique,
        nearIdMatch,
        idDistance: nearIdMatch ? idDist : undefined,
        conflict: false,
        reason: nearIdMatch
          ? `Unique name match (${Math.round(bestName.score * 100)}%) & ID within ${idDist} edit(s) of "${ocrId}". One-click roster suggestion available.`
          : isUnique
            ? `Unique name match (${Math.round(bestName.score * 100)}%, margin +${Math.round(margin * 100)}%). Review recommended.`
            : `Ambiguous name match (${Math.round(bestName.score * 100)}% vs ${Math.round((secondName?.score || 0) * 100)}%). Manual selection required.`,
      };
    }
  }

  return null;
}
