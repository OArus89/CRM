/**
 * The workshop's print details (docs/modules/work-orders.md, decision 9): free text, such as its
 * address, phone and legal details, which the printed documents carry under its name.
 */

/** The most characters the print details may have. */
export const PRINT_DETAILS_MAX_LENGTH = 1000;

/** The most lines the print details may take. */
export const PRINT_DETAILS_MAX_LINES = 10;

/**
 * How many lines TEXT takes, leaving out the blank lines it starts or ends with, which print as
 * nothing: `a\r\nb\n` takes 2, and a blank text 0.
 */
export function lineCount(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\r\n|\r|\n/).length;
}
