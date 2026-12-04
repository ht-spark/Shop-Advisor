import { useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { Activity, BookOpen, Database, Ellipsis, MessageSquare, Notebook, PanelLeftClose, Pencil, Plus } from 'lucide-react';
import { taskTitle, type AnalysisTask } from './analysisTasks';
import type { AnalysisState } from './useAnalysis';

export type TaskOperation = { id: string; action: 'rename' | 'delete'; trigger: HTMLButtonElement };
const taskDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

function TaskRow({ task, current, running, disabled, select, manage }: {
  task: AnalysisTask; current: boolean; running: boolean; disabled: boolean;
  select: (id: string) => void; manage: (operation: TaskOperation) => void;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const name = taskTitle(task);

  function placeMenu(element: HTMLDivElement) {
    const anchor = trigger.current?.getBoundingClientRect();
    if (!anchor) return;
    const height = element.offsetHeight;
    const below = anchor.bottom + 4;
    const top = below + height + 8 <= window.innerHeight ? below : anchor.top - height - 4;
    element.style.top = `${Math.max(8, top)}px`;
    element.style.left = `${Math.max(8, anchor.right - element.offsetWidth)}px`;
    element.querySelector('button')?.focus({ preventScroll: true });
  }

  function choose(action: TaskOperation['action']) {
    menu.current?.hidePopover();
    if (trigger.current) manage({ id: task.id, action, trigger: trigger.current });
  }

  return (
    <li className="task-entry" data-current={current}>
      <button type="button" className="task-row" title={name} disabled={disabled} aria-current={current ? 'true' : undefined} onClick={() => select(task.id)}>
        <MessageSquare size={15} aria-hidden="true" />
        <span className="task-row-name">{name}</span>
        {running ? <span className="task-row-meta">分析中</span> : task.clarification || task.draft ? <span className="task-row-meta">等待补充</span>
          : task.updatedAt && <time className="task-row-meta" dateTime={task.updatedAt}>{taskDate.format(new Date(task.updatedAt))}</time>}
      </button>
      <button type="button" className="task-menu-trigger text-button" aria-label={`「${name}」的任务选项`} title="任务选项" ref={trigger} popoverTarget={menuId} disabled={disabled}>
        <Ellipsis size={17} aria-hidden="true" />
      </button>
      <div id={menuId} className="task-menu" ref={menu} popover="auto" role="group" aria-label={`「${name}」的任务操作`}
        onToggle={(event) => { if (event.newState === 'open') placeMenu(event.currentTarget); }}>
        <button type="button" className="text-button" onClick={() => choose('rename')}><Pencil size={15} aria-hidden="true" />重命名</button>
        <button type="button" className="text-button task-menu-delete" onClick={() => choose('delete')}>删除</button>
      </div>
    </li>
  );
}

export function TaskSidebar({ flow, hidden, reading, close, create, select, manage, newTaskButton, openSemantics, openExperience, openMemory, openProgress, workspace }: {
  flow: AnalysisState; hidden: boolean; reading: boolean; close: () => void; create: () => void;
  select: (id: string) => void; manage: (operation: TaskOperation) => void; newTaskButton: Ref<HTMLButtonElement>;
  openSemantics: () => void; openExperience: () => void; openMemory: () => void; openProgress: () => void; workspace?: 'progress' | 'experience' | 'semantics' | 'memory';
}) {
  return (
    <aside id="analysis-tasks" className="analysis-sidebar" aria-label="分析任务" hidden={hidden} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.currentTarget.querySelector('.task-menu:popover-open')) close();
    }}>
      <div className="task-sidebar-header">
        <h2>分析任务</h2>
        <button type="button" className="text-button task-sidebar-icon" aria-label="收起任务侧栏" title="收起侧栏" onClick={close}>
          <PanelLeftClose size={17} aria-hidden="true" />
        </button>
      </div>
      <button type="button" className={`button new-analysis${flow.task ? ' button-outline' : ''}`} ref={newTaskButton} disabled={reading} onClick={create}>
        <Plus size={17} aria-hidden="true" />新建分析
      </button>
      <section className="task-history" aria-labelledby="task-history-title">
        <h3 id="task-history-title">最近记录</h3>
        {flow.tasks.length === 0 ? <p className="task-history-empty">发送消息后，分析任务会出现在这里。</p> : (
          <ul className="task-list" onScroll={(event) => event.currentTarget.querySelector<HTMLElement>('.task-menu:popover-open')?.hidePopover()}>
            {flow.tasks.map((task) => (
              <TaskRow key={task.id} task={task} current={!workspace && flow.task?.id === task.id} running={Boolean(flow.activities[task.id])} disabled={reading} select={select} manage={manage} />
            ))}
          </ul>
        )}
      </section>
      {flow.storageError && <p className="task-storage-error" role="status">本机暂时无法保存记录。</p>}
      <nav className="task-semantic-footer" aria-label="分析资料">
        <button type="button" className="button task-semantic-entry" aria-current={workspace === 'progress' ? 'page' : undefined} onClick={openProgress}>
          <Activity size={16} aria-hidden="true" />进度监控
        </button>
        <button type="button" className="button task-semantic-entry" aria-current={workspace === 'experience' ? 'page' : undefined} onClick={openExperience}>
          <BookOpen size={16} aria-hidden="true" />经验库
        </button>
        <button type="button" className="button task-semantic-entry" aria-current={workspace === 'semantics' ? 'page' : undefined} onClick={openSemantics}>
          <Database size={16} aria-hidden="true" />业务背景
        </button>
        <button type="button" className="button task-semantic-entry" aria-current={workspace === 'memory' ? 'page' : undefined} onClick={openMemory}>
          <Notebook size={16} aria-hidden="true" />记忆管理
        </button>
      </nav>
    </aside>
  );
}

export function TaskDialog({ task, action, running, cancel, confirm }: {
  task: AnalysisTask; action: TaskOperation['action']; running: boolean; cancel: () => void; confirm: (name: string) => void;
}) {
  const currentName = taskTitle(task).replace(/\r\n?|\n/g, ' ').trim();
  const [name, setName] = useState(currentName);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const renaming = action === 'rename';
  const canSave = Boolean(name.trim()) && name.trim() !== currentName;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    field.current?.select();
    return () => element?.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renaming || canSave) confirm(name.trim());
  }

  return (
    <dialog ref={dialog} className="task-dialog" aria-labelledby="task-dialog-title" aria-describedby={renaming ? undefined : 'task-delete-description'}
      onCancel={(event) => { event.preventDefault(); cancel(); }}>
      <form onSubmit={submit}>
        <h2 id="task-dialog-title">{renaming ? '重命名分析任务' : '删除分析任务？'}</h2>
        {renaming ? (
          <label className="task-dialog-field">任务名称
            <input ref={field} type="text" value={name} maxLength={180} required onChange={(event) => setName(event.target.value)} />
          </label>
        ) : <p id="task-delete-description">将删除「{currentName}」及其本机对话记录。{running && '正在进行的分析也会停止。'}</p>}
        <div className="task-dialog-actions">
          <button type="button" className="button button-outline" onClick={cancel}>取消</button>
          <button type="submit" className={`button ${renaming ? 'button-primary' : 'task-delete-confirm'}`} disabled={renaming && !canSave}>{renaming ? '保存' : '删除'}</button>
        </div>
      </form>
    </dialog>
  );
}
