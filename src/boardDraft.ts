import { parseDashboardPlan, type DashboardPlan } from './dashboardPlan';
import type { DashboardAttachment, PiHistory } from './piApi';

type BoardDraft = { input: string; history: PiHistory; plan?: DashboardPlan; attachments: DashboardAttachment[] };

const drafts = new Map<string, BoardDraft>();
const prefixFor = (store: string, board: string) => `shop-advisor.board-draft/${encodeURIComponent(store)}/${encodeURIComponent(board)}/`;
export const boardDraftKey = (store: string, board: string, dataset: string) => prefixFor(store, board) + encodeURIComponent(dataset);

export function readBoardDraft(key: string): BoardDraft | undefined {
  if (drafts.has(key)) return drafts.get(key);
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const { input, history, plan, attachments } = JSON.parse(raw) as BoardDraft;
    if (typeof input !== 'string' || !Array.isArray(history) || !Array.isArray(attachments)) return;
    return { input, history, plan: plan && parseDashboardPlan(plan), attachments };
  } catch { /* Use the last saved board when the draft cannot be read. */ }
}

export function writeBoardDraft(key: string, draft?: BoardDraft) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch { /* Keep the draft in memory while this page is open. */ }
}

export function removeBoardDrafts(store: string, board?: string) {
  const prefix = board === undefined ? `shop-advisor.board-draft/${encodeURIComponent(store)}/` : prefixFor(store, board);
  for (const key of drafts.keys()) if (key.startsWith(prefix)) drafts.delete(key);
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch (reason) { if (board === undefined) throw reason; }
}
