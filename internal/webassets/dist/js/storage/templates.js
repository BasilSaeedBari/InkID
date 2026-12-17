import { HEUSER_DEFAULT_TEMPLATE, GENERIC_SINGLE_NAME_TEMPLATE } from "../models/types.js";

const DB_NAME = "papersort_db_v1";
const STORE_NAME = "templates";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listTemplates() {
  const defaults = [
    structuredClone(HEUSER_DEFAULT_TEMPLATE),
    structuredClone(GENERIC_SINGLE_NAME_TEMPLATE),
  ];
  try {
    const db = await openDb();
    const saved = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const byId = new Map(defaults.map((t) => [t.id, t]));
    for (const t of saved) {
      byId.set(t.id, t);
    }
    return Array.from(byId.values());
  } catch {
    return defaults;
  }
}

export async function saveTemplate(template) {
  const copy = structuredClone(template);
  copy.updatedAt = new Date().toISOString();
  if (!copy.createdAt) copy.createdAt = copy.updatedAt;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(copy);
    tx.oncomplete = () => resolve(copy);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteTemplate(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
