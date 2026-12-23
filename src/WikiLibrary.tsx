import { useCallback, useEffect, useState } from 'react';
import { compileWiki, getWikiArticle, getWikiState, lintWiki, reviewWiki } from './semanticsApi';
import type { WikiArticle, WikiDraft, WikiLintReport, WikiState } from './wiki';
import WikiGraph from './WikiGraph';

type View = 'directory' | 'pending' | 'graph' | 'log';
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const views: { id: View; label: string }[] = [{ id: 'directory', label: '目录' }, { id: 'pending', label: '待确认' }, { id: 'graph', label: '关系图' }, { id: 'log', label: '日志' }];

export default function WikiLibrary({ storeId, modelId }: { storeId: string; modelId?: string }) {
  const [state, setState] = useState<WikiState>();
  const [view, setView] = useState<View>('directory');
  const [article, setArticle] = useState<WikiArticle>();
  const [draft, setDraft] = useState<WikiDraft>();
  const [report, setReport] = useState<WikiLintReport>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try { setState(await getWikiState(storeId)); setError(''); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '读取知识库失败。'); }
  }, [storeId]);

  useEffect(() => {
    setState(undefined); setArticle(undefined); setDraft(undefined); setReport(undefined); setView('directory');
    void load();
  }, [load]);

  async function run(key: string, work: () => Promise<void>, message: string) {
    setBusy(key); setError(''); setNotice('');
    try { await work(); setNotice(message); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '操作失败。'); }
    finally { setBusy(''); }
  }

  async function openArticle(id: string) {
    setBusy(id); setError('');
    try { setArticle(await getWikiArticle(storeId, id)); setDraft(undefined); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '打开文章失败。'); }
    finally { setBusy(''); }
  }

  if (article) return (
    <section className="wiki-article" aria-label={article.title}>
      <button type="button" className="text-button" onClick={() => setArticle(undefined)}>返回目录</button>
      <h2>{article.title}</h2>
      <p className="semantic-meta">更新于 {dateTime.format(new Date(article.updatedAt))} · 依据 {article.sources.length} 条反馈</p>
      {article.flags.map((flag) => <p key={`${flag.type}-${flag.date}`} className="wiki-flag">{flag.type === 'outdated' ? '已过时' : '有争议'} · {flag.date} · {flag.note}</p>)}
      <p>{article.summary}</p>
      {article.sections.map((section) => <div key={section.heading}><h3>{section.heading}</h3><p>{section.body}</p></div>)}
      {article.seeAlso.length > 0 && <details className="semantic-source"><summary>相关文章</summary>
        <ul>{article.seeAlso.map((id) => <li key={id}><button type="button" className="text-button" onClick={() => void openArticle(id)}>
          {state?.topics.flatMap((topic) => topic.articles).find((item) => item.id === id)?.title ?? '文章'}</button></li>)}</ul>
      </details>}
    </section>
  );

  if (draft) return (
    <section className="wiki-article" aria-label={`草稿：${draft.title}`}>
      <button type="button" className="text-button" onClick={() => setDraft(undefined)}>返回待确认</button>
      <h2>{draft.title}</h2>
      <p className="semantic-meta">{draft.articleId ? '修订已有文章' : '新文章'} · 依据 {draft.sources.length} 条反馈</p>
      {draft.flags.map((flag) => <p key={`${flag.type}-${flag.date}`} className="wiki-flag">{flag.type === 'outdated' ? '已过时' : '有争议'} · {flag.date} · {flag.note}</p>)}
      <p>{draft.summary}</p>
      {draft.sections.map((section) => <div key={section.heading}><h3>{section.heading}</h3><p>{section.body}</p></div>)}
      <div className="wiki-actions">
        <button type="button" className="button button-primary" disabled={Boolean(busy)} onClick={() => void run(draft.id, async () => {
          await reviewWiki({ requestId: crypto.randomUUID(), storeId, id: draft.id, expectedVersion: draft.version, operation: 'confirm' });
          setDraft(undefined);
        }, '文章已确认。')}>确认发布</button>
        <button type="button" className="button button-outline" disabled={Boolean(busy)} onClick={() => void run(draft.id, async () => {
          await reviewWiki({ requestId: crypto.randomUUID(), storeId, id: draft.id, expectedVersion: draft.version, operation: 'reject' });
          setDraft(undefined);
        }, '草稿已驳回。')}>驳回</button>
      </div>
    </section>
  );

  const pendingCount = (state?.pending.length ?? 0) + (state?.drafts.length ?? 0);
  return (
    <section className="wiki-library" aria-label="知识库">
      <div className="wiki-toolbar">
        <div className="semantic-tabs" role="group" aria-label="知识库视图">
          {views.map((item) => <button type="button" key={item.id} aria-pressed={view === item.id} onClick={() => setView(item.id)}>
            {item.label}{item.id === 'pending' && pendingCount > 0 ? ` ${pendingCount}` : ''}</button>)}
        </div>
        <button type="button" className="button button-outline" disabled={!state || Boolean(busy)} onClick={() => void run('lint', async () => {
          setReport(await lintWiki(storeId));
        }, '体检完成。')}>体检</button>
      </div>

      {error && <p role="alert" className="form-error">{error}</p>}
      {notice && <p role="status" className="semantic-notice">{notice}</p>}
      {report && <div className="wiki-report">
        {report.fixed.map((item) => <p key={item}>已修 · {item}</p>)}
        {report.findings.map((item) => <p key={`${item.kind}-${item.message}`}>待处理 · {item.message}</p>)}
        {!report.fixed.length && !report.findings.length && <p>没有发现问题。</p>}
      </div>}

      {!state && !error && <p role="status">正在读取知识库…</p>}
      {state && view === 'directory' && (state.topics.length
        ? state.topics.map((topic) => <section className="wiki-topic" key={topic.key} aria-label={topic.label}>
          <div className="wiki-topic-heading"><h2>{topic.label}</h2>{topic.description && <p className="semantic-meta">{topic.description}</p>}</div>
          {topic.articles.length ? <table className="wiki-table">
            <thead><tr><th>文章</th><th>摘要</th><th>更新时间</th></tr></thead>
            <tbody>{topic.articles.map((item) => <tr key={item.id}>
              <td><button type="button" className="text-button" onClick={() => void openArticle(item.id)}>{item.title}</button></td>
              <td>{item.summary}</td>
              <td className="semantic-meta">{dateTime.format(new Date(item.updatedAt))}</td>
            </tr>)}</tbody>
          </table> : <p className="semantic-meta">这个主题还没有文章。</p>}
        </section>)
        : <p className="panel semantic-empty-state" role="status">这家门店还没有知识库文章。启用经验后到「待确认」编译。</p>)}

      {state && view === 'pending' && <>
        {state.drafts.length > 0 && <section className="wiki-topic" aria-label="待确认草稿">
          <div className="wiki-topic-heading"><h2>待确认草稿</h2></div>
          <table className="wiki-table"><tbody>{state.drafts.map((item) => <tr key={item.id}>
            <td><button type="button" className="text-button" onClick={() => setDraft(item)}>{item.title}</button></td>
            <td>{item.articleId ? '修订' : '新文章'}</td>
            <td className="semantic-meta">{dateTime.format(new Date(item.updatedAt))}</td>
          </tr>)}</tbody></table>
        </section>}
        {state.pending.length > 0 && <section className="wiki-topic" aria-label="待编译经验">
          <div className="wiki-topic-heading"><h2>待编译经验</h2></div>
          <table className="wiki-table"><tbody>{state.pending.map((item) => <tr key={item.id}>
            <td>{item.title}</td>
            <td><button type="button" className="button button-outline" disabled={Boolean(busy)} onClick={() => void run(item.id, async () => {
              await compileWiki(storeId, item.id, modelId);
            }, '草稿已生成，请确认。')}>{busy === item.id ? '正在编译…' : '编译成文章'}</button></td>
          </tr>)}</tbody></table>
        </section>}
        {!state.drafts.length && !state.pending.length && <p className="panel semantic-empty-state" role="status">没有待确认的内容。</p>}
      </>}

      {state && view === 'graph' && (state.graph.nodes.length
        ? <WikiGraph graph={state.graph} onOpen={(id) => void openArticle(id)} />
        : <p className="panel semantic-empty-state" role="status">确认文章后，这里会显示主题、经验与证据的关系。</p>)}

      {state && view === 'log' && (state.log.length
        ? <ul className="wiki-log">{state.log.map((item) => <li key={item.id}>{dateTime.format(new Date(item.at))} · {item.note}</li>)}</ul>
        : <p className="panel semantic-empty-state" role="status">还没有操作记录。</p>)}
    </section>
  );
}
