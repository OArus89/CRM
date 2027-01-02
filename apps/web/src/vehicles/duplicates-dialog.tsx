import type { VehicleDuplicate } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Button, buttonClasses, Dialog } from '@motoservice/ui';
import { Link } from '@tanstack/react-router';
import { useRef } from 'react';

/**
 * What the duplicate VIN check found: the matches, or null when they can't be listed, such as for
 * a user without vehicles.read, whom only the save's own check warns.
 */
export interface FoundDuplicates {
  readonly matches: readonly VehicleDuplicate[] | null;
}

/**
 * The vehicles with the VIN of the one being saved (docs/modules/vehicles.md, Duplicate VIN):
 * each with its client, which the user may open, and saving anyway, since a duplicate VIN is a
 * warning, not an error.
 */
export function DuplicatesDialog({
  found,
  saving,
  onSaveAnyway,
  onBack,
}: {
  readonly found: FoundDuplicates | null;
  readonly saving: boolean;
  readonly onSaveAnyway: () => void;
  readonly onBack: () => void;
}) {
  const text = ru.app.vehicles.duplicates;
  // Back to the form, which keeps what was typed: Enter pressed again opens no card.
  const back = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={found !== null} label={text.heading} initialFocus={back}>
      {found !== null && (
        <div className="space-y-4 p-6">
          <h2 className="text-lg font-semibold">{text.heading}</h2>
          {found.matches === null ? (
            <p className="text-sm text-muted-foreground">{text.noList}</p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{text.intro}</p>
              <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                {found.matches.map((match) => (
                  <li key={match.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="font-medium break-words">{match.title}</p>
                      <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                        {match.vin !== null && (
                          <span className="font-mono break-all">{match.vin}</span>
                        )}
                        {match.clientName !== null && (
                          <span className="break-words">{match.clientName}</span>
                        )}
                        {match.archived && <span>{text.archived}</span>}
                      </p>
                    </div>
                    {saving ? (
                      // The save's answer would open the new vehicle's card over this one.
                      <span
                        aria-disabled="true"
                        className={buttonClasses('outline', 'pointer-events-none opacity-50')}
                      >
                        {text.open}
                      </span>
                    ) : (
                      <Link
                        to="/vehicles/$vehicleId"
                        params={{ vehicleId: match.id }}
                        className={buttonClasses('outline')}
                      >
                        {text.open}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button ref={back} variant="outline" disabled={saving} onClick={onBack}>
              {text.back}
            </Button>
            <Button disabled={saving} onClick={onSaveAnyway}>
              {saving ? ru.app.vehicles.form.saving : text.saveAnyway}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
