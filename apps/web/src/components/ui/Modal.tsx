import { type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]';

const isRadio = (element: HTMLElement): element is HTMLInputElement =>
  element instanceof HTMLInputElement && element.type === 'radio';

/** Where Tab stops in the dialog. A radio group is one stop, its checked radio. A negative
 * `tabIndex` or an element hidden by CSS is no stop: the browser skips it. */
function tabStops(dialog: HTMLElement): HTMLElement[] {
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.tabIndex >= 0 && el.checkVisibility({ visibilityProperty: true }),
  );
  const checkedGroups = focusable.filter(isRadio).flatMap((r) => (r.checked ? [r.name] : []));
  return focusable.filter((el) => !isRadio(el) || el.checked || !checkedGroups.includes(el.name));
}

/** A modal dialog with a focus trap, Escape and a backdrop that close it (ADR-0013);
 * its content is built from the `Dialog` parts. It renders into `document.body`: a parent
 * with a `backdrop-filter` (the top bar's `backdrop-blur-sm`) or a `transform` would
 * otherwise be the box a `fixed` child is placed in, and its `z-20` stacking would hold
 * the modal under the sidebar. */
export function Modal({
  onClose,
  labelledBy,
  maxWidthClassName = 'max-w-sm',
  initialFocus,
  returnFocus,
  children,
}: {
  onClose: () => void;
  /** id of the element (usually an <h2>) that names this dialog, for aria-labelledby. */
  labelledBy?: string;
  maxWidthClassName?: string;
  /** Focused on open instead of the dialog itself (its ref is set when the effect runs). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Focused on close instead of the opener, when the ref is set: the opener is about to go. */
  returnFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Held in a ref so a parent's inline `onClose` does not re-run the effect, which would
  // restore focus to the opener and re-focus the dialog on every parent render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialFocusRef = useRef(initialFocus);
  initialFocusRef.current = initialFocus;
  const returnFocusRef = useRef(returnFocus);
  returnFocusRef.current = returnFocus;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    (initialFocusRef.current?.current ?? dialog)?.focus();

    // Lock background scroll while the modal is open.
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialog) return;
      const focusable = tabStops(dialog);
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      // The dialog itself has the focus on open (no `initialFocus`); it is before `first`.
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
      (returnFocusRef.current?.current ?? previouslyFocused)?.focus?.();
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* A real <button> so the click-to-close backdrop carries keyboard semantics for
          free; kept out of the tab order (Esc and the explicit buttons close it). */}
      <button
        type="button"
        aria-label="Close dialog"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-scrim backdrop-blur-sm"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className={`relative w-full ${maxWidthClassName} rounded-xl border border-border bg-surface p-5 shadow-pop focus:outline-none`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
