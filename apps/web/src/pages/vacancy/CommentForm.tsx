import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Field';

/** A new USER comment. */
export function CommentForm({
  saving,
  error,
  onSubmit,
}: {
  saving: boolean;
  error: string | null;
  onSubmit: (body: string, onDone: () => void) => void;
}) {
  const [body, setBody] = useState('');

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (body.trim() === '' || saving) return;
    onSubmit(body, () => setBody(''));
  }

  return (
    <form
      className="flex flex-col items-end gap-2 border-t border-border px-4 py-3"
      onSubmit={handleSubmit}
    >
      <Textarea
        aria-label="Add a comment"
        placeholder="Add a comment…"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={2}
      />
      {error && <p className="self-start text-small text-bad-ink">{error}</p>}
      <Button type="submit" variant="primary" disabled={saving || body.trim() === ''}>
        {saving ? 'Saving…' : 'Add comment'}
      </Button>
    </form>
  );
}
