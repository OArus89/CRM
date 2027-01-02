import type { UpdateWorkshopSettingsRequest, WorkshopSettings } from '@motoservice/contracts';
import { lineCount, PRINT_DETAILS_MAX_LENGTH, PRINT_DETAILS_MAX_LINES } from '@motoservice/domain';

/**
 * The text the field starts from: the print details, or nothing. Each line break is written as
 * the field writes it, \n, so that details another client saved with \r\n don't count as changed
 * before anything is typed.
 */
export function textOf(printDetails: string | null): string {
  return printDetails === null ? '' : printDetails.replace(/\r\n?/g, '\n');
}

/**
 * TEXT, as typed, the way the server keeps it (docs/modules/work-orders.md, Data): without the
 * blank lines and spaces around it, which print as nothing, or null for none, and for a text that
 * holds only those.
 */
export function printDetailsOf(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Whether TEXT, as typed, fits the limits the server checks: at most 1,000 characters on at most
 * 10 lines, once the blank lines and spaces around it are gone.
 */
export function fitsLimits(text: string): boolean {
  return (
    text.trim().length <= PRINT_DETAILS_MAX_LENGTH && lineCount(text) <= PRINT_DETAILS_MAX_LINES
  );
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

/** Whether SETTINGS, as the server has them, hold the change that REQUEST sends. */
export function holds(settings: WorkshopSettings, request: UpdateWorkshopSettingsRequest): boolean {
  return (
    request.printDetails === undefined ||
    printDetailsOf(textOf(settings.printDetails)) === request.printDetails
  );
}
