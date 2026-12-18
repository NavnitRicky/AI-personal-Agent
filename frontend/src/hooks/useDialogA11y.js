import { useEffect, useRef } from 'react';

// Modal/drawer accessibility (Phase 9): Escape closes, Tab is
// trapped inside, focus moves in on open and returns to the opener
// on close. Attach the returned ref to the dialog container and
// give it role="dialog" aria-modal="true" aria-label="…".
export function useDialogA11y(open, onClose) {
  const ref = useRef(null);
  const openerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    openerRef.current = document.activeElement;
    const node = ref.current;
    const focusables = () =>
      node
        ? [...node.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
            .filter((el) => !el.disabled && el.offsetParent !== null)
        : [];
    const first = focusables()[0];
    if (first) first.focus();
    else if (node) node.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      const opener = openerRef.current;
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, [open, onClose]);

  return ref;
}
