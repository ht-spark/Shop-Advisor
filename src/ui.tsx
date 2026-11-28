import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, Minus } from 'lucide-react';
import { trendLabel } from './orders';

export function Dropdown({ label, buttonLabel, className = '', children }: {
  label: ReactNode;
  buttonLabel?: string;
  className?: string;
  children: (choose: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') close();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard);
    };
  }, [open]);

  return (
    <div ref={root} className={`dropdown ${className}`}>
      <button type="button" className="button button-outline dropdown-trigger" ref={trigger} aria-label={buttonLabel} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <div id={id} className="dropdown-menu" hidden={!open}>{children(close)}</div>
    </div>
  );
}

export function DropdownOption({ label, description, selected, onClick }: {
  label: string; description: string; selected: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className="dropdown-option" aria-pressed={selected} onClick={onClick}>
      <span><strong>{label}</strong><small>{description}</small></span>
      {selected && <Check size={17} aria-hidden="true" />}
    </button>
  );
}

export function Delta({ value, label }: { value: number | null; label?: string }) {
  const direction = value === null || Math.abs(value) < 0.05 ? 'flat' : value < 0 ? 'down' : 'up';
  const Icon = direction === 'down' ? ArrowDownRight : direction === 'up' ? ArrowUpRight : Minus;
  return <span className={`delta delta-${direction}`}><Icon size={14} aria-hidden="true" />{label ?? trendLabel(value)}</span>;
}
