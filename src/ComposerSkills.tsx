import { ArrowLeft, BookOpen, Check, Settings2, Trash2, Upload } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { SkillInfo, UpdatePi } from './piApi';
import { skillArchiveLimits, skillArchiveType } from './skillPackage';
import { useAnchoredPopover } from './useAnchoredPopover';

export function ComposerSkills({ skills, selected, onSelect, updatePi, disabled, modelEnabled }: {
  skills: SkillInfo[];
  selected: string;
  onSelect: (name: string) => void;
  updatePi: UpdatePi;
  disabled: boolean;
  modelEnabled: boolean;
}) {
  const id = useId();
  const { trigger, panel, positionPanel } = useAnchoredPopover();
  const filePicker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const manageButton = useRef<HTMLButtonElement>(null);
  const [managing, setManaging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function changeSkill(change: { file: File } | { name: string }) {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if ('file' in change) {
        const { file } = change;
        if (!/\.zip$/i.test(file.name)) throw new Error('请选择 ZIP 技能压缩包。');
        if (!file.size || file.size > skillArchiveLimits.bytes) throw new Error('请选择 20 MB 以内的非空 ZIP 压缩包。');
        await updatePi('skill', file);
        setNotice('技能已导入，可返回列表选择。');
      } else {
        await updatePi('delete-skill', { name: change.name });
        if (change.name === selected) onSelect('');
        setNotice('技能已移除。');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '技能更新失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  function showManagement(show: boolean) {
    setManaging(show);
    setError('');
    setNotice('');
    requestAnimationFrame(() => (show ? heading.current : manageButton.current)?.focus({ preventScroll: true }));
  }

  function picked(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (file) void changeSkill({ file });
  }

  function selectSkill(name: string) {
    onSelect(name);
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <button ref={trigger} type="button" className="text-button composer-skill-trigger" popoverTarget={id} data-selected={Boolean(selected)}
        title={selected || '选择和管理技能'} aria-label={selected ? `技能，已选择 ${selected}` : '技能'}>
        <BookOpen size={16} aria-hidden="true" /><span>技能</span>
      </button>
      <div ref={panel} id={id} popover="auto" className="composer-popover composer-skill-panel" role="group" aria-labelledby={`${id}-heading`}
        data-managing={managing} onBeforeToggle={(event) => { if (event.newState === 'open') positionPanel(); }}>
        {managing ? <>
          <div className="composer-skill-heading skill-management-heading">
            <button type="button" className="text-button button-icon" aria-label="返回技能选择" onClick={() => showManagement(false)}><ArrowLeft size={17} aria-hidden="true" /></button>
            <h3 id={`${id}-heading`} ref={heading} tabIndex={-1}>管理技能</h3>
          </div>
          <div className="skill-management-actions">
            <button type="button" className="button button-primary" disabled={disabled || busy} onClick={() => filePicker.current?.click()}><Upload size={16} aria-hidden="true" />上传技能压缩包</button>
            <input ref={filePicker} type="file" hidden accept={`.zip,${skillArchiveType}`} onChange={(event) => picked(event.currentTarget)} />
          </div>
          <p className="form-caption">上传含 SKILL.md 的 ZIP，每包一个技能。系统会自动解压并加载，同名技能会更新。</p>
          {disabled && <p className="form-caption">对话结束后可更新技能。</p>}
          {busy && <p role="status" className="form-caption">正在更新技能…</p>}
          {error && <p role="alert" className="form-error">{error}</p>}
          {notice && <p role="status" className="form-caption">{notice}</p>}
          {skills.length > 0 && <ul className="composer-skill-list skill-management-list" aria-label="已导入的技能">
            {skills.map((skill) => <li key={skill.name}>
              <div className="skill-management-details"><strong>{skill.name}</strong><p className="form-caption">{skill.description}</p></div>
              <button type="button" className="text-button button-icon composer-remove-skill" aria-label={`移除 ${skill.name}`} title={`移除 ${skill.name}`}
                disabled={disabled || busy} onClick={() => void changeSkill({ name: skill.name })}><Trash2 size={15} aria-hidden="true" /></button>
            </li>)}
          </ul>}
        </> : <>
          <div className="composer-skill-heading">
            <h3 id={`${id}-heading`}>分析技能</h3>
            <button ref={manageButton} type="button" className="text-button composer-manage-skills" onClick={() => showManagement(true)}>
              <Settings2 size={15} aria-hidden="true" />管理技能
            </button>
          </div>
          {skills.length > 0 ? (
            <ul className="composer-skill-list">
              <li>
                <button type="button" className="text-button composer-skill-option" aria-pressed={!selected} disabled={disabled || busy} onClick={() => selectSkill('')}>
                  不使用技能{!selected && <Check size={15} aria-hidden="true" />}
                </button>
              </li>
              {skills.map((skill) => (
                <li key={skill.name}>
                  <button type="button" className="text-button composer-skill-option" title={skill.description} aria-pressed={selected === skill.name}
                    disabled={disabled || busy} onClick={() => selectSkill(skill.name)}>
                    <span>{skill.name}</span>{selected === skill.name && <Check size={15} aria-hidden="true" />}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="form-caption">导入后的技能会显示在这里。</p>}
          {!modelEnabled && <p className="form-caption">启用模型后可在分析中使用技能。</p>}
        </>}
      </div>
    </>
  );
}
