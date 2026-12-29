import { ru } from '@motoservice/i18n';
import { Alert, AlertDescription, AlertTitle } from '@motoservice/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet } from '@tanstack/react-router';
import { ServerUnreachableError } from '../api/client.ts';
import { metaQuery } from '../api/meta.ts';

export function RootLayout() {
  const meta = useQuery(metaQuery);
  const unreachable = meta.error instanceof ServerUnreachableError;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center px-4">
          <Link to="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <span aria-hidden="true" className="size-2.5 rounded-full bg-primary" />
            {ru.app.brand}
          </Link>
        </div>
      </header>
      {unreachable && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-4">
          <Alert variant="destructive">
            <AlertTitle>{ru.app.connection.lost}</AlertTitle>
            <AlertDescription>{ru.app.connection.lostHint}</AlertDescription>
          </Alert>
        </div>
      )}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
