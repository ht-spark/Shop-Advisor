import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Clarification } from './piApi';
import { analysisMessageText } from './analysisCopy';

export function ClarificationDialog({ question, open, canSubmit, error, onSubmit, onLater, unavailableMessage = '请先为此任务选择一个可用的分析模型，并确认原订单数据可用。' }: {
  question: Clarification; open: boolean; canSubmit: boolean; error?: string;
  unavailableMessage?: string;
  onSubmit: (answer: string) => void; onLater: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState('');
  const [reply, setReply] = useState('');
  const answer = reply.trim() || selection;

  useEffect(() => {
    const element = dialog.current;
    if (open) element?.showModal();
    return () => element?.close();
  }, [open]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmit && answer) onSubmit(answer);
  }

  return (
    <dialog ref={dialog} className="task-dialog clarification-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-question`}
      onCancel={(event) => { event.preventDefault(); onLater(); }}>
      <form onSubmit={submit}>
        <div className="clarification-heading">
          <h2 id={`${id}-title`}>补充信息</h2>
          <p id={`${id}-question`}>{analysisMessageText(question.question)}</p>
        </div>
        {question.options.length > 0 && <fieldset className="clarification-options">
          <legend className="visually-hidden">选择一个回答</legend>
          {question.options.map(({ label, value }) => <label className="clarification-option" key={value}>
            <input type="radio" name={id} checked={selection === value && !reply.trim()} onChange={() => { setSelection(value); setReply(''); }} />
            <span>{analysisMessageText(label)}</span>
          </label>)}
        </fieldset>}
        <label className="task-dialog-field">
          {question.options.length ? '或填写你的回答' : '填写你的回答'}
          <textarea rows={3} maxLength={500} value={reply} onChange={(event) => { setReply(event.target.value); setSelection(''); }} />
        </label>
        {error && <p className="clarification-error" role="alert">{analysisMessageText(error)}</p>}
        {!canSubmit && <p className="clarification-error" role="status">{unavailableMessage}</p>}
        <div className="task-dialog-actions">
          <button type="button" className="button button-outline" onClick={onLater}>稍后回答</button>
          <button type="submit" className="button button-primary" disabled={!answer || !canSubmit}>提交并继续</button>
        </div>
      </form>
    </dialog>
  );
}
