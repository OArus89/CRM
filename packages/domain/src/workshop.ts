/**
 * The workshop's print details (docs/modules/work-orders.md, decision 9): free text, such as its
 * address, phone and legal details, which the printed documents carry under its name.
 */

/** The most characters the print details may have. */
export const PRINT_DETAILS_MAX_LENGTH = 1000;

/** The most lines the print details may take. */
export const PRINT_DETAILS_MAX_LINES = 10;

/**
 * TEXT with each line break written as \n, as the workshop keeps its print details: \r\n, which
 * Windows writes, and a lone \r each end one line, so they count, and compare, as the one
 * character they print as.
 */
export function normalizeLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * How many lines TEXT takes, leaving out the blank lines it starts or ends with, which print as
 * nothing: `a\r\nb\n` takes 2, and a blank text 0.
 */
export function lineCount(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\r\n|\r|\n/).length;
}
