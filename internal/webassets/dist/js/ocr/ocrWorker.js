import { PINNED_URLS } from "../config.js";

let pipelineFn = null;
let loadedModelId = null;

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;

  try {
    if (type === "load") {
      const { modelId, useLocalModels } = payload;
      if (pipelineFn && loadedModelId === modelId) {
        self.postMessage({ id, type: "loaded", payload: { modelId, cached: true } });
        return;
      }

      const transformers = await import(PINNED_URLS.transformersModule);
      const { env, pipeline } = transformers;

      // CPU/WASM first, browser Cache API enabled
      env.useBrowserCache = true;
      env.allowLocalModels = Boolean(useLocalModels);
      env.allowRemoteModels = !useLocalModels;
      if (useLocalModels) {
        env.localModelPath = "/models/";
      }

      // Single-threaded WASM baseline avoids CPU oversubscription on ordinary laptops
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = 1;
      }

      pipelineFn = await pipeline("image-to-text", modelId, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (prog) => {
          self.postMessage({
            type: "progress",
            payload: {
              status: prog.status || "downloading",
              file: prog.file || modelId,
              progress: typeof prog.progress === "number" ? prog.progress : 0,
            },
          });
        },
      });

      loadedModelId = modelId;
      self.postMessage({ id, type: "loaded", payload: { modelId, cached: false } });
      return;
    }

    if (type === "recognize") {
      if (!pipelineFn) {
        throw new Error("OCR model is not loaded yet.");
      }
      const t0 = performance.now();
      const { dataUrl } = payload;
      const output = await pipelineFn(dataUrl, {
        max_new_tokens: 32,
      });
      const elapsedMs = performance.now() - t0;
      const text = Array.isArray(output) && output[0]?.generated_text
        ? String(output[0].generated_text).trim()
        : "";

      self.postMessage({
        id,
        type: "result",
        payload: {
          text,
          elapsedMs,
          modelId: loadedModelId,
          warnings: [],
        },
      });
      return;
    }

    if (type === "dispose") {
      pipelineFn = null;
      loadedModelId = null;
      self.postMessage({ id, type: "disposed" });
    }
  } catch (err) {
    self.postMessage({
      id,
      type: "error",
      payload: { message: err?.message || String(err) },
    });
  }
};
