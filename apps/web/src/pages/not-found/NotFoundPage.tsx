import { Link } from '@tanstack/react-router';
import { CenterColumn } from '@/components/ui/CenterColumn';
import { usePageTitle } from '@/lib/pageTitle';

/** An unknown address. Outside the shell, the same with and without a session. */
export function NotFoundPage() {
  usePageTitle('Page not found');

  return (
    <CenterColumn as="main">
      <h1 className="text-heading font-semibold">Page not found</h1>
      <p>There is nothing at this address.</p>
      <Link to="/">Go to the dashboard</Link>
    </CenterColumn>
  );
}
