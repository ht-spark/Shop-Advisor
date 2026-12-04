import { ArrowRight, Store } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { SemanticStore } from './semantics';
import { saveStore, SemanticRequestError } from './semanticsApi';
import './styles/onboarding.css';

export const storeSetupHash = '#setup-store';
const defaultTimeZone = 'Asia/Shanghai';

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function isStoreSetup() {
  return window.location.hash === storeSetupHash;
}

function validateTimeZone(value: string) {
  if (!value.trim()) return '请填写店铺时区。';
  try { new Intl.DateTimeFormat('zh-CN', { timeZone: value.trim() }); }
  catch { return '请输入有效的时区，例如 Asia/Shanghai。'; }
  return '';
}

export function Onboarding({ onEnter }: { onEnter: (store?: SemanticStore) => void }) {
  const setup = useSyncExternalStore(subscribeToHash, isStoreSetup);
  const [name, setName] = useState('');
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || defaultTimeZone);
  const [nameTouched, setNameTouched] = useState(false);
  const [timeZoneTouched, setTimeZoneTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const nameError = name.trim() ? '' : '请填写店铺名称。';
  const timeZoneError = validateTimeZone(timeZone);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const timeZoneInput = useRef<HTMLInputElement>(null);
  const previousStep = useRef(setup);

  useEffect(() => {
    if (previousStep.current === setup) return;
    previousStep.current = setup;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [setup]);

  async function createStore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setNameTouched(true);
    setTimeZoneTouched(true);
    if (nameError || timeZoneError) {
      (nameError ? nameInput : timeZoneInput).current?.focus();
      return;
    }
    setSaving(true);
    setSaveError('');
    let store: SemanticStore;
    try {
      store = await saveStore({ name: name.trim(), timeZone: timeZone.trim(), scope: 'business' });
    } catch (error) {
      setSaveError(error instanceof SemanticRequestError ? error.message : '暂时无法保存店铺，请重试。');
      setSaving(false);
      return;
    }
    onEnter(store);
  }

  return (
    <div className="onboarding">
      <header className="onboarding-header">
        <span className="onboarding-wordmark"><Store size={20} strokeWidth={1.75} aria-hidden="true" />小店参谋</span>
        <button className="onboarding-button onboarding-button-quiet" type="button" disabled={saving} onClick={() => onEnter()}>跳过，进入应用</button>
      </header>
      <main className="onboarding-main" aria-labelledby="onboarding-title">
        {setup ? (
          <section className="onboarding-setup">
            <h1 id="onboarding-title" ref={heading} tabIndex={-1}>新增店铺</h1>
            <p className="onboarding-lede">填好店铺信息，进入看板后就可以导入订单。</p>
            <form className="onboarding-form" onSubmit={createStore} noValidate>
              <div className="onboarding-field">
                <label htmlFor="onboarding-name">店铺名称 <span>必填</span></label>
                <input id="onboarding-name" name="organization" autoComplete="organization" type="text" placeholder="例如 街角咖啡"
                  ref={nameInput} value={name} maxLength={120} required disabled={saving}
                  onBlur={() => setNameTouched(true)} onChange={(event) => { setName(event.target.value); setSaveError(''); }}
                  aria-invalid={Boolean(nameTouched && nameError)} aria-describedby={nameTouched && nameError ? 'onboarding-name-error' : undefined} />
                {nameTouched && nameError && <p id="onboarding-name-error" className="onboarding-error" role="alert">{nameError}</p>}
              </div>
              <div className="onboarding-field">
                <label htmlFor="onboarding-zone">店铺时区 <span>必填</span></label>
                <input id="onboarding-zone" name="timeZone" autoComplete="off" type="text" spellCheck={false} placeholder={defaultTimeZone}
                  ref={timeZoneInput} value={timeZone} maxLength={80} required disabled={saving}
                  onBlur={() => setTimeZoneTouched(true)} onChange={(event) => { setTimeZone(event.target.value); setSaveError(''); }}
                  aria-invalid={Boolean(timeZoneTouched && timeZoneError)} aria-describedby="onboarding-zone-help" />
                <p id="onboarding-zone-help" className={timeZoneTouched && timeZoneError ? 'onboarding-error' : 'onboarding-hint'} aria-live="polite">
                  {timeZoneTouched && timeZoneError ? timeZoneError : '看板会按这个时区统计订单。'}
                </p>
              </div>
              {saveError && <p className="onboarding-error" role="alert">{saveError}</p>}
              <button className="onboarding-button onboarding-button-primary" type="submit" disabled={saving} aria-busy={saving}>
                {saving ? '正在创建…' : '创建并进入店铺'}
              </button>
              <button className="onboarding-button onboarding-button-back" type="button" disabled={saving} onClick={() => { window.location.hash = ''; }}>返回介绍</button>
            </form>
          </section>
        ) : (
          <section className="onboarding-intro">
            <h1 id="onboarding-title" ref={heading} tabIndex={-1}><span>小店参谋</span><span>看懂生意变化</span></h1>
            <p className="onboarding-lede">你的 AI 经营助手，用订单数据查找变化原因，给出下一步建议。</p>
            <a className="onboarding-button onboarding-button-primary" href={storeSetupHash}>下一步 <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" /></a>
          </section>
        )}
      </main>
    </div>
  );
}
