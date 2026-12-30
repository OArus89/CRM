import { ru } from '@motoservice/i18n';
import { Alert, AlertDescription, AlertTitle, Drawer } from '@motoservice/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet } from '@tanstack/react-router';
import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ServerUnreachableError } from '../api/client.ts';
import { metaQuery } from '../api/meta.ts';
import { UserPanel } from '../auth/user-panel.tsx';
import { ScanResult, useScanResolution } from '../scanner/scan-result.tsx';
import { useScanner } from '../scanner/use-scanner.ts';
import { SectionNav } from './section-nav.tsx';

/** Tailwind's lg breakpoint, from which the menu is a sidebar instead of a drawer. */
const WIDE_SCREEN = '(min-width: 64rem)';

/**
 * The shell around every page (spec §4): the menu as a sidebar on a PC, behind a menu button on a
 * narrow screen, with who is signed in and the sign-out button below it; the banners for a lost connection and
 * for a scan; and the page. None of it is printed, so a page prints its content alone.
 */
export function RootLayout() {
  const meta = useQuery(metaQuery);
  const unreachable = meta.error instanceof ServerUnreachableError;
  const [menuOpen, setMenuOpen] = useState(false);
  const scan = useScanResolution();
  useScanner(scan.resolve);

  // A drawer left open while the window widens would hide itself and keep the page inert.
  useEffect(() => {
    const wide = window.matchMedia(WIDE_SCREEN);
    const close = () => {
      if (wide.matches) setMenuOpen(false);
    };
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, []);

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-6 overflow-y-auto border-r bg-card px-3 py-4 lg:flex print:hidden">
        <Brand />
        <SectionNav />
        <UserPanel className="mt-auto" />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-1 border-b bg-card px-2 lg:hidden print:hidden">
          <button
            type="button"
            aria-label={ru.app.menu.open}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent"
          >
            <Menu aria-hidden="true" className="size-6" />
          </button>
          <Brand />
        </header>
        <div className="mx-auto w-full max-w-6xl space-y-4 px-4 pt-4 empty:hidden print:hidden">
          {unreachable && (
            <Alert variant="destructive">
              <AlertTitle>{ru.app.connection.lost}</AlertTitle>
              <AlertDescription>{ru.app.connection.lostHint}</AlertDescription>
            </Alert>
          )}
          {scan.code !== null && (
            <ScanResult code={scan.code} resolution={scan.resolution} onDismiss={scan.dismiss} />
          )}
        </div>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
          <Outlet />
        </main>
      </div>
      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        label={ru.app.menu.label}
        className="lg:hidden print:hidden"
      >
        <div className="flex h-full flex-col gap-6 overflow-y-auto px-3 py-4">
          <div className="flex items-center justify-between">
            <Brand />
            <button
              type="button"
              aria-label={ru.app.menu.close}
              onClick={() => setMenuOpen(false)}
              className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent"
            >
              <X aria-hidden="true" className="size-5" />
            </button>
          </div>
          <SectionNav onNavigate={() => setMenuOpen(false)} />
          <UserPanel className="mt-auto" />
        </div>
      </Drawer>
    </div>
  );
}

function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2 px-3 text-lg font-semibold tracking-tight">
      <span aria-hidden="true" className="size-2.5 rounded-full bg-primary" />
      {ru.app.brand}
    </Link>
  );
}
