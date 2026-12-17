import { PINNED_URLS } from "../config.js";

let pipelineFn = null;
let loadedModelId = null;
let digitSession = null;
let ortRef = null;

async function ensureDigitSession() {
  if (digitSession && ortRef) return digitSession;
  const ort = await import(PINNED_URLS.ortModule);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
  ortRef = ort;
  const resp = await fetch(PINNED_URLS.mnistModel);
  if (!resp.ok) {
    throw new Error(`Failed to fetch digit ONNX model (${resp.status})`);
  }
  const buf = await resp.arrayBuffer();
  digitSession = await ort.InferenceSession.create(buf, {
    executionProviders: ["wasm"],
  });
  return digitSession;
}

function softmaxArgmax(logits) {
  let maxVal = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] > maxVal) maxVal = logits[i];
  }
  let sum = 0;
  const exps = new Float32Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i] - maxVal);
    exps[i] = e;
    sum += e;
  }
  let bestIdx = 0;
  let bestProb = 0;
  for (let i = 0; i < exps.length; i++) {
    const p = exps[i] / Math.max(1e-9, sum);
    if (p > bestProb) {
      bestProb = p;
      bestIdx = i;
    }
  }
  return { digit: String(bestIdx), confidence: bestProb };
}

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
              loaded: typeof prog.loaded === "number" ? prog.loaded : 0,
              total: typeof prog.total === "number" ? prog.total : 0,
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
      const text =
        Array.isArray(output) && output[0]?.generated_text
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

    if (type === "recognize_digits") {
      const t0 = performance.now();
      const session = await ensureDigitSession();
      const inputName = session.inputNames[0] || "Input3";
      const outputName = session.outputNames[0] || "Plus214_Output_0";
      const { patches } = payload; // Array of Float32Array(784) or number[784]

      const predictions = [];
      let digits = "";
      for (const patch of patches || []) {
        const data = patch instanceof Float32Array ? patch : Float32Array.from(patch);
        const tensor = new ortRef.Tensor("float32", data, [1, 1, 28, 28]);
        const out = await session.run({ [inputName]: tensor });
        const logits = out[outputName].data;
        const pred = softmaxArgmax(logits);
        predictions.push(pred);
        digits += pred.digit;
      }

      const elapsedMs = performance.now() - t0;
      self.postMessage({
        id,
        type: "digits_result",
        payload: {
          digits,
          predictions,
          elapsedMs,
          modelId: "mnist-12-onnx",
        },
      });
      return;
    }

    if (type === "dispose") {
      pipelineFn = null;
      loadedModelId = null;
      digitSession = null;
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
