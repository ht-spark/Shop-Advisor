import { legacyTaskKeys, selectedTaskKey, taskStorageKey, taskWasDeleted } from './analysisTasks';
import { boardLibraryKey, type BoardLibrary } from './boardLibrary';
import { removeBoardDrafts } from './boardDraft';
import type { AssistantTarget } from './assistantProtocol';
import type { StoreDeletion } from './semantics';

export const storeDirectoryChangeKey = 'shop-advisor.store-directory-change';
export const assistantStorageKey = 'shop-advisor.global-assistant';

export function purgeStoreStorage(deletion: StoreDeletion) {
  const { storeId, taskIds, datasetIds, sessionIds } = deletion;
  const datasets = new Set(datasetIds);
  const removedTasks = new Set(taskIds);
  for (const key of [taskStorageKey, ...legacyTaskKeys]) {
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    const tasks = JSON.parse(raw);
    if (!Array.isArray(tasks)) continue;
    const kept = tasks.filter((task) => {
      if (!task || !taskWasDeleted(task, deletion)) return true;
      if (task.id) removedTasks.add(task.id);
      return false;
    });
    if (kept.length !== tasks.length) localStorage.setItem(key, JSON.stringify(kept));
  }
  const selection = sessionStorage.getItem(selectedTaskKey);
  if (selection?.startsWith('{')) {
    const selections = JSON.parse(selection) as Record<string, string | null>;
    const kept = Object.entries(selections).filter(([key, id]) => key !== storeId && (!id || !removedTasks.has(id)));
    if (kept.length !== Object.keys(selections).length) sessionStorage.setItem(selectedTaskKey, JSON.stringify(Object.fromEntries(kept)));
  } else if (selection && removedTasks.has(selection)) sessionStorage.removeItem(selectedTaskKey);

  const library = JSON.parse(localStorage.getItem(boardLibraryKey) ?? '{}') as BoardLibrary | null;
  if (library?.boards) {
    const boards = library.boards.filter((board) => board.storeId !== storeId && (board.storeId || !board.datasetId || !datasets.has(board.datasetId)));
    const presets = library.presetsByStore ?? {};
    const presetsByStore = Object.fromEntries(Object.entries(presets).filter(([id]) => id !== storeId));
    const presetDatasetId = library.presetDatasetId && datasets.has(library.presetDatasetId) ? undefined : library.presetDatasetId;
    if (boards.length !== library.boards.length || Object.hasOwn(presets, storeId) || presetDatasetId !== library.presetDatasetId) {
      localStorage.setItem(boardLibraryKey, JSON.stringify({ boards, presetsByStore, presetDatasetId }));
    }
  }
  localStorage.removeItem('shop-advisor.boards.v1.import.' + storeId);
  localStorage.removeItem('shop-advisor.boards.v1.demo.' + storeId);
  removeBoardDrafts(storeId);

  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index);
    if (!key || (key !== assistantStorageKey && !key.startsWith(assistantStorageKey + '.'))) continue;
    if (key === assistantStorageKey + '.' + storeId) { localStorage.removeItem(key); continue; }
    const record = JSON.parse(localStorage.getItem(key) ?? 'null') as { active: string; items: { id: string; target?: AssistantTarget }[] } | null;
    if (!Array.isArray(record?.items)) continue;
    const kept = record.items.filter(({ id, target }) => !sessionIds.includes(id) && !(target && 'storeId' in target && target.storeId === storeId));
    if (kept.length === record.items.length) continue;
    if (!kept.length) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ active: kept.some(({ id }) => id === record.active) ? record.active : kept[0].id, items: kept }));
  }
}
