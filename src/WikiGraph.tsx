import { useMemo, useState } from 'react';
import type { WikiGraphEdge, WikiGraphNode } from './wiki';

const columns = ['topic', 'article', 'experience', 'evidence'] as const;
const columnLabels = { topic: '主题', article: '文章', experience: '经验', evidence: '证据' };
const nodeWidth = 180;
const nodeHeight = 30;
const rowGap = 14;
const columnGap = 70;
const headerHeight = 28;

export default function WikiGraph({ graph, onOpen }: {
  graph: { nodes: WikiGraphNode[]; edges: WikiGraphEdge[] };
  onOpen?: (articleId: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const layout = useMemo(() => {
    const positions = new Map<string, { x: number; y: number }>();
    let height = headerHeight + nodeHeight;
    columns.forEach((kind, column) => {
      const nodes = graph.nodes.filter((node) => node.kind === kind);
      nodes.forEach((node, row) => positions.set(node.id, { x: column * (nodeWidth + columnGap), y: headerHeight + row * (nodeHeight + rowGap) }));
      height = Math.max(height, headerHeight + nodes.length * (nodeHeight + rowGap));
    });
    return { positions, height };
  }, [graph]);
  const width = columns.length * nodeWidth + (columns.length - 1) * columnGap;
  const active = (edge: WikiGraphEdge) => selected !== '' && (edge.from === selected || edge.to === selected);

  function choose(node: WikiGraphNode) {
    setSelected(node.id === selected ? '' : node.id);
    if (node.kind === 'article' && node.status !== 'draft') onOpen?.(node.id.replace(/^article:/, ''));
  }

  return (
    <div className="wiki-graph">
      <svg role="img" aria-label="知识库关系图：主题、文章、经验与证据的引用关系" width={width} height={layout.height} viewBox={`0 0 ${width} ${layout.height}`}>
        {columns.map((kind, column) => <text key={kind} className="wiki-column" x={column * (nodeWidth + columnGap)} y={16}>{columnLabels[kind]}</text>)}
        {graph.edges.map((edge) => {
          const from = layout.positions.get(edge.from);
          const to = layout.positions.get(edge.to);
          if (!from || !to) return null;
          const sameColumn = from.x === to.x;
          const upper = from.y <= to.y ? from : to;
          const lower = from.y <= to.y ? to : from;
          const path = sameColumn
            ? `M ${upper.x + nodeWidth / 2} ${upper.y + nodeHeight} V ${lower.y}`
            : `M ${from.x + nodeWidth} ${from.y + nodeHeight / 2} H ${(from.x + nodeWidth + to.x) / 2} V ${to.y + nodeHeight / 2} H ${to.x}`;
          return <path key={`${edge.from}|${edge.to}|${edge.kind}`} className="wiki-edge" data-active={active(edge)} fill="none" d={path} />;
        })}
        {graph.nodes.map((node) => {
          const position = layout.positions.get(node.id);
          if (!position) return null;
          return (
            <g key={node.id} className="wiki-node" data-status={node.status} data-selected={node.id === selected} transform={`translate(${position.x} ${position.y})`}
              role="button" tabIndex={0} aria-label={`${columnLabels[node.kind]}：${node.label}`}
              onClick={() => choose(node)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(node); } }}>
              <rect width={nodeWidth} height={nodeHeight} />
              <text x={8} y={nodeHeight / 2 + 4}>{node.label.length > 13 ? `${node.label.slice(0, 12)}…` : node.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
