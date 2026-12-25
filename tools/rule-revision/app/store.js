// 작업 목록: 브라우저 IndexedDB에 저장(이 PC 안에만 남음)
const DB = 'rule-revision';
const STORE = 'jobs';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(out && 'result' in out ? out.result : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const saveJob = (job) => tx('readwrite', (s) => s.put(job));
export const getJob = (id) => tx('readonly', (s) => s.get(id));
export const deleteJob = (id) => tx('readwrite', (s) => s.delete(id));
export async function listJobs() {
  const all = (await tx('readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}
