import type { UpdateWorkshopSettingsRequest, WorkshopSettings } from '@motoservice/contracts';
import {
  lineCount,
  normalizeLineBreaks,
  PRINT_DETAILS_MAX_LENGTH,
  PRINT_DETAILS_MAX_LINES,
} from '@motoservice/domain';

/**
 * The text the field starts from: the print details, or nothing, each line break written as \n,
 * as the field writes it and the server keeps it.
 */
export function textOf(printDetails: string | null): string {
  return printDetails === null ? '' : normalizeLineBreaks(printDetails);
}

/**
 * TEXT, as typed, the way the server keeps it (docs/modules/work-orders.md, Data): each line break
 * as \n, and without the blank lines and spaces around it, which print as nothing; or null for
 * none, and for a text that holds only those.
 */
export function printDetailsOf(text: string): string | null {
  const kept = normalizeLineBreaks(text).trim();
  return kept === '' ? null : kept;
}

/**
 * Whether TEXT, as typed, fits the limits the server checks: at most 1,000 characters on at most
 * 10 lines, counted as the server keeps the text.
 */
export function fitsLimits(text: string): boolean {
  const kept = printDetailsOf(text) ?? '';
  return kept.length <= PRINT_DETAILS_MAX_LENGTH && lineCount(kept) <= PRINT_DETAILS_MAX_LINES;
}

/**
 * The request that saves PRINT_DETAILS, as printDetailsOf leaves the text typed, over BASE, the
 * settings the form started from: with the print details when they change, and otherwise the
 * version alone. Only the server can tell that the workshop is still as the form read it, so a
 * save that changes nothing asks it all the same (docs/modules/work-orders.md, API).
 */
export function updateRequest(
  base: WorkshopSettings,
  printDetails: string | null,
): UpdateWorkshopSettingsRequest {
  return printDetails === printDetailsOf(textOf(base.printDetails))
    ? { version: base.version }
    : { version: base.version, printDetails };
}

/**
 * Whether SETTINGS, as the server has them now, hold the change that REQUEST sends: whether a save
 * of it whose answer was lost went through. A request with the version alone never holds: a save
 * that changes nothing never moves the version, so a CONFLICT it meets is someone else's change.
 */
export function holds(settings: WorkshopSettings, request: UpdateWorkshopSettingsRequest): boolean {
  return (
    request.printDetails !== undefined &&
    printDetailsOf(textOf(settings.printDetails)) === request.printDetails
  );
}
