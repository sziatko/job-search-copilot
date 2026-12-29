import type { HTMLAttributes } from 'react';

/** The parts a dialog's content is made of, inside a `Modal`: a head, the content, the actions,
 * with a line between them that runs to the dialog's sides (`-mx-5` is the `Modal`'s padding).
 * This one holds the title and, under it, a `DialogSub`. */
export function DialogHead(props: HTMLAttributes<HTMLDivElement>) {
  return <div className="-mx-5 border-b border-border px-5 pb-4" {...props} />;
}

/** The title's `id` is what
 * the `Modal`'s `labelledBy` names. */
export function DialogTitle(props: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className="text-heading" {...props} />;
}

/** The line under the title: what the dialog is about. */
export function DialogSub(props: HTMLAttributes<HTMLParagraphElement>) {
  return <p className="mt-1 text-body text-ink-muted" {...props} />;
}

/** The buttons at the bottom, right-aligned — Cancel first, the action last. */
export function DialogActions(props: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className="-mx-5 mt-5 -mb-5 flex justify-end gap-2 border-t border-border px-5 py-4"
      {...props}
    />
  );
}
