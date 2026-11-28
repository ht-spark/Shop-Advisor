import { useCallback, useEffect, useRef } from 'react';

export function useAnchoredPopover(align: 'start' | 'end' = 'start', preferAbove = true) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const positionPanel = useCallback(() => {
    if (!trigger.current || !panel.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const above = anchor.top - 20;
    const below = window.innerHeight - anchor.bottom - 20;
    const opensAbove = preferAbove ? above >= Math.min(200, below) : below < Math.min(200, above);
    const style = panel.current.style;
    style.setProperty('--composer-anchor-x', `${align === 'end' ? anchor.right : anchor.left}px`);
    style.top = opensAbove ? 'auto' : `${anchor.bottom + 8}px`;
    style.bottom = opensAbove ? `${window.innerHeight - anchor.top + 8}px` : 'auto';
    style.maxHeight = `${Math.max(0, opensAbove ? above : below)}px`;
    style.setProperty('--popover-trigger-width', String(anchor.width) + 'px');
  }, [align, preferAbove]);

  useEffect(() => {
    function reposition(event: Event) {
      const element = panel.current;
      if (!element?.matches(':popover-open') || (event.target instanceof Node && element.contains(event.target))) return;
      positionPanel();
    }
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [positionPanel]);

  return { trigger, panel, positionPanel };
}
