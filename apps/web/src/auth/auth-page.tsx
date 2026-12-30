import { ru } from '@motoservice/i18n';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardHeader,
} from '@motoservice/ui';
import type { ReactNode } from 'react';
import { ServerUnreachableError } from '../api/client.ts';

/**
 * A page of its own before the CRM opens, such as signing in or setting up: the brand, and a card
 * with the page's title and content. It works at 360 px, and nothing of it is printed.
 */
export function AuthPage({
  title,
  unreachable = false,
  children,
}: {
  readonly title: string;
  /** Whether to say that the server can't be reached just now. */
  readonly unreachable?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-8 sm:py-16 print:hidden">
      <p className="mb-6 flex items-center gap-2 text-lg font-semibold tracking-tight">
        <span aria-hidden="true" className="size-2.5 rounded-full bg-primary" />
        {ru.app.brand}
      </p>
      <main className="w-full max-w-md space-y-4">
        {unreachable && (
          <Alert variant="destructive">
            <AlertTitle>{ru.app.connection.lost}</AlertTitle>
            <AlertDescription>{ru.app.connection.lostHint}</AlertDescription>
          </Alert>
        )}
        <Card>
          <CardHeader>
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          </CardHeader>
          <CardContent className="space-y-4">{children}</CardContent>
        </Card>
      </main>
    </div>
  );
}

/** Until the server first answers. */
export function Splash() {
  return (
    <div role="status" className="flex min-h-dvh items-center justify-center text-muted-foreground">
      {ru.app.loading}
    </div>
  );
}

/**
 * The server never answered, or answered with an error: nothing else can be shown yet. The page
 * asks again by itself.
 */
export function ConnectionScreen({ error }: { readonly error: Error }) {
  const lost = error instanceof ServerUnreachableError;
  return (
    <AuthPage title={lost ? ru.app.connection.lost : ru.app.connection.failing}>
      <p className="text-sm text-muted-foreground">
        {lost ? ru.app.connection.lostHint : ru.app.connection.failingHint}
      </p>
    </AuthPage>
  );
}
