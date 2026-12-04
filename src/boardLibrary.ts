import { parseDashboardPlan, type DashboardPlan } from './dashboardPlan';
import type { Dataset } from './orders';

export const defaultBoard = 'preset';
export const boardLibraryKey = 'shop-advisor.boards.v2';
const legacyPrefix = 'shop-advisor.boards.v1.';

export type SavedBoard = { id: string; name: string; storeId?: string; plan?: DashboardPlan; datasetId?: string };
export type BoardLibrary = { boards: SavedBoard[]; presetDatasetId?: string; presetsByStore?: Record<string, string> };

export function readBoardLibrary(storage: Storage, imports: Dataset[], preferredDatasetId: string, demoStoreId: string): BoardLibrary & { legacyActive?: string } {
  const saved = storage.getItem(boardLibraryKey);
  if (saved !== null) {
    const library = JSON.parse(saved) as BoardLibrary | null;
    return { boards: Array.isArray(library?.boards) ? library.boards : [], presetDatasetId: library?.presetDatasetId, presetsByStore: library?.presetsByStore };
  }
  const boards = new Map<string, SavedBoard>();
  const preferred = imports.find(({ id }) => id === preferredDatasetId);
  const preferredScope = preferred ? `import.${preferred.store.id}` : `demo.${demoStoreId}`;
  let legacyActive: string | undefined;
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(legacyPrefix)) continue;
    try {
      const legacy = JSON.parse(storage.getItem(key) ?? '{}');
      const scope = key.slice(legacyPrefix.length);
      const storeId = scope.slice('import.'.length);
      const candidates = scope.startsWith('import.') ? imports.filter((item) => item.store.id === storeId) : [];
      const source = candidates.find((item) => item.id === preferredDatasetId) ?? candidates[0];
      for (const item of Array.isArray(legacy?.boards) ? legacy.boards : []) {
        if (typeof item?.id !== 'string' || !item.id || item.id === defaultBoard) continue;
        try {
          const plan = parseDashboardPlan(item.plan);
          boards.set(item.id, { id: item.id, name: plan.title, plan, storeId: scope.startsWith('import.') ? storeId : demoStoreId, datasetId: source?.id });
          if (scope === preferredScope && legacy.active === item.id) legacyActive = item.id;
        } catch { /* Skip invalid legacy plans. */ }
      }
    } catch { /* Continue restoring other stores. */ }
  }
  return { boards: [...boards.values()], presetDatasetId: preferredDatasetId || undefined, legacyActive };
}

export function boardOwner(board: SavedBoard, bindings: Record<string, string>, demoStoreId: string) {
  return board.storeId ?? (board.datasetId ? bindings[board.datasetId] : demoStoreId);
}

export function storeBoards(library: BoardLibrary, storeId: string, bindings: Record<string, string>, demoStoreId: string) {
  const preset = library.presetsByStore?.[storeId];
  const legacyPreset = library.presetDatasetId;
  return {
    boards: library.boards.filter((board) => boardOwner(board, bindings, demoStoreId) === storeId)
      .map((board) => board.datasetId && bindings[board.datasetId] && bindings[board.datasetId] !== storeId
        ? { ...board, datasetId: undefined } : board),
    presetDatasetId: preset && (!bindings[preset] || bindings[preset] === storeId) ? preset
      : legacyPreset && bindings[legacyPreset] === storeId ? legacyPreset : undefined,
  };
}

export function linkBoardDataset(library: BoardLibrary, boardId: string, datasetId: string, storeId: string, bindings: Record<string, string>, demoStoreId: string): BoardLibrary {
  if (bindings[datasetId] !== storeId) throw new Error('该订单版本不属于当前门店。');
  if (boardId === defaultBoard) return { ...library, presetsByStore: { ...library.presetsByStore, [storeId]: datasetId } };
  if (!storeBoards(library, storeId, bindings, demoStoreId).boards.some(({ id }) => id === boardId)) {
    throw new Error('这张看板不属于当前门店，或已删除。');
  }
  return { ...library, boards: library.boards.map((board) => board.id !== boardId ? board : {
    ...board, storeId, datasetId,
    plan: board.plan && board.datasetId !== datasetId
      ? { ...board.plan, days: 7, dates: undefined, channel: '', timeSlot: '' }
      : board.plan,
  }) };
}
