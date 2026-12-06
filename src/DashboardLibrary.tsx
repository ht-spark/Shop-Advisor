import { ArrowLeft, FileSpreadsheet, LayoutDashboard, Pencil, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { defaultBoard, type SavedBoard } from './boardLibrary';
import type { Dataset } from './orders';
import type { SemanticStore } from './semantics';

export function DashboardLibrary({ workspaceId = 'workspace', titleId = 'page-title', store, boards, active, imports, presetDatasetId, close, create, edit, remove }: {
  workspaceId?: string; titleId?: string;
  store: SemanticStore;
  boards: SavedBoard[]; active: string; imports: Dataset[]; presetDatasetId?: string;
  close: () => void; create: (name: string, copyPreset: boolean) => void; edit: (id: string) => void;
  remove: (id: string) => void;
}) {
  const [creation, setCreation] = useState<'new' | 'copy'>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<SavedBoard>();
  const title = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const previousTrigger = useRef<HTMLElement>(null);
  const entries: SavedBoard[] = [{ id: defaultBoard, name: '默认预设', datasetId: presetDatasetId }, ...boards];

  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (creation) input.current?.focus(); }, [creation]);

  function openCreation(copy: boolean, trigger: HTMLElement) {
    previousTrigger.current = trigger;
    setCreation(copy ? 'copy' : 'new');
    setName(copy ? '经营概览副本' : '');
    setError('');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entered = name.trim();
    if (!entered) { setError('请输入看板名称。'); return; }
    if (entered.length > 40) { setError('看板名称最多 40 个字。'); return; }
    try { create(entered, creation === 'copy'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '无法创建看板。'); }
  }

  return <main id={workspaceId} className="workspace board-library">
    <button type="button" className="text-button board-library-back" onClick={close}><ArrowLeft size={16} aria-hidden="true" />返回经营看板</button>
    <header className="board-library-header">
      <div><h1 id={titleId} tabIndex={-1} ref={title}>智能看板</h1><p className="store-caption">{store.name}</p></div>
      <button ref={newButton} type="button" className="button button-primary" aria-expanded={creation === 'new'}
        onClick={(event) => openCreation(false, event.currentTarget)}><Plus size={17} aria-hidden="true" />新建看板</button>
    </header>
    {creation && <form className="board-name-form" onSubmit={submit}>
      <label className="field">看板名称<input ref={input} maxLength={40} placeholder="例如，下午茶经营" value={name}
        onChange={(event) => { setName(event.target.value); setError(''); }} /></label>
      <div className="board-card-actions">
        <button type="button" className="button button-outline" onClick={() => { setCreation(undefined); setError(''); previousTrigger.current?.focus(); }}>取消</button>
        <button className="button button-primary" type="submit" disabled={!name.trim()}>创建看板</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>}
    <ul className="board-card-grid" aria-label="已有看板">
      {entries.map((board) => {
        const preset = board.id === defaultBoard;
        const source = imports.find(({ id }) => id === board.datasetId)?.source;
        const filename = board.plan?.data ? [...new Set(board.plan.data.map(({ file }) => file))].join('、')
          : source?.kind === 'import' ? source.filename : undefined;
        return <li key={board.id} className="panel board-library-card">
          <div className="board-card-heading">
            <LayoutDashboard size={18} aria-hidden="true" />
            <h2>{board.name}</h2>
            {active === board.id && <span className="board-card-status">当前展示</span>}
          </div>
          <div className="board-card-details">
            <p className="board-card-source"><FileSpreadsheet size={15} aria-hidden="true" /><span>{filename ?? (board.datasetId ? '找不到已绑定的订单文件' : store.scope === 'demo' ? '演示数据' : preset ? '暂无订单' : '暂无数据')}</span></p>
            {!preset && !board.plan && <p className="board-card-status">待配置图表</p>}
          </div>
          <div className="board-card-actions">
            <button type="button" className="button button-outline" onClick={() => edit(board.id)}>
              <Pencil size={15} aria-hidden="true" />编辑
            </button>
            {preset && <button type="button" className="button button-outline" onClick={(event) => openCreation(true, event.currentTarget)}>
              编辑副本
            </button>}
            {!preset && <button type="button" className="text-button board-card-delete" onClick={(event) => {
              previousTrigger.current = event.currentTarget;
              setDeleting(board);
            }}>删除</button>}
          </div>
        </li>;
      })}
    </ul>
    {deleting && <DeleteBoardDialog name={deleting.name} close={() => {
      setDeleting(undefined);
      requestAnimationFrame(() => (previousTrigger.current?.isConnected ? previousTrigger.current : newButton.current)?.focus());
    }} remove={() => remove(deleting.id)} />}
  </main>;
}

function DeleteBoardDialog({ name, close, remove }: { name: string; close: () => void; remove: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className="task-dialog" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); close(); }}>
    <form onSubmit={(event) => {
      event.preventDefault();
      try { remove(); close(); }
      catch (reason) { setError(reason instanceof Error ? reason.message : '删除失败，请重试。'); }
    }}>
      <h2 id={id}>删除看板</h2>
      <p>删除「{name}」的布局和数据关联，已导入的订单会保留。</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="task-dialog-actions">
        <button className="button button-outline" type="button" autoFocus onClick={close}>取消</button>
        <button className="button task-delete-confirm" type="submit">删除看板</button>
      </div>
    </form>
  </dialog>;
}
