import type { Dataset } from './orders';

const table = 'datasets';

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('shop-advisor-orders', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(table, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadDatasets(): Promise<Dataset[]> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(table).objectStore(table).getAll();
      request.onsuccess = () => resolve((request.result as Dataset[]).filter((dataset) => dataset.source.kind === 'import').reverse());
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function saveDataset(dataset: Dataset): Promise<Dataset> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(table, 'readwrite');
      const store = transaction.objectStore(table);
      const lookup = store.get(dataset.id);
      let saved = dataset;
      lookup.onsuccess = () => {
        if (lookup.result) saved = lookup.result;
        else store.add(dataset);
      };
      transaction.oncomplete = () => resolve(saved);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function deleteStoreDatasets(storeIds: ReadonlySet<string>, datasetIds: ReadonlySet<string>) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(table, 'readwrite');
      const cursor = transaction.objectStore(table).openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        const dataset = row.value as Dataset;
        if (datasetIds.has(dataset.id) || storeIds.has(dataset.store?.id)) row.delete();
        row.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}
