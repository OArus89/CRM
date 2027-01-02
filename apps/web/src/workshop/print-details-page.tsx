import type { WorkshopSettings } from '@motoservice/contracts';
import { PRINT_DETAILS_MAX_LENGTH, PRINT_DETAILS_MAX_LINES } from '@motoservice/domain';
import { fill, formatInteger, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Textarea } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { isRefusal, isTransient, ServerUnreachableError } from '../api/client.ts';
import {
  printDetailsSaved,
  updateWorkshopSettings,
  workshopSettingsQuery,
} from '../api/workshop.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { useFirstInvalidFocus } from '../forms/use-first-invalid-focus.ts';
import { useFocusKept } from '../forms/use-focus-kept.ts';
import { fitsLimits, holds, printDetailsOf, textOf, updateRequest } from './print-details.ts';

const text = ru.app.printDetails;

/** What the form says of print details over the limits, which it names. */
const TOO_LONG = fill(text.tooLong, {
  length: formatInteger(PRINT_DETAILS_MAX_LENGTH),
  lines: PRINT_DETAILS_MAX_LINES,
});

/**
 * Settings → the print details (docs/modules/work-orders.md, Web; decision 9): the free text,
 * such as the address, phone and tax number, that the printed documents carry under the
 * workshop's name. The server allows it only with workshop.edit, which of the presets only the
 * owner holds.
 */
export function PrintDetailsPage() {
  const { session } = useSignedIn();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <div className="max-w-3xl space-y-4">
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight outline-none"
      >
        {text.heading}
      </h1>
      {session.permissions.includes('workshop.edit') ? (
        <PrintDetails heading={heading} />
      ) : (
        <p className="text-sm text-muted-foreground">{text.noPermission}</p>
      )}
    </div>
  );
}

/**
 * What the page shows: the settings as this visit read them, or as a save left them; and the
 * generation of the form, which each read again starts afresh.
 */
interface Shown {
  readonly settings: WorkshopSettings;
  readonly generation: number;
}

function PrintDetails({ heading }: { readonly heading: RefObject<HTMLHeadingElement | null> }) {
  const queryClient = useQueryClient();
  // Read as the page opens, even with the settings in the cache from an earlier visit; then only
  // when the page asks, since a read by itself would move the ground under the form.
  const settings = useQuery({
    ...workshopSettingsQuery(),
    refetchOnMount: 'always',
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [shown, setShown] = useState<Shown | null>(null);

  // The page starts from the first read of this visit that succeeds, never from what an earlier
  // visit left in the cache; after that, only what the page does itself moves it.
  if (shown === null && settings.isFetchedAfterMount && settings.isSuccess) {
    setShown({ settings: settings.data, generation: 0 });
  }

  if (shown === null) {
    // Only this visit's read counts: the cache may hold an earlier one's failure, or its copy.
    if (settings.isError && settings.isFetchedAfterMount) {
      // The permission may have been taken away since the session was read.
      if (isRefusal(settings.error, 'FORBIDDEN')) {
        return <p className="text-sm text-muted-foreground">{text.noPermission}</p>;
      }
      return (
        <Alert variant="destructive" className="max-w-xl space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void settings.refetch()}>
            {text.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }

  return (
    <PrintDetailsForm
      key={shown.generation}
      settings={shown.settings}
      onSaved={(saved) => {
        queryClient.setQueryData(workshopSettingsQuery().queryKey, saved);
        void printDetailsSaved(queryClient, saved.printDetails);
        // The form has started over from them by itself, in place.
        setShown((previous) => previous && { ...previous, settings: saved });
      }}
      onReload={async () => {
        const reread = await settings.refetch();
        if (!reread.isSuccess) return false;
        setShown((previous) => ({
          settings: reread.data,
          generation: (previous?.generation ?? 0) + 1,
        }));
        // The button that had the focus goes with the alert it was in: the heading takes it.
        heading.current?.focus();
        return true;
      }}
    />
  );
}

/**
 * One try at saving PRINT_DETAILS. The same input again, even typed anew, is a retry of it, and
 * other input is another try (docs/modules/work-orders.md, Web).
 */
interface Attempt {
  /** The print details the try sends, as the server keeps them: null for none. */
  readonly printDetails: string | null;
  /**
   * A save got no answer, or a server error that a proxy may give after the server saved, so it
   * may have gone through: a retry that then meets CONFLICT takes the workshop, read again, for
   * its own save, if it holds the change.
   */
  readonly uncertain: boolean;
}

type Failure = 'unreachable' | 'failed' | 'conflict' | 'forbidden';

function failureOf(error: unknown): Failure {
  if (error instanceof ServerUnreachableError) return 'unreachable';
  if (isRefusal(error, 'CONFLICT')) return 'conflict';
  if (isRefusal(error, 'FORBIDDEN')) return 'forbidden';
  return 'failed';
}

/**
 * The form that changes the print details, from SETTINGS as the page read them. It shows success
 * only once the server has saved, and a failure keeps what was typed (spec §15 case 11).
 */
function PrintDetailsForm({
  settings,
  onSaved,
  onReload,
}: {
  readonly settings: WorkshopSettings;
  /** The server saved: the form then starts over from what it saved, in place, saying so. */
  readonly onSaved: (settings: WorkshopSettings) => void;
  /**
   * Reads the settings again and starts the form over from them, after someone else changed
   * them: false when they couldn't be read, and the form stays as it is.
   */
  readonly onReload: () => Promise<boolean>;
}) {
  const queryClient = useQueryClient();
  // What the form started from, and the version it saves against: settings read again meanwhile
  // never move them, so that someone else's change answers CONFLICT. Only the form's own save
  // does, with what the server saved.
  const [base, setBase] = useState(settings);
  const [value, setValue] = useState(() => textOf(settings.printDetails));
  const [checked, setChecked] = useState(false);
  // The server found the text over its limits, which may be other than this client's: a newer
  // server's. It says so until the text changes.
  const [refused, setRefused] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);
  const [reloading, setReloading] = useState<'no' | 'yes' | 'failed'>('no');
  const attempt = useRef<Attempt | null>(null);
  const [form, focusFirstInvalid] = useFirstInvalidFocus();

  const change = (typed: string) => {
    setSaved(false);
    setRefused(false);
    setValue(typed);
  };

  const save = async ({ printDetails, uncertain }: Attempt): Promise<WorkshopSettings> => {
    // A save that changes nothing is sent all the same, as the version alone: only the server can
    // tell that the workshop is still as the form started from it, and not changed meanwhile,
    // perhaps by a save of this form whose answer was lost.
    const request = updateRequest(base, printDetails);
    try {
      return await updateWorkshopSettings(request);
    } catch (error) {
      // A retry after a lost answer: if the first try saved, the version moved on, and the
      // workshop as it is now holds the change, the user's own rather than someone else's. A save
      // that changes nothing never moves the version, so a CONFLICT it meets is someone else's:
      // it says so as it is, with nothing to read again, which holds would refuse anyway.
      if (uncertain && request.printDetails !== undefined && isRefusal(error, 'CONFLICT')) {
        const now = await queryClient.fetchQuery({ ...workshopSettingsQuery(), staleTime: 0 });
        if (holds(now, request)) return now;
      }
      throw error;
    }
  };

  const saving = useMutation({
    mutationFn: async (printDetails: string | null): Promise<WorkshopSettings> => {
      const previous = attempt.current;
      const current =
        previous !== null && previous.printDetails === printDetails
          ? previous
          : { printDetails, uncertain: false };
      attempt.current = current;
      try {
        return await save(current);
      } catch (error) {
        // The field can't change while it saves, so this is still the attempt of the input.
        if (isTransient(error)) attempt.current = { ...current, uncertain: true };
        throw error;
      }
    },
    onMutate: () => {
      setFailure(null);
      setRefused(false);
      setReloading('no');
    },
    onSuccess: (savedSettings) => {
      // The form starts over from what the server saved, in place rather than as a new form: the
      // status line that says so is the one a screen reader listens to already, and the focus
      // stays where it was.
      setBase(savedSettings);
      setValue(textOf(savedSettings.printDetails));
      setChecked(false);
      setSaved(true);
      attempt.current = null;
      onSaved(savedSettings);
    },
    onError: (error) => {
      if (isRefusal(error, 'VALIDATION_FAILED')) {
        setRefused(true);
        focusFirstInvalid();
        return;
      }
      setFailure(failureOf(error));
    },
  });

  // The text stays as it was sent until the server answers.
  const busy = saving.isPending;
  const saveButton = useFocusKept(busy);
  const reloadButton = useFocusKept(reloading === 'yes');
  const tooLong = refused || (checked && !fitsLimits(value));

  const reload = () => {
    setReloading('yes');
    void onReload().then((reloaded) => {
      // Read again, the page starts the form over; else it stays as it is, with what was typed.
      if (!reloaded) setReloading('failed');
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (!fitsLimits(value)) {
      focusFirstInvalid();
      return;
    }
    setSaved(false);
    saving.mutate(printDetailsOf(value));
  };

  const failureText = (shown: Exclude<Failure, 'conflict'>): string => {
    switch (shown) {
      case 'unreachable':
        return text.unreachable;
      case 'forbidden':
        return text.noPermission;
      case 'failed':
        return text.failed;
    }
  };

  return (
    <form ref={form} noValidate onSubmit={submit} className="max-w-xl space-y-4">
      <Field label={text.field} hint={text.hint} error={tooLong ? TOO_LONG : undefined}>
        {(control) => (
          <Textarea
            {...control}
            value={value}
            rows={PRINT_DETAILS_MAX_LINES}
            readOnly={busy}
            onChange={(event) => change(event.target.value)}
          />
        )}
      </Field>
      {failure === 'conflict' ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.conflict}</p>
          {reloading === 'failed' && <p>{text.loadFailed}</p>}
          <Button
            ref={reloadButton}
            variant="outline"
            disabled={reloading === 'yes'}
            onClick={reload}
          >
            {text.reload}
          </Button>
        </Alert>
      ) : (
        failure !== null && <Alert variant="destructive">{failureText(failure)}</Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={saveButton} type="submit" disabled={busy}>
          {busy ? text.saving : text.save}
        </Button>
        {/* Always there, so that screen readers announce the save as it is confirmed. */}
        <p role="status" className="flex items-center gap-2 px-2 text-sm">
          {saved && (
            <>
              <Check aria-hidden="true" className="size-4 shrink-0" />
              {text.saved}
            </>
          )}
        </p>
      </div>
    </form>
  );
}
