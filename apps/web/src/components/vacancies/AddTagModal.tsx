import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { DialogActions, DialogHead, DialogTitle } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, Label } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { RoundSkeleton } from '@/components/ui/TableCells';
import { CHIP_TONE } from '@/lib/tags/constants';
import { type TagRef, type TagTone, tagKey } from '@/lib/tags/types';
import { useCreateTag, useTags } from '@/lib/tags/useTags';
import { TagToneField } from './TagToneField';

/** Why no tag is offered: there are none yet, the typed one is on the vacancy, or no such name. */
function noMatchText(key: string, exact: TagRef | undefined): string {
  if (key === '') return 'No tags to add yet. Type a name to create one.';
  if (exact) return `“${exact.name}” is already on this vacancy.`;
  return 'No tag has this name yet.';
}

/** The tags to pick from: loading, the error, the matches, or why there are none. */
function TagChoices({
  tags,
  matches,
  empty,
  disabled,
  onPick,
}: {
  tags: ReturnType<typeof useTags>;
  matches: readonly TagRef[] | undefined;
  empty: string;
  disabled: boolean;
  onPick: (tag: TagRef) => void;
}) {
  if (tags.isPending) {
    return (
      <>
        <span className="sr-only">Loading tags…</span>
        <div aria-hidden className="mt-4 flex flex-wrap gap-2">
          {Array.from({ length: 3 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
            <div key={i} data-testid="skeleton-row">
              <RoundSkeleton className="h-7.5 w-20" />
            </div>
          ))}
        </div>
      </>
    );
  }
  if (tags.error) return <EmptyState>Failed to load tags: {tags.error.message}</EmptyState>;
  if (!matches?.length) return <EmptyState>{empty}</EmptyState>;
  return (
    <ul aria-label="Matching tags" className="mt-4 flex flex-wrap gap-2">
      {matches.map((tag) => (
        <li key={tag.id} className="max-w-full">
          <Button variant="ghost" disabled={disabled} onClick={() => onPick(tag)}>
            <Chip color={CHIP_TONE[tag.tone]}>{tag.name}</Chip>
          </Button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Picks a tag for a vacancy, or creates one with a tone. The caller owns the write, a row's
 * optimistic one or the vacancy page's, and mounts this at page level: inside a virtual row
 * it would disappear on scroll. `assigned` are the vacancy's tags, which it does not offer.
 */
export function AddTagModal({
  assigned,
  onAdd,
  onClose,
}: {
  assigned: readonly TagRef[];
  onAdd: (tag: TagRef) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const nameId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [tone, setTone] = useState<TagTone>('GREY');
  const tags = useTags();
  const create = useCreateTag();

  const key = tagKey(text);
  const isAssigned = (tag: TagRef) => assigned.some(({ id }) => id === tag.id);
  const exact = tags.data?.find((tag) => tagKey(tag.name) === key);
  const matches = tags.data?.filter((tag) => !isAssigned(tag) && tagKey(tag.name).includes(key));
  // Only once the list has answered, or a taken name would be offered as new.
  const canCreate = tags.isSuccess && key !== '' && !exact;

  function pick(tag: TagRef) {
    onAdd(tag);
    onClose();
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (create.isPending) return;
    if (canCreate) create.mutate({ name: text, tone }, { onSuccess: pick });
    else if (exact && !isAssigned(exact)) pick(exact);
  }

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-md"
      initialFocus={nameRef}
    >
      <form onSubmit={handleSubmit}>
        <DialogHead>
          <DialogTitle id={titleId}>Add a tag</DialogTitle>
        </DialogHead>

        <div className="mt-4">
          <Label htmlFor={nameId}>Tag name</Label>
          <Input
            ref={nameRef}
            id={nameId}
            type="text"
            autoComplete="off"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              create.reset();
            }}
            placeholder="Find a tag or name a new one"
          />
        </div>

        <TagChoices
          tags={tags}
          matches={matches}
          empty={noMatchText(key, exact)}
          disabled={create.isPending}
          onPick={pick}
        />

        {canCreate && <TagToneField value={tone} onChange={setTone} />}

        {create.error && (
          <p role="alert" className="mt-2 text-small text-bad-ink">
            {create.error.message}
          </p>
        )}

        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          {canCreate && (
            <Button type="submit" variant="primary" disabled={create.isPending}>
              {create.isPending ? 'Creating…' : `Create “${text.trim()}”`}
            </Button>
          )}
        </DialogActions>
      </form>
    </Modal>
  );
}
