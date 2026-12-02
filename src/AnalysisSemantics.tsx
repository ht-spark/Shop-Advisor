import { useState } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import { taskTitle, type AnalysisTask } from './analysisTasks';
import type { Report } from './demo';
import { entryKinds, profileKinds, type EntryInput, type SemanticEntry } from './semantics';
import { proposeMemory } from './semanticsApi';
import { EntryEditor, formatIntersections, type SemanticSelection } from './SemanticsWorkspace';

export function TaskEventEditor({ task, report, note, close, saved }: {
  task: AnalysisTask; report: Report; note?: string; close: () => void; saved: (entry: SemanticEntry) => void;
}) {
  const snapshot = report.semantics!;
  const initial: EntryInput = { kind: 'event', title: '', description: note ?? '', status: 'pending', verified: false, channel: report.context.filters.channel };
  return <EntryEditor initial={initial} kinds={['event', 'fact', 'follow_up']} title="记录并核实经营信息" submitLabel="生成待确认草稿" close={close}
    save={async (input) => {
      const evidence = [`店主补充：${input.description.slice(0, 800)}`, `本次明细：${report.insight.title}。 ${report.insight.body}`];
      if (note && input.description !== note) evidence.unshift(`初次反馈：${note}`);
      saved(await proposeMemory(input, { contextId: snapshot.id, taskId: task.id, datasetId: report.context.datasetId, title: taskTitle(task), evidence }));
    }} />;
}

export function AnalysisSemantics({ task, report, open, onDraft }: {
  task: AnalysisTask; report: Report; open: (selection: SemanticSelection) => void; onDraft: (entry: SemanticEntry) => void;
}) {
  const snapshot = report.semantics;
  const [eventEditor, setEventEditor] = useState(false);
  const [saved, setSaved] = useState<SemanticEntry>();
  const modelDrafts = report.calls.flatMap((call) => {
    if (call.tool !== 'propose_memory' || call.status !== 'ok' || !call.output || typeof call.output !== 'object') return [];
    const draft = call.output as { id?: string; title?: string };
    return draft.id && draft.title ? [{ id: draft.id, title: draft.title }] : [];
  });
  if (!snapshot?.id) return null;
  const entries = snapshot.entries.filter(({ entry }) => entry.kind !== 'diagnosis' && entry.kind !== 'action');
  const openEntry = (entry: SemanticEntry) => open({ entry: entry.id, taskId: task.id,
    tab: profileKinds.includes(entry.kind) ? 'profile' : entry.kind === 'knowledge' ? 'knowledge' : entry.kind === 'metric_definition' ? 'metrics' : 'memory' });
  return <section className="report-section semantic-evidence" aria-label="使用的业务信息">
    <div className="report-section-title"><BookOpen size={18} aria-hidden="true" /><h3>使用的业务信息</h3></div>
    <p className="semantic-meta">口径 {snapshot.metricVersion} · {report.context.storeName}{snapshot.storeVersion && ` v${snapshot.storeVersion}`}</p>
    {entries.length > 0 && <ul>{entries.map(({ entry, intersections }) => <li key={entry.id}>
      <button type="button" className="text-button" onClick={() => openEntry(entry)}>{entry.title}</button>
      <span className="semantic-meta">v{entry.version} · {entryKinds[entry.kind]}
        {intersections && ` · ${formatIntersections(intersections)}`}</span>
      <p>{entry.description}{['event', 'fact', 'follow_up'].includes(entry.kind) && !entry.verified && '（待核实）'}</p>
    </li>)}</ul>}
    <div className="semantic-evidence-actions">
      <button type="button" className="button button-outline" onClick={() => setEventEditor(true)}><Plus size={14} aria-hidden="true" />记录临时事件</button>
    </div>
    {saved && <p className="semantic-notice" role="status">已保存待确认草稿。 <button type="button" className="text-button" onClick={() => openEntry(saved)}>查看并确认</button></p>}
    {modelDrafts.map((item) => <p key={item.id} className="semantic-notice">智能体提议保存「{item.title}」。 <button type="button" className="text-button" onClick={() => open({ tab: 'memory', entry: item.id, taskId: task.id })}>查看并确认</button></p>)}
    {eventEditor && <TaskEventEditor task={task} report={report} close={() => setEventEditor(false)} saved={(entry) => { onDraft(entry); setSaved(entry); setEventEditor(false); }} />}
  </section>;
}
