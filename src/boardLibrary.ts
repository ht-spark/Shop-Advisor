import { parseDashboardPlan, type DashboardPlan } from './dashboardPlan';
import type { Dataset } from './orders';

export const defaultBoard = 'preset';
export const boardLibraryKey = 'shop-advisor.boards.v2';
const legacyPrefix = 'shop-advisor.boards.v1.';

export type SavedBoard = { id: string; name: string; plan?: DashboardPlan; datasetId?: string };
export type BoardLibrary = { boards: SavedBoard[]; presetDatasetId?: string };

export function readBoardLibrary(storage: Storage, imports: Dataset[], preferredDatasetId: string, demoStoreId: string): BoardLibrary & { legacyActive?: string } {
  const saved = storage.getItem(boardLibraryKey);
  if (saved !== null) {
    const library = JSON.parse(saved) as BoardLibrary | null;
    return { boards: Array.isArray(library?.boards) ? library.boards : [], presetDatasetId: library?.presetDatasetId };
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
          boards.set(item.id, { id: item.id, name: plan.title, plan, datasetId: source?.id });
          if (scope === preferredScope && legacy.active === item.id) legacyActive = item.id;
        } catch { /* Skip invalid legacy plans. */ }
      }
    } catch { /* Continue restoring other stores. */ }
  }
  return { boards: [...boards.values()], presetDatasetId: preferredDatasetId || undefined, legacyActive };
}

export function linkBoardDataset(library: BoardLibrary, boardId: string, datasetId: string): BoardLibrary {
  if (boardId === defaultBoard) return { ...library, presetDatasetId: datasetId };
  if (!library.boards.some(({ id }) => id === boardId)) throw new Error('这张看板已删除，请选择其他看板。');
  return { ...library, boards: library.boards.map((board) => board.id !== boardId ? board : {
    ...board, datasetId,
    plan: board.plan && board.datasetId !== datasetId
      ? { ...board.plan, days: 7, dates: undefined, channel: '', timeSlot: '' }
      : board.plan,
  }) };
}
