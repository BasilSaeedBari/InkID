import { naturalCompare } from "../pipeline/normalize.js";

export function detectFsCapabilities() {
  const hasDirectoryPicker = typeof window.showDirectoryPicker === "function";
  const isSecureContext = window.isSecureContext;
  return {
    hasDirectoryPicker,
    isSecureContext,
    mode: hasDirectoryPicker ? "native_fs" : "zip_fallback",
  };
}

/**
 * Pick an input directory via File System Access API (Chromium).
 * Returns { dirHandle, dirName, pdfEntries, ignoredCount }.
 */
export async function pickInputDirectoryNative() {
  const dirHandle = await window.showDirectoryPicker({ mode: "read" });
  const pdfEntries = [];
  let ignoredCount = 0;

  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind !== "file") continue;
    if (!name.toLowerCase().endsWith(".pdf")) {
      ignoredCount++;
      continue;
    }
    const file = await handle.getFile();
    pdfEntries.push({
      name,
      size: file.size,
      handle,
      file: null, // Re-read on demand so we don't hold 200 files in RAM
    });
  }

  pdfEntries.sort((a, b) => naturalCompare(a.name, b.name));
  return { dirHandle, dirName: dirHandle.name, pdfEntries, ignoredCount };
}

/**
 * Fallback file list normalization from <input type="file" webkitdirectory multiple>.
 */
export function parseFallbackFileList(fileList) {
  const pdfEntries = [];
  let ignoredCount = 0;
  let folderName = "Selected Files";

  for (const file of Array.from(fileList)) {
    if (file.webkitRelativePath && folderName === "Selected Files") {
      folderName = file.webkitRelativePath.split("/")[0] || folderName;
    }
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      ignoredCount++;
      continue;
    }
    pdfEntries.push({
      name: file.name,
      size: file.size,
      handle: null,
      file,
    });
  }

  pdfEntries.sort((a, b) => naturalCompare(a.name, b.name));
  return { dirHandle: null, dirName: folderName, pdfEntries, ignoredCount };
}

/**
 * Pick an output directory via File System Access API and verify it is not the input directory.
 */
export async function pickOutputDirectoryNative(inputDirHandle) {
  const outHandle = await window.showDirectoryPicker({ mode: "readwrite" });
  if (inputDirHandle && typeof outHandle.isSameEntry === "function") {
    const same = await outHandle.isSameEntry(inputDirHandle);
    if (same) {
      throw new Error("Output folder cannot be the same as the input folder. Please choose a separate folder so original PDFs remain untouched.");
    }
  }
  return outHandle;
}

/**
 * Read original PDF bytes on demand without mutating the source file.
 */
export async function readSourcePdfBytes(docResult) {
  if (docResult.fileHandle) {
    const file = await docResult.fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }
  if (docResult.fileObj) {
    return new Uint8Array(await docResult.fileObj.arrayBuffer());
  }
  throw new Error(`No readable file handle for ${docResult.sourceName}`);
}
