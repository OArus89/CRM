import { formatDate, ru } from '@motoservice/i18n';
import { Button, Checkbox } from '@motoservice/ui';
import { Printer } from 'lucide-react';
import { useState } from 'react';
import { AuthPage } from '../auth/auth-page.tsx';

/**
 * A setup that went through, as its answer left it: the recovery code, and what its sheet says,
 * until the PC's session shows that the browser kept the cookies that go with it.
 */
export interface SentSetup {
  readonly recoveryCode: string;
  readonly workshopName: string;
  readonly timezone: string;
  /** When the code was given, for its sheet. */
  readonly at: number;
}

/** A setup whose session works: its recovery code can show, with the owner's login. */
export interface FinishedSetup extends SentSetup {
  readonly login: string;
}

/**
 * The owner's recovery code, shown this once (architecture §10), with a sheet to print. The CRM
 * opens only once the owner says the code is kept.
 */
export function RecoveryCodeScreen({
  setup,
  onDone,
}: {
  readonly setup: FinishedSetup;
  readonly onDone: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const { recovery } = ru.app.setup;
  return (
    <>
      <AuthPage title={recovery.title}>
        <p className="text-sm text-muted-foreground">{recovery.intro}</p>
        <p className="rounded-lg border bg-background px-3 py-5 text-center font-mono text-xl font-semibold tracking-wider break-all sm:text-2xl">
          {setup.recoveryCode}
        </p>
        <Button variant="outline" className="w-full" onClick={() => window.print()}>
          <Printer aria-hidden="true" />
          {recovery.print}
        </Button>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <Checkbox checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          {recovery.saved}
        </label>
        <Button className="w-full" disabled={!saved} onClick={onDone}>
          {recovery.continue}
        </Button>
      </AuthPage>
      <article className="hidden space-y-8 p-8 print:block">
        <h1 className="text-2xl font-semibold">{recovery.sheetTitle}</h1>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="text-muted-foreground">{recovery.sheetWorkshop}</dt>
          <dd>{setup.workshopName}</dd>
          <dt className="text-muted-foreground">{recovery.sheetOwner}</dt>
          <dd>{setup.login}</dd>
          <dt className="text-muted-foreground">{recovery.sheetDate}</dt>
          <dd>{formatDate(setup.at, setup.timezone)}</dd>
        </dl>
        <p className="font-mono text-3xl font-semibold tracking-wider">{setup.recoveryCode}</p>
        <p>{recovery.sheetHint}</p>
      </article>
    </>
  );
}
