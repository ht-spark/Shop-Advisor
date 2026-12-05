import { Braces, Globe, Pencil, Plus, Settings2, Type, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { generationDefaults, isBailianKimiPro, minimumOutputTokens, supportsThinkingLevel, thinkingLevels, type ModelProtocol, type ThinkingLevel } from './modelOptions';
import { OptionPicker, type PickerOption } from './OptionPicker';
import type { ModelConfig, ModelDraft, PiStatus, SavedModel, UpdatePi } from './piApi';

const key = 'shop-advisor.preferences';
const fonts = { default: '默认字体', system: '系统无衬线', serif: '衬线字体' } as const;
const sizes = { standard: '标准', large: '较大' } as const;
const fontOptions = Object.entries(fonts).map(([value, label]) => ({ value: value as keyof typeof fonts, label }));
const protocols: PickerOption<ModelProtocol>[] = [
  { value: 'openai-completions', label: 'Chat Completions' },
  { value: 'openai-responses', label: 'Responses' },
];
type Appearance = { font: keyof typeof fonts; size: keyof typeof sizes };
type Preferences = { appearance: Appearance; api: { endpoint: string; model: string } };
const defaults: Preferences = { appearance: { font: 'default', size: 'standard' }, api: { endpoint: '', model: '' } };
type ModelForm = Omit<ModelConfig, 'maxTokens'> & { maxTokens: number | '' };
const emptyModel: ModelForm = { ...generationDefaults, endpoint: '', model: '', vision: false, protocol: 'openai-completions' };
const tokenNumber = new Intl.NumberFormat('zh-CN');

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    return {
      appearance: {
        font: Object.keys(fonts).find((font) => font === saved?.appearance?.font) as Appearance['font'] ?? defaults.appearance.font,
        size: saved?.appearance?.size === 'large' ? 'large' : 'standard',
      },
      api: { endpoint: typeof saved?.api?.endpoint === 'string' ? saved.api.endpoint : '', model: typeof saved?.api?.model === 'string' ? saved.api.model : '' },
    };
  } catch { return defaults; }
}

export function usePreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  useLayoutEffect(() => {
    document.documentElement.dataset.appFont = preferences.appearance.font;
    document.documentElement.dataset.appSize = preferences.appearance.size;
  }, [preferences.appearance]);

  function update(next: Preferences) {
    setPreferences(next);
    try { localStorage.setItem(key, JSON.stringify(next)); return true; }
    catch { return false; }
  }
  return { preferences, update };
}

const sectionHeading = { settings: 'api-heading', appearance: 'appearance-heading', 'web-search': 'search-heading' } as const;
export type SettingsSection = keyof typeof sectionHeading;

export function AppSettings({ preferences, update, models, selectedModel, webSearch, updatePi, onClose, section }: ReturnType<typeof usePreferences> & {
  models: SavedModel[]; selectedModel?: string; webSearch: PiStatus['webSearch']; updatePi: UpdatePi; onClose: () => void;
  section?: SettingsSection;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPressed = useRef(false);
  const endpointInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const [api, setApi] = useState<ModelForm>(emptyModel);
  const [editing, setEditing] = useState<string | null>();
  const [removing, setRemoving] = useState<string>();
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [appearanceNotice, setAppearanceNotice] = useState('');
  const showForm = editing !== undefined;
  const edited = models.find((model) => model.id === editing);
  const canKeepKey = edited?.hasKey && edited.endpoint === api.endpoint.trim().replace(/\/+$/, '');
  const isBailian = api.protocol === 'openai-completions' && isBailianKimiPro(api.endpoint, api.model);
  const minTokens = minimumOutputTokens(api.protocol);
  const generationLevels: PickerOption<ThinkingLevel | ''>[] = [
    { value: '', label: '模型默认' },
    ...(Object.entries(thinkingLevels) as [ThinkingLevel, string][]).map(([value, label]) => ({
      value, label, disabled: !supportsThinkingLevel(api, value),
    })),
  ];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!section) return;
    const heading = dialog.current?.querySelector<HTMLElement>(`#${sectionHeading[section]}`);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'nearest' });
  }, [section]);

  function changeAppearance(change: Partial<Appearance>) {
    const saved = update({ ...preferences, appearance: { ...preferences.appearance, ...change } });
    setAppearanceNotice(saved ? '' : '已应用到本次使用，浏览器无法保存设置。');
  }

  function closeEditor() {
    setEditing(undefined);
    setApiKey('');
    setError('');
    requestAnimationFrame(() => {
      const button = editorTrigger.current;
      (button?.isConnected ? button : addButton.current)?.focus({ preventScroll: true });
    });
  }

  function editModel(trigger: HTMLButtonElement, model?: SavedModel) {
    editorTrigger.current = trigger;
    setEditing(model?.id ?? null);
    if (model) setApi(model);
    else setApi(models.length ? emptyModel : { ...emptyModel, ...preferences.api });
    setApiKey('');
    setRemoving(undefined);
    setError('');
    setNotice('');
    window.requestAnimationFrame(() => endpointInput.current?.focus());
  }

  async function saveApi(event: FormEvent) {
    event.preventDefault();
    if (saving || api.maxTokens === '') return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const draft: ModelDraft = { endpoint: api.endpoint, model: api.model, vision: api.vision, protocol: api.protocol,
        temperature: api.temperature, thinkingLevel: api.thinkingLevel, maxTokens: api.maxTokens, id: editing ?? undefined, apiKey };
      await updatePi('save-model', draft);
      closeEditor();
      setNotice('模型已保存，可在输入框中选择。');
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存模型失败。'); }
    finally { setSaving(false); }
  }

  async function removeModel(id: string) {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await updatePi('delete-model', { id });
      if (editing === id) closeEditor();
      setRemoving(undefined);
      setNotice('已删除模型。');
      requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : '删除模型失败。'); }
    finally { setSaving(false); }
  }

  function dismiss() {
    if (saving) return;
    if (showForm) closeEditor();
    else onClose();
  }

  return <dialog id="app-settings" ref={dialog} className="settings-dialog" aria-labelledby="settings-heading"
    onCancel={(event) => { event.preventDefault(); dismiss(); }}
    onPointerDown={(event) => { backdropPressed.current = event.target === event.currentTarget; }}
    onClick={(event) => { if (!showForm && backdropPressed.current && event.target === event.currentTarget) dismiss(); }}>
    <header className="settings-header">
      <h2 id="settings-heading"><Settings2 size={19} aria-hidden="true" />设置</h2>
      <button type="button" className="text-button button-icon" disabled={saving} onClick={onClose} aria-label="关闭设置"><X size={19} aria-hidden="true" /></button>
    </header>
    <div className="settings-content">
      <section className="settings-section settings-appearance" aria-labelledby="appearance-heading">
        <h3 id="appearance-heading"><Type size={17} aria-hidden="true" />字体</h3>
        <OptionPicker label="字体样式" value={preferences.appearance.font} options={fontOptions} onChange={(font) => changeAppearance({ font })} />
        <div className="field">字号<div className="segmented font-sizes" role="group" aria-label="字号">
          {(Object.keys(sizes) as Appearance['size'][]).map((size) => <button type="button" key={size} aria-pressed={preferences.appearance.size === size} onClick={() => changeAppearance({ size })}>{sizes[size]}</button>)}
        </div></div>
        {appearanceNotice && <p className="form-caption" role="status">{appearanceNotice}</p>}
      </section>
      <section className="settings-section" aria-labelledby="api-heading">
        <div className="settings-model-heading">
          <h3 id="api-heading"><Braces size={17} aria-hidden="true" />模型 API</h3>
          <button ref={addButton} type="button" className="button button-primary" disabled={saving || editing === null}
            onClick={(event) => editModel(event.currentTarget)}>
            <Plus size={15} aria-hidden="true" />新增模型
          </button>
        </div>
        {models.length > 0 && <ul className="settings-model-list" aria-label="已保存的模型">
          {models.map((model) => <li className="settings-model-card" data-current={model.id === selectedModel} key={model.id}>
            <div className="settings-model-card-header">
              <div className="settings-model-info">
                <h4>{model.model}</h4>
                <div className="settings-model-source">
                  <span>{new URL(model.endpoint).host}</span>
                  {model.id === selectedModel && <span className="settings-model-current">当前使用</span>}
                </div>
              </div>
              <div className="settings-model-actions">
                <button type="button" className="text-button button-icon" disabled={saving} aria-label={'编辑 ' + model.model} title="编辑模型"
                  onClick={(event) => editModel(event.currentTarget, model)}><Pencil size={16} aria-hidden="true" /></button>
                <button type="button" className="text-button settings-model-delete" disabled={saving} aria-label={'删除 ' + model.model} title="删除模型"
                  onClick={() => { setRemoving(model.id); setError(''); setNotice(''); }}>删除</button>
              </div>
            </div>
            <dl className="settings-model-values">
              <div><dt>Temperature</dt><dd>{model.temperature ?? '默认'}</dd></div>
              <div><dt>思考程度</dt><dd>{model.thinkingLevel ? thinkingLevels[model.thinkingLevel] : '默认'}</dd></div>
              <div><dt>最大输出</dt><dd>{tokenNumber.format(model.maxTokens)} <span>tokens</span></dd></div>
            </dl>
            {removing === model.id && <div className="settings-model-confirm">
              <p>删除此模型配置？</p>
              <div className="chip-group" role="group" aria-label={'确认删除 ' + model.model}>
                <button type="button" className="text-button" disabled={saving} onClick={() => setRemoving(undefined)}>取消</button>
                <button type="button" className="text-button settings-model-delete" disabled={saving} onClick={() => void removeModel(model.id)}>确认删除</button>
              </div>
            </div>}
          </li>)}
        </ul>}
        {!models.length && !showForm && <p className="settings-model-empty">暂无已保存的模型。新增后可在分析和看板编辑中选择。</p>}
        {notice && <p className="form-caption" role="status">{notice}</p>}
        {!showForm && error && <p className="form-error" role="alert">{error}</p>}
        {showForm && <form className="api-form" onSubmit={saveApi}>
          <h4>{edited ? '编辑模型' : '新增模型'}</h4>
          <label className="field">API 基础地址<input required ref={endpointInput} type="text" inputMode="url" autoComplete="off" placeholder="https://…/v1" value={api.endpoint}
            onChange={(event) => { setApi({ ...api, endpoint: event.target.value }); setError(''); }} /></label>
          <label className="field api-field-half">模型名称<input required type="text" autoComplete="off" value={api.model} onChange={(event) => setApi({ ...api, model: event.target.value })} /></label>
          <div className="api-field-half"><OptionPicker label="API 协议" value={api.protocol} options={protocols}
            onChange={(protocol) => setApi({ ...api, protocol })} /></div>
          <label className="field">API 密钥<input type="password" autoComplete="new-password" placeholder={canKeepKey ? '留空保留已保存的密钥' : undefined}
            value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></label>
          <label className="model-checkbox"><input type="checkbox" checked={api.vision} onChange={(event) => setApi({ ...api, vision: event.target.checked })} />模型支持图片输入</label>
          <fieldset className="settings-generation">
            <legend>生成参数</legend>
            <div className="settings-generation-fields">
              <label className="field">Temperature
                <input type="number" inputMode="decimal" min={0} max={2} step="any" placeholder="模型默认"
                  value={api.temperature ?? ''} onChange={(event) => setApi({ ...api, temperature: event.target.value === '' ? null : event.target.valueAsNumber })} />
              </label>
              <OptionPicker label="思考程度" value={api.thinkingLevel ?? ''} options={generationLevels}
                onChange={(thinkingLevel) => setApi({ ...api, thinkingLevel: thinkingLevel || null })} />
              <label className="field">最大输出（tokens）
                <input type="number" inputMode="numeric" min={minTokens} step={1} required value={api.maxTokens}
                  onChange={(event) => setApi({ ...api, maxTokens: event.target.value === '' ? '' : event.target.valueAsNumber })} />
              </label>
            </div>
            {isBailian && <p className="form-caption">百炼 kimi-k3.1-pro 支持低、中、高和最大四档推理。</p>}
          </fieldset>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="settings-form-actions">
            <button type="button" className="button button-outline" disabled={saving} onClick={closeEditor}>取消</button>
            <button type="submit" className="button button-primary" disabled={saving}>{saving ? '正在保存…' : '保存模型'}</button>
          </div>
        </form>}
      </section>
      <WebSearchSettings status={webSearch} updatePi={updatePi} />
    </div>
  </dialog>;
}

function WebSearchSettings({ status, updatePi }: { status: PiStatus['webSearch']; updatePi: UpdatePi }) {
  const [enabledOverride, setEnabledOverride] = useState<boolean>();
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'remove'>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const enabled = enabledOverride ?? status.enabled;
  const canTest = Boolean(apiKey.trim() || status.hasKey);
  const dirty = enabled !== status.enabled || Boolean(apiKey.trim());

  function edit() {
    setNotice('');
    setError('');
  }

  async function apply(action: 'save' | 'test' | 'remove') {
    if (busy) return;
    setBusy(action);
    edit();
    try {
      if (action === 'test') {
        await updatePi('test-web-search', { apiKey });
        setNotice('连接成功，可以使用联网搜索。');
      } else {
        const next = await updatePi('save-web-search', action === 'remove' ? { enabled: false, removeKey: true } : { enabled, apiKey });
        setEnabledOverride(undefined);
        setApiKey('');
        setNotice(action === 'remove' ? '已清除密钥并关闭搜索。' : next.webSearch.enabled ? '已启用联网搜索。' : '搜索设置已保存。');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '联网搜索设置操作失败，请重试。');
    } finally { setBusy(undefined); }
  }

  return <section className="settings-section" aria-labelledby="search-heading">
    <div className="settings-model-heading">
      <h3 id="search-heading"><Globe size={17} aria-hidden="true" />联网搜索</h3>
      <span className="settings-model-source">{status.enabled ? '已启用' : status.hasKey ? '未启用' : '未配置'}</span>
    </div>
    <form className="web-search-form" onSubmit={(event) => { event.preventDefault(); void apply('save'); }}>
      <div className="settings-model-heading">
        <h4>Tavily</h4>
        <label className="model-checkbox"><input type="checkbox" checked={enabled} disabled={Boolean(busy)}
          onChange={(event) => { setEnabledOverride(event.target.checked); edit(); }} />启用联网搜索</label>
      </div>
      <p className="form-caption">启用后，分析助手可以按需搜索公开资料。搜索关键词将发送给 Tavily。</p>
      <label className="field">API Key
        <input type="password" autoComplete="new-password" value={apiKey} disabled={Boolean(busy)} maxLength={512}
          placeholder={status.hasKey ? '留空保留已保存的密钥' : '输入 Tavily API Key'}
          onChange={(event) => { setApiKey(event.target.value); edit(); }} />
      </label>
      <a className="web-search-key-link" href="https://app.tavily.com/" target="_blank" rel="noopener noreferrer">获取 Tavily API Key</a>
      {notice && <p className="form-caption" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="settings-form-actions web-search-actions">
        {status.hasKey && <button type="button" className="text-button web-search-remove" disabled={Boolean(busy)} onClick={() => void apply('remove')}>清除密钥</button>}
        <button type="button" className="button button-outline" disabled={!canTest || Boolean(busy)} onClick={() => void apply('test')}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
        <button type="submit" className="button button-primary" disabled={!dirty || (enabled && !canTest) || Boolean(busy)}>{busy === 'save' ? '正在保存…' : '保存设置'}</button>
      </div>
    </form>
  </section>;
}
