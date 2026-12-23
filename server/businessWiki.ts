import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ActionRecord, ExperienceUse, Feedback } from '../src/evolution';
import { experienceKinds, experienceStatus, type SemanticEntry, type SemanticStore } from '../src/semantics';
import {
  wikiTopicLimit, type WikiArticle, type WikiArticleSummary, type WikiDigest, type WikiDraft, type WikiFlag, type WikiGraphEdge, type WikiGraphNode,
  type WikiLintReport, type WikiLogEntry, type WikiMaterial, type WikiPendingExperience, type WikiProposal, type WikiReviewRequest, type WikiSection,
  type WikiSourceRef, type WikiState, type WikiTopic, type WikiTopicRequest,
} from '../src/wiki';
import { SemanticError } from './businessSemantics';

export const wikiSchema = `
  CREATE TABLE wiki_topics (store_id TEXT NOT NULL REFERENCES stores(id), key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(store_id, key));
  CREATE TABLE wiki_articles (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), topic TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE wiki_drafts (id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id), value TEXT NOT NULL);
  CREATE TABLE wiki_revisions (id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id, version));
  CREATE TABLE wiki_ingested (store_id TEXT NOT NULL, experience_id TEXT NOT NULL, signature TEXT NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(store_id, experience_id, signature));
  CREATE TABLE wiki_log (id TEXT PRIMARY KEY, store_id TEXT NOT NULL, created_at TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE wiki_requests (id TEXT PRIMARY KEY, signature TEXT NOT NULL, value TEXT NOT NULL);
  CREATE INDEX wiki_articles_store ON wiki_articles(store_id);
  CREATE INDEX wiki_drafts_store ON wiki_drafts(store_id);
`;

type WikiDependencies = {
  transaction: <T>(write: () => T) => T;
  getStore: (id: string) => SemanticStore | undefined;
  entries: (storeId: string) => SemanticEntry[];
};
type StoredRound = { taskId: string; roundId: string; title: string; finding: WikiMaterial['rounds'][number]['finding'] };
type Support = { feedback_id: string; feedback_version: number };

const now = () => new Date().toISOString();
const fail = (message: string, status = 400): never => { throw new SemanticError(message, status); };
const text = (value: unknown, name: string, max: number) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : fail(`请填写有效的${name}。`);
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const numericTokens = (value: string) => [...value.matchAll(/\d{4}-\d{2}-\d{2}|\d+(?:[.,]\d+)*%?/g)].map((match) => match[0]);
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);

export function ungrounded(value: string, material: string) {
  return numericTokens(value).filter((token) => !material.includes(token) && !material.includes(token.replace(/%$/, '').replace(/,/g, '')));
}

export function createWiki(db: DatabaseSync, deps: WikiDependencies) {
  const decode = <T,>(row: unknown) => {
    const value = (row as { value?: unknown } | undefined)?.value;
    return typeof value === 'string' ? JSON.parse(value) as T : undefined;
  };
  const rows = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as unknown as { value: string }[];
  const requireStore = (storeId: string) => deps.getStore(storeId) ?? fail('当前门店不可用，请重新选择门店。', 409);
  const topics = (storeId: string) => rows('SELECT value FROM wiki_topics WHERE store_id = ?', storeId)
    .map((row) => JSON.parse(row.value) as WikiTopic).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  const articles = (storeId: string) => rows('SELECT value FROM wiki_articles WHERE store_id = ?', storeId).map((row) => JSON.parse(row.value) as WikiArticle);
  const drafts = (storeId: string) => rows('SELECT value FROM wiki_drafts WHERE store_id = ?', storeId).map((row) => JSON.parse(row.value) as WikiDraft);
  const enabledExperiences = (storeId: string) => deps.entries(storeId)
    .filter((entry) => experienceKinds.includes(entry.kind) && experienceStatus(entry) === 'enabled');
  const supportOf = (entry: SemanticEntry) => db.prepare('SELECT feedback_id, feedback_version FROM evolution_support WHERE memory_id = ? AND memory_version = ? ORDER BY feedback_id')
    .all(entry.id, entry.version) as unknown as Support[];
  const signature = (entry: SemanticEntry) => JSON.stringify([entry.id, ...supportOf(entry).map(({ feedback_id, feedback_version }) => [feedback_id, feedback_version])]);
  const feedbackAt = (id: string, version: number) => decode<Feedback>(db.prepare('SELECT value FROM evolution_feedback_versions WHERE id = ? AND version = ?').get(id, version));

  function refsFor(entry: SemanticEntry): WikiSourceRef[] {
    return supportOf(entry).map(({ feedback_id, feedback_version }) => {
      const feedback = feedbackAt(feedback_id, feedback_version);
      if (!feedback) return undefined;
      return {
        experienceId: entry.id, experienceVersion: entry.version, feedbackId: feedback.id, feedbackVersion: feedback.version,
        taskId: feedback.taskId, roundId: feedback.roundId, ...(feedback.content.kind === 'action' ? { actionId: feedback.targetId } : {}),
      };
    }).filter((item): item is WikiSourceRef => Boolean(item));
  }

  function collect(storeId: string, refs: WikiSourceRef[]): WikiMaterial {
    const byId = new Map(deps.entries(storeId).map((entry) => [entry.id, entry]));
    const experiences = [...new Set(refs.map(({ experienceId }) => experienceId))].map((id) => byId.get(id)).filter((item): item is SemanticEntry => Boolean(item));
    const feedbacks = refs.map(({ feedbackId, feedbackVersion }) => feedbackAt(feedbackId, feedbackVersion)).filter((item): item is Feedback => Boolean(item));
    const rounds = [...new Set(feedbacks.map(({ roundId }) => roundId))]
      .map((roundId) => decode<StoredRound>(db.prepare('SELECT value FROM evolution_rounds WHERE id = ?').get(roundId)))
      .filter((item): item is StoredRound => Boolean(item));
    const actions = rounds.flatMap(({ roundId }) => rows('SELECT value FROM evolution_actions WHERE round_id = ? ORDER BY ordinal', roundId).map((row) => JSON.parse(row.value) as ActionRecord));
    const uses = [...new Set(refs.map(({ experienceId }) => experienceId))]
      .flatMap((id) => rows('SELECT value FROM evolution_uses WHERE memory_id = ?', id).map((row) => JSON.parse(row.value) as ExperienceUse));
    return {
      experiences: experiences.map(({ id, version, kind, title, description, metric, direction, dimension, channel, target, exception, constraints, startTime, endTime, updatedAt }) =>
        ({ id, version, kind, title, description, metric, direction, dimension, channel, target, exception, constraints, startTime, endTime, updatedAt })),
      feedbacks: feedbacks.map(({ id, version, taskId, roundId, targetId, content, evidence, updatedAt }) => ({ id, version, taskId, roundId, targetId, content, evidence, updatedAt })),
      rounds: rounds.map(({ taskId, roundId, title, finding }) => ({ taskId, roundId, title, finding })),
      actions: actions.map(({ id, plan, status, executedOn, review }) => ({ id, title: plan.title, detail: plan.detail, status, executedOn, review })),
      uses: uses.map(({ id, status, reason, helpful, taskId, roundId }) => ({ id, status, reason, helpful, taskId, roundId })),
    };
  }

  const articleText = (item: { title: string; summary: string; sections: WikiSection[] }) =>
    [item.title, item.summary, ...item.sections.flatMap(({ heading, body }) => [heading, body])].join('\n');
  const summaries = (list: WikiArticle[]): WikiArticleSummary[] =>
    list.map(({ id, topic, title, summary, version, updatedAt, flags }) => ({ id, topic, title, summary, version, updatedAt, flags }));
  const appendLog = (storeId: string, entry: Omit<WikiLogEntry, 'id' | 'storeId' | 'at'>) => {
    const item: WikiLogEntry = { id: randomUUID(), storeId, at: now(), ...entry };
    db.prepare('INSERT INTO wiki_log VALUES (?, ?, ?, ?)').run(item.id, storeId, item.at, JSON.stringify(item));
    return item;
  };
  const writeArticle = (article: WikiArticle) => {
    db.prepare('INSERT INTO wiki_articles VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET topic = excluded.topic, value = excluded.value')
      .run(article.id, article.storeId, article.topic, JSON.stringify(article));
    db.prepare('INSERT OR REPLACE INTO wiki_revisions VALUES (?, ?, ?)').run(article.id, article.version, JSON.stringify(article));
    return article;
  };
  const writeDraft = (draft: WikiDraft) => {
    db.prepare('INSERT INTO wiki_drafts VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(draft.id, draft.storeId, JSON.stringify(draft));
    return draft;
  };
  const writeTopic = (storeId: string, topic: WikiTopic) => {
    db.prepare('INSERT INTO wiki_topics VALUES (?, ?, ?) ON CONFLICT(store_id, key) DO UPDATE SET value = excluded.value').run(storeId, topic.key, JSON.stringify(topic));
    return topic;
  };
  const record = (storeId: string, entry: SemanticEntry, state: 'drafted' | 'dismissed') =>
    db.prepare('INSERT INTO wiki_ingested VALUES (?, ?, ?, ?, ?) ON CONFLICT(store_id, experience_id, signature) DO UPDATE SET state = excluded.state, at = excluded.at')
      .run(storeId, entry.id, signature(entry), state, now());

  function request<T>(id: string, body: object, write: () => T) {
    if (typeof id !== 'string' || !id || id.length > 100) fail('请求标识无效。');
    return deps.transaction(() => {
      const value = JSON.stringify(body);
      const saved = db.prepare('SELECT signature, value FROM wiki_requests WHERE id = ?').get(id) as unknown as { signature: string; value: string } | undefined;
      if (saved) {
        if (saved.signature !== value) fail('该请求标识已用于其他修改。', 409);
        return JSON.parse(saved.value) as T;
      }
      const result = write();
      db.prepare('INSERT INTO wiki_requests VALUES (?, ?, ?)').run(id, value, JSON.stringify(result ?? null));
      return result;
    });
  }

  function cleanFlags(value: unknown): WikiFlag[] {
    return list<Partial<WikiFlag>>(value).slice(0, 4).map((flag) => {
      if (flag.type !== 'outdated' && flag.type !== 'disputed') return fail('状态标注类型无效。');
      if (!isDate(flag.date)) return fail('状态标注需要日期。');
      return { type: flag.type, date: flag.date as string, note: text(flag.note, '状态说明', 200) };
    });
  }

  function pending(storeId: string): WikiPendingExperience[] {
    const done = new Set((db.prepare('SELECT experience_id, signature FROM wiki_ingested WHERE store_id = ?').all(storeId) as unknown as { experience_id: string; signature: string }[])
      .map((row) => `${row.experience_id}:${row.signature}`));
    return enabledExperiences(storeId).filter((entry) => !done.has(`${entry.id}:${signature(entry)}`))
      .map(({ id, title, kind, updatedAt }) => ({ id, title, kind, updatedAt }));
  }

  function material(storeId: string, experienceId: string) {
    const entry = enabledExperiences(storeId).find((item) => item.id === experienceId) ?? fail('找不到该门店已启用的经验。', 404);
    return collect(storeId, refsFor(entry));
  }

  function digest(storeId: string): WikiDigest {
    const list = articles(storeId);
    return {
      limit: wikiTopicLimit,
      topics: topics(storeId).map(({ key, label, description }) => ({
        key, label, description, articles: list.filter((item) => item.topic === key).map(({ id, title, summary }) => ({ id, title, summary })),
      })),
    };
  }

  function graph(storeId: string, list: WikiArticle[], pendingDrafts: WikiDraft[]) {
    const nodes = new Map<string, WikiGraphNode>();
    const edges = new Map<string, WikiGraphEdge>();
    const add = (node: WikiGraphNode) => { if (!nodes.has(node.id)) nodes.set(node.id, node); };
    const link = (from: string, to: string, kind: WikiGraphEdge['kind']) => {
      if (nodes.has(from) && nodes.has(to) && from !== to) edges.set(`${from}|${to}|${kind}`, { from, to, kind });
    };
    const entriesById = new Map(deps.entries(storeId).map((entry) => [entry.id, entry]));
    for (const topic of topics(storeId)) add({ id: `topic:${topic.key}`, kind: 'topic', label: topic.label });
    for (const item of list) {
      add({ id: `article:${item.id}`, kind: 'article', label: item.title, status: item.flags.at(-1)?.type ?? 'published' });
      link(`topic:${item.topic}`, `article:${item.id}`, 'contains');
      for (const id of item.seeAlso) link(`article:${item.id}`, `article:${id}`, 'cites');
      for (const source of item.sources) {
        const entry = entriesById.get(source.experienceId);
        add({ id: `experience:${source.experienceId}`, kind: 'experience', label: entry?.title ?? '已移除的经验' });
        link(`article:${item.id}`, `experience:${source.experienceId}`, 'cites');
        const feedback = feedbackAt(source.feedbackId, source.feedbackVersion);
        add({ id: `evidence:${source.feedbackId}`, kind: 'evidence', label: (feedback?.evidence[0] ?? '店主反馈').slice(0, 24) });
        link(`experience:${source.experienceId}`, `evidence:${source.feedbackId}`, 'evidences');
      }
    }
    for (const draft of pendingDrafts) {
      add({ id: `draft:${draft.id}`, kind: 'article', label: draft.title, status: 'draft' });
      if (draft.articleId) link(`draft:${draft.id}`, `article:${draft.articleId}`, 'cites');
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()] };
  }

  function state(storeId: string): WikiState {
    requireStore(storeId);
    const list = articles(storeId);
    const pendingDrafts = drafts(storeId);
    return {
      topics: topics(storeId).map((topic) => ({ ...topic, articles: summaries(list.filter((item) => item.topic === topic.key)) })),
      drafts: pendingDrafts,
      pending: pending(storeId),
      log: rows('SELECT value FROM wiki_log WHERE store_id = ? ORDER BY created_at DESC LIMIT 50', storeId).map((row) => JSON.parse(row.value) as WikiLogEntry),
      graph: graph(storeId, list, pendingDrafts),
    };
  }

  function article(storeId: string, id: string) {
    requireStore(storeId);
    return articles(storeId).find((item) => item.id === id) ?? fail('找不到这篇文章。', 404);
  }

  function dismiss(storeId: string, experienceId: string, reason: string) {
    const entry = enabledExperiences(storeId).find((item) => item.id === experienceId) ?? fail('找不到该门店已启用的经验。', 404);
    record(storeId, entry, 'dismissed');
    appendLog(storeId, { kind: 'ingest', disposition: 'no-material', articleIds: [], note: reason });
    return null;
  }

  function saveDraft(body: { requestId: string; storeId: string; experienceId: string; proposal: WikiProposal }) {
    return request(body.requestId, body, () => {
      requireStore(body.storeId);
      const entry = enabledExperiences(body.storeId).find((item) => item.id === body.experienceId) ?? fail('找不到该门店已启用的经验。', 404);
      const proposal = body.proposal ?? fail('编译结果无效。');
      if (!['new', 'update', 'disputed', 'no-material'].includes(proposal.disposition)) fail('编译结果无效。');
      if (proposal.disposition === 'no-material') return dismiss(body.storeId, entry.id, text(proposal.reason ?? '没有新增知识。', '原因', 300));
      const refs = refsFor(entry);
      const grounded = JSON.stringify(collect(body.storeId, refs));
      const published = articles(body.storeId);
      const target = proposal.disposition === 'new' ? undefined
        : published.find((item) => item.id === proposal.articleId) ?? fail('找不到要更新的文章。', 404);
      const topicKey = target?.topic ?? text(proposal.topicKey, '主题标识', 40);
      const known = topics(body.storeId);
      if (!target && !known.some((topic) => topic.key === topicKey) && known.length >= wikiTopicLimit) {
        fail(`主题已达 ${wikiTopicLimit} 个上限，请合并到现有主题。`, 409);
      }
      const sections = list<Partial<WikiSection>>(proposal.sections).slice(0, 6)
        .map((section) => ({ heading: text(section?.heading, '小节标题', 60), body: text(section?.body, '小节正文', 1200) }));
      if (!sections.length) fail('文章至少需要一个小节。');
      const title = text(proposal.title, '文章标题', 80);
      const summary = text(proposal.summary, '文章摘要', 200);
      const missing = ungrounded(articleText({ title, summary, sections }), grounded);
      if (missing.length) fail(`文章中的 ${missing.slice(0, 3).join('、')} 在证据中找不到，请只使用资料原文中的数字和日期。`, 422);
      const flags = cleanFlags(proposal.flags);
      if (proposal.disposition === 'disputed' && !flags.some((flag) => flag.type === 'disputed')) fail('冲突文章需要标注争议状态。', 422);
      const seeAlso = [...new Set(list<unknown>(proposal.seeAlso)
        .filter((id): id is string => typeof id === 'string' && published.some((item) => item.id === id && item.id !== target?.id)))].slice(0, 6);
      const previous = target ? drafts(body.storeId).find((item) => item.articleId === target.id) : undefined;
      const created: WikiDraft = {
        id: previous?.id ?? randomUUID(), storeId: body.storeId, ...(target ? { articleId: target.id } : {}), topic: topicKey,
        version: (previous?.version ?? 0) + 1,
        ...(target ? {} : { topicLabel: text(proposal.topicLabel, '主题名称', 40), topicDescription: typeof proposal.topicDescription === 'string' ? proposal.topicDescription.trim().slice(0, 120) : '' }),
        title, summary, sections,
        sources: [...(target?.sources ?? []), ...refs].filter((source, index, all) => all.findIndex((item) => item.feedbackId === source.feedbackId && item.feedbackVersion === source.feedbackVersion) === index),
        seeAlso, flags: [...(target?.flags ?? []), ...flags], createdAt: previous?.createdAt ?? now(), updatedAt: now(),
      };
      writeDraft(created);
      record(body.storeId, entry, 'drafted');
      appendLog(body.storeId, { kind: 'ingest', disposition: proposal.disposition, articleIds: [created.id], note: `由经验「${entry.title}」生成草稿。` });
      for (const item of list<{ articleId?: string; flag?: WikiFlag }>(proposal.cascade).slice(0, 3)) {
        const cascadeTarget = published.find((item2) => item2.id === item?.articleId) ?? fail('找不到要联动的文章。', 404);
        const flag = cleanFlags([item?.flag])[0] ?? fail('联动需要状态标注。');
        if (cascadeTarget.flags.some((existing) => existing.type === flag.type && existing.note === flag.note)) continue;
        const existing = drafts(body.storeId).find((draft) => draft.articleId === cascadeTarget.id);
        writeDraft({ ...cascadeTarget, id: existing?.id ?? randomUUID(), articleId: cascadeTarget.id, version: (existing?.version ?? 0) + 1,
          flags: [...cascadeTarget.flags, flag], createdAt: existing?.createdAt ?? now(), updatedAt: now() });
      }
      return created;
    });
  }

  function review(body: WikiReviewRequest) {
    return request(body.requestId, body, () => {
      requireStore(body.storeId);
      const draft = drafts(body.storeId).find((item) => item.id === body.id) ?? fail('找不到这篇草稿。', 404);
      if (draft.version !== body.expectedVersion) throw new SemanticError('草稿已有新版，请重新打开核对。', 409, draft as never);
      if (body.operation === 'reject') {
        db.prepare('DELETE FROM wiki_drafts WHERE id = ?').run(draft.id);
        appendLog(body.storeId, { kind: 'review', articleIds: [draft.id], note: `驳回草稿「${draft.title}」。` });
        return null;
      }
      const current = draft.articleId ? articles(body.storeId).find((item) => item.id === draft.articleId) : undefined;
      if (!topics(body.storeId).some((topic) => topic.key === draft.topic)) {
        writeTopic(body.storeId, { key: draft.topic, label: draft.topicLabel ?? draft.topic, description: draft.topicDescription ?? '', order: topics(body.storeId).length + 1 });
      }
      const { articleId: _articleId, topicLabel: _topicLabel, topicDescription: _topicDescription, ...content } = draft;
      const saved = writeArticle({ ...content, id: current?.id ?? randomUUID(), storeId: body.storeId, topic: draft.topic,
        version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? draft.createdAt, updatedAt: now() });
      db.prepare('DELETE FROM wiki_drafts WHERE id = ?').run(draft.id);
      appendLog(body.storeId, { kind: 'review', articleIds: [saved.id], note: `确认文章「${saved.title}」。` });
      return saved;
    });
  }

  function lint(storeId: string): WikiLintReport {
    requireStore(storeId);
    return deps.transaction(() => {
      const fixed: string[] = [];
      const findings: WikiLintReport['findings'] = [];
      const list = articles(storeId);
      const byId = new Map(deps.entries(storeId).map((entry) => [entry.id, entry]));
      const active = (id: string) => { const entry = byId.get(id); return Boolean(entry && experienceStatus(entry) === 'enabled'); };
      for (const item of list) {
        const stale = item.sources.filter((source) => !active(source.experienceId));
        if (stale.length && !item.flags.some((flag) => flag.type === 'outdated')) {
          const flags = [...item.flags, { type: 'outdated' as const, date: now().slice(0, 10), note: `依据的经验已停用或删除：${stale.map((source) => source.experienceId).join('、')}` }];
          writeArticle({ ...item, flags, version: item.version + 1, updatedAt: now() });
          fixed.push(`《${item.title}》标记为过时。`);
        }
        const missing = ungrounded(articleText(item), JSON.stringify(collect(storeId, item.sources)));
        if (missing.length) findings.push({ kind: 'evidence', articleId: item.id, message: `《${item.title}》中的 ${missing.slice(0, 3).join('、')} 在证据中找不到。` });
        if (!list.some((other) => other.id !== item.id && other.seeAlso.includes(item.id))) findings.push({ kind: 'orphan', articleId: item.id, message: `《${item.title}》没有其他文章引用。` });
        if (list.some((other) => other.id !== item.id && other.title === item.title)) findings.push({ kind: 'duplicate', articleId: item.id, message: `《${item.title}》与其他文章标题重复。` });
        if (Date.now() - Date.parse(item.updatedAt) > 180 * 86_400_000) findings.push({ kind: 'stale', articleId: item.id, message: `《${item.title}》超过半年没有更新。` });
        for (const flag of item.flags) if (!isDate(flag.date) || !flag.note) findings.push({ kind: 'flag', articleId: item.id, message: `《${item.title}》的状态标注缺少日期或说明。` });
      }
      const used = new Set(list.map((item) => item.topic));
      for (const topic of topics(storeId)) {
        if (!used.has(topic.key)) {
          db.prepare('DELETE FROM wiki_topics WHERE store_id = ? AND key = ?').run(storeId, topic.key);
          fixed.push(`移除空主题「${topic.label}」。`);
        }
      }
      if (topics(storeId).length > wikiTopicLimit) findings.push({ kind: 'topic-limit', message: `主题数量超过 ${wikiTopicLimit} 个上限。` });
      appendLog(storeId, { kind: 'lint', articleIds: [], note: `${findings.length} 项发现，${fixed.length} 项已修。` });
      return { fixed, findings };
    });
  }

  function topic(body: WikiTopicRequest) {
    return request(body.requestId, body, () => {
      requireStore(body.storeId);
      const list = topics(body.storeId);
      const label = body.label === undefined ? undefined : text(body.label, '主题名称', 40);
      const description = typeof body.description === 'string' ? body.description.trim().slice(0, 120) : undefined;
      if (body.operation === 'create') {
        const key = text(body.key, '主题标识', 40);
        if (list.some((item) => item.key === key)) fail('该主题已存在。', 409);
        if (list.length >= wikiTopicLimit) fail(`主题已达 ${wikiTopicLimit} 个上限，请合并现有主题。`, 409);
        const created = writeTopic(body.storeId, { key, label: label ?? key, description: description ?? '', order: list.length + 1 });
        appendLog(body.storeId, { kind: 'topic', articleIds: [], note: `新建主题「${created.label}」。` });
        return created;
      }
      const current = list.find((item) => item.key === body.key) ?? fail('找不到该主题。', 404);
      if (body.operation === 'rename') {
        const renamed = writeTopic(body.storeId, { ...current, label: label ?? current.label, description: description ?? current.description });
        appendLog(body.storeId, { kind: 'topic', articleIds: [], note: `主题「${current.label}」改名为「${renamed.label}」。` });
        return renamed;
      }
      const into = list.find((item) => item.key === body.into) ?? fail('找不到要合并到的主题。', 404);
      if (into.key === current.key) fail('不能合并到自身。');
      for (const item of articles(body.storeId).filter((item) => item.topic === current.key)) {
        writeArticle({ ...item, topic: into.key, version: item.version + 1, updatedAt: now() });
      }
      for (const draft of drafts(body.storeId).filter((item) => item.topic === current.key)) {
        writeDraft({ ...draft, topic: into.key, version: draft.version + 1, updatedAt: now() });
      }
      db.prepare('DELETE FROM wiki_topics WHERE store_id = ? AND key = ?').run(body.storeId, current.key);
      appendLog(body.storeId, { kind: 'topic', articleIds: [], note: `主题「${current.label}」并入「${into.label}」。` });
      return into;
    });
  }

  return { state, article, pending, material, digest, saveDraft, dismiss, review, lint, topic };
}
