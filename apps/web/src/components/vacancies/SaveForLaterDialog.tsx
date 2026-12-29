import { type FormEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DialogActions, DialogHead, DialogSub, DialogTitle } from '@/components/ui/Dialog';
import { Label, Textarea } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';

/** Save for later, with an optional note on why — saved as a USER comment with the
 * move. A blank one is sent as no comment at all. */
export function SaveForLaterDialog({
  company,
  title,
  onCancel,
  onConfirm,
}: {
  company: string;
  title: string;
  onCancel: () => void;
  onConfirm: (comment: string | undefined) => void;
}) {
  const [comment, setComment] = useState('');
  const commentId = useId();
  const titleId = useId();

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onConfirm(comment.trim() || undefined);
  }

  return (
    <Modal onClose={onCancel} labelledBy={titleId} maxWidthClassName="max-w-md">
      <form onSubmit={handleSubmit}>
        <DialogHead>
          <DialogTitle id={titleId}>Save for later</DialogTitle>
          <DialogSub>
            {title} — {company}
          </DialogSub>
        </DialogHead>

        <div className="mt-4">
          <Label htmlFor={commentId}>Comment</Label>
          <Textarea
            id={commentId}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            placeholder="Why set it aside? (optional)"
          />
        </div>

        <DialogActions>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary">
            Save for later
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}
