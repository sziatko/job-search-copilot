import { useId } from 'react';
import { Button } from '@/components/ui/Button';
import { DialogActions, DialogHead, DialogTitle } from '@/components/ui/Dialog';
import { Modal } from '@/components/ui/Modal';

/** A question before an action: a title, a line, and a cancel and a `danger` button. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  return (
    <Modal onClose={onCancel} labelledBy={titleId}>
      <DialogHead>
        <DialogTitle id={titleId}>{title}</DialogTitle>
      </DialogHead>
      <p className="mt-4 text-body text-ink-soft">{description}</p>
      <DialogActions>
        <Button onClick={onCancel}>{cancelLabel}</Button>
        <Button variant="danger" onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Modal>
  );
}
