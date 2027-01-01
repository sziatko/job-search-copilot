import { useEffect } from 'react';
import { isDevServer } from './dev-server';

const APP_NAME = 'Job Search Copilot';

/**
 * Names the browser tab: `<title> · Job Search Copilot`. `undefined` is the app's name
 * alone; `null` leaves the tab as it is, because another component names it.
 */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (title === null) return;
    const name = title === undefined ? APP_NAME : `${title} · ${APP_NAME}`;
    // The dev server's mark, as `devTab` in vite.config.ts puts it on index.html.
    document.title = isDevServer() ? `DEV · ${name}` : name;
  }, [title]);
}
