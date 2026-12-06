/** Unsigned attachments stay in this browser. Only an explicit first send uploads them after sign-in. */
const DB_NAME = "kikoa-entry-attachments";
const STORE = "drafts";
const ttl = 7 * 86400_000;
type RecordValue = { files: File[]; expiresAt: number };

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Another tab is holding this browser’s attachment storage."));
  });
}

async function run<T>(mode: IDBTransactionMode, execute: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      const req = execute(store);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? req.error ?? new Error("Could not save attachments in this browser."));
      if (mode === "readwrite") {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          if (row.value.expiresAt < Date.now()) row.delete();
          row.continue();
        };
      }
    });
  } finally { db.close(); }
}

export async function readEntryFiles(id: string): Promise<File[] | null> {
  const value: RecordValue | undefined = await run("readonly", store => store.get(id));
  return value?.expiresAt && value.expiresAt >= Date.now() && Array.isArray(value.files) ? value.files : null;
}

export async function saveEntryFiles(id: string, files: File[]) {
  if (files.length) await run("readwrite", store => store.put({ files, expiresAt: Date.now() + ttl } satisfies RecordValue, id));
  else await run("readwrite", store => store.delete(id));
}
