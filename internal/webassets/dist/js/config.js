export const APP_VERSION = "1.0.0";

// Pinned third-party browser libraries (no floating 'latest' tags).
// To run 100% air-gapped, download these files into dist/vendor/ and update these URLs.
export const PINNED_URLS = {
  pdfjsModule: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs",
  pdfjsWorker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs",
  transformersModule: "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.1.2/dist/transformers.min.js",
  ortModule: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.mjs",
  mnistModel: "/models/mnist-12.onnx",
  fflateModule: "https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js",
};

export const DEFAULT_SETTINGS = {
  renderScale: 2.0,
  alignmentThreshold: 0.45,
  modelId: "Xenova/trocr-small-handwritten",
  useLocalModels: false,
  collisionPolicy: "suffix", // "suffix" | "skip"
  theme: "light",
};

const SETTINGS_KEY = "inkid_settings_v1";

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}
