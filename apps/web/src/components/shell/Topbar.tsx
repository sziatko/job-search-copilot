import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import { BEHIND_GLOW, Glow } from '@/components/Glow';
import { IconLogOut, IconMenu, IconSearch } from '@/components/icons';
import { IconTextButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { authClient } from '@/lib/auth';
import type { VacancyStatus } from '@/lib/vacancies/types';
import { SearchModal } from './SearchModal';
import { ThemeToggle } from './ThemeToggle';

/** Asks first, then ends the session on the API (the cookie goes with it), drops the cached
 * data, and leaves for /login. */
function SignOutButton() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  async function signOut() {
    setAsking(false);
    // A request that never reaches the API rejects instead of returning an `error`.
    const { error } = await authClient.signOut().catch(() => ({ error: true }));
    if (error) {
      toast.error('Could not sign out. Try again.');
      return;
    }
    queryClient.clear();
    await navigate({ to: '/login' });
  }
  return (
    <>
      <IconTextButton icon={<IconLogOut />} label="Sign out" onClick={() => setAsking(true)} />
      {asking && (
        <ConfirmDialog
          title="Sign out?"
          description="You will need to sign in again."
          confirmLabel="Sign out"
          onConfirm={signOut}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** Search, and the modal it opens. The modal belongs to the path it was opened on: when the
 * path changes it is closed, and coming back to that path does not open it again. */
function SearchButton({ context }: { context: readonly VacancyStatus[] | null }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [openOn, setOpenOn] = useState<string | null>(null);
  if (openOn !== null && openOn !== pathname) setOpenOn(null);
  return (
    <>
      <IconTextButton icon={<IconSearch />} label="Search" onClick={() => setOpenOn(pathname)} />
      {openOn !== null && <SearchModal context={context} onClose={() => setOpenOn(null)} />}
    </>
  );
}

/**
 * `title` is an <h1> rather than a <div> — same rendering (preflight inherits
 * font-size/weight, and its classes set both), but keeps a real page heading for
 * screen readers and for the router test.
 */
export function Topbar({
  title,
  searchContext,
  onOpenMobile,
}: {
  title: string;
  searchContext: readonly VacancyStatus[] | null;
  onOpenMobile: () => void;
}) {
  return (
    <header
      className={`${BEHIND_GLOW} z-20 flex items-center justify-between gap-4 px-7 py-4 transition-[padding] narrow:px-4 compact:pt-2`}
    >
      <Glow />
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="-ml-2 hidden size-8.5 flex-none cursor-pointer items-center justify-center rounded-sm text-ink hover:bg-button narrow:inline-flex"
          onClick={onOpenMobile}
          aria-label="Open navigation"
        >
          <IconMenu />
        </button>
        {/* The title role (17px) on a phone keeps "Application tracker" on one line at 390px. */}
        <h1 className="text-page transition-[font-size] narrow:text-title compact:text-title">
          {title}
        </h1>
      </div>
      {/* The margin is the last button's padding: its word, not its box, ends at the page's edge. */}
      <div className="-mr-2 flex items-center gap-4">
        <SearchButton context={searchContext} />
        <ThemeToggle />
        <SignOutButton />
      </div>
    </header>
  );
}
