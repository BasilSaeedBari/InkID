/**
 * Model-agnostic HandwritingRecognizer interface backed by a single long-lived Web Worker.
 * Swap models or add a per-cell digit ONNX classifier here without changing the UI or PDF pipeline.
 */
export class TrOcrWorkerRecognizer {
  constructor(modelId = "Xenova/trocr-small-handwritten", useLocalModels = false) {
    this.modelId = modelId;
    this.useLocalModels = useLocalModels;
    this.worker = null;
    this.reqSeq = 1;
    this.pending = new Map();
    this.onProgress = null;
    this.isLoaded = false;
  }

  _ensureWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL("./ocrWorker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = (e) => {
      const { id, type, payload } = e.data;
      if (type === "progress") {
        this.onProgress?.(payload);
        return;
      }
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (type === "error") {
        entry.reject(new Error(payload?.message || "OCR worker error"));
      } else {
        entry.resolve(payload);
      }
    };
    this.worker.onerror = (err) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err.message || "OCR worker crashed"));
      }
      this.pending.clear();
    };
  }

  _call(type, payload) {
    this._ensureWorker();
    const id = this.reqSeq++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, payload });
    });
  }

  async load(onProgress) {
    this.onProgress = onProgress || null;
    await this._call("load", {
      modelId: this.modelId,
      useLocalModels: this.useLocalModels,
    });
    this.isLoaded = true;
  }

  async recognizeLine(dataUrl) {
    if (!this.isLoaded) {
      await this.load(this.onProgress);
    }
    return this._call("recognize", { dataUrl });
  }

  async recognizeDigits(patches) {
    return this._call("recognize_digits", { patches });
  }

  async dispose() {
    if (this.worker) {
      try {
        await this._call("dispose", {});
      } catch {
        // ignore
      }
      this.worker.terminate();
      this.worker = null;
      this.isLoaded = false;
    }
  }
}

/**
 * Fallback recognizer when the user unchecks OCR (deterministic cropping + manual entry mode).
 */
export class ManualNoOpRecognizer {
  constructor() {
    this.isLoaded = true;
    this.modelId = "manual-no-ocr";
  }
  async load() {}
  async recognizeLine() {
    return {
      text: "",
      elapsedMs: 0,
      modelId: this.modelId,
      warnings: ["OCR disabled (manual entry mode)"],
    };
  }
  async dispose() {}
}
