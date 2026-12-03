import { Check, ChevronDown } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useAnchoredPopover } from './useAnchoredPopover';

export type PickerOption<Value extends string> = { value: Value; label: string; description?: string; disabled?: boolean };

export function OptionPicker<Value extends string>({ label, value, options, onChange, variant = 'field', summary, icon, footer, showLabel = true, disabled, error }: {
  label: string;
  value: Value;
  options: readonly PickerOption<Value>[];
  onChange: (value: Value) => void;
  variant?: 'field' | 'model' | 'thinking' | 'store';
  summary?: string;
  icon?: ReactNode;
  footer?: { label: string; icon: ReactNode; onClick: (anchor: HTMLButtonElement) => void };
  showLabel?: boolean;
  disabled?: boolean;
  error?: string;
}) {
  const id = useId();
  const field = variant === 'field';
  const { trigger, panel, positionPanel } = useAnchoredPopover(field || variant === 'store' ? 'start' : 'end', !field);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const displayed = summary ?? options.find((option) => option.value === value)?.label ?? '';

  function focusOption(direction?: 'first' | 'last') {
    const items = list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    if (!items?.length) return;
    const selected = list.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]:not(:disabled)');
    (direction === 'last' ? items[items.length - 1] : direction === 'first' ? items[0] : selected ?? items[0])?.focus();
  }

  function close() {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (!buttons.length || !(event.target instanceof HTMLButtonElement)) return;
    const current = buttons.indexOf(event.target);
    if (current === -1) return;
    const next = key === 'ArrowDown' ? (current + 1) % buttons.length
      : key === 'ArrowUp' ? (current - 1 + buttons.length) % buttons.length
      : key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return (
    <div className={field ? 'field option-picker' : 'option-picker option-picker-' + variant}>
      {field && <span id={id + '-label'} className={showLabel ? undefined : 'visually-hidden'}>{label}</span>}
      <button ref={trigger} type="button" className={'button picker-trigger ' + (field ? 'picker-field' : variant === 'model' ? 'pi-model-label' : variant === 'store' ? 'composer-store-label' : 'composer-thinking-label')}
        popoverTarget={id} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-controls={id + '-options'}
        aria-invalid={error ? true : undefined} aria-describedby={error ? id + '-error' : undefined}
        aria-labelledby={field ? id + '-label ' + id + '-value' : undefined} aria-label={field ? undefined : label + '，当前' + displayed}
        title={field ? displayed : label + '（' + displayed + '）'}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          if (panel.current?.matches(':popover-open')) {
            focusOption(event.key === 'ArrowUp' ? 'last' : 'first');
          } else event.currentTarget.click();
        }}>
        {icon}<span id={id + '-value'} className="picker-value">{displayed}</span><ChevronDown size={14} className="picker-chevron" aria-hidden="true" />
      </button>
      <div ref={panel} id={id} popover="auto" className={'choice-popover choice-popover-' + variant + (variant === 'model' ? ' composer-model-panel' : '')}
        onBeforeToggle={(event) => { if (event.newState === 'open') positionPanel(); }}
        onToggle={(event) => {
          const isOpen = event.newState === 'open';
          setOpen(isOpen);
          if (isOpen) focusOption();
        }}
        onKeyDown={navigate}
        onBlur={(event) => {
          if (!(event.relatedTarget instanceof Node) || event.relatedTarget === trigger.current || event.currentTarget.contains(event.relatedTarget)) return;
          event.currentTarget.hidePopover();
        }}>
        {!field && <div className="choice-popover-heading">{label}</div>}
        <div role="listbox" aria-label={label} id={id + '-options'} className="choice-options" ref={list}>
          {options.map((option) => (
            <button type="button" role="option" key={option.value} aria-selected={option.value === value} disabled={option.disabled} tabIndex={-1}
              className="choice-option" title={option.disabled ? option.description : undefined} data-value={option.value}
              onClick={() => { onChange(option.value); close(); }}>
              <span className="choice-option-text">
                <span>{option.label}</span>
                {option.description && <small>{option.description}</small>}
              </span>
              {option.value === value && <Check size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
        {footer && <div className="choice-popover-footer">
          <button type="button" className="text-button choice-popover-action" aria-haspopup="dialog" onClick={() => {
            close();
            if (trigger.current) footer.onClick(trigger.current);
          }}>{footer.icon}{footer.label}</button>
        </div>}
      </div>
      {error && <small id={id + '-error'} className="picker-error" role="alert">{error}</small>}
    </div>
  );
}
