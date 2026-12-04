import { BookOpen } from 'lucide-react';
import type { AnalysisTask } from './analysisTasks';
import type { Report } from './demo';
import { entryKinds, profileKinds, type SemanticEntry } from './semantics';
import { formatIntersections, type SemanticSelection } from './SemanticsWorkspace';

export function AnalysisSemantics({ task, report, open }: {
  task: AnalysisTask; report: Report; open: (selection: SemanticSelection) => void;
}) {
  const snapshot = report.semantics;
  if (!snapshot?.id) return null;
  const entries = snapshot.entries.filter(({ entry }) => profileKinds.includes(entry.kind) || entry.kind === 'knowledge' || entry.kind === 'metric_definition');
  const openEntry = (entry: SemanticEntry) => open({ entry: entry.id, taskId: task.id,
    tab: profileKinds.includes(entry.kind) ? 'profile' : entry.kind === 'knowledge' ? 'knowledge' : 'metrics' });
  return <section className="report-section semantic-evidence" aria-label="使用的业务信息">
    <div className="report-section-title"><BookOpen size={18} aria-hidden="true" /><h3>使用的业务信息</h3></div>
    <p className="semantic-meta">口径 {snapshot.metricVersion} · {report.context.storeName}{snapshot.storeVersion && ` v${snapshot.storeVersion}`}</p>
    {entries.length > 0 && <ul>{entries.map(({ entry, intersections }) => <li key={entry.id}>
      <button type="button" className="text-button" onClick={() => openEntry(entry)}>{entry.title}</button>
      <span className="semantic-meta">v{entry.version} · {entryKinds[entry.kind]}
        {intersections && ` · ${formatIntersections(intersections)}`}</span>
      <p>{entry.description}</p>
    </li>)}</ul>}
  </section>;
}
