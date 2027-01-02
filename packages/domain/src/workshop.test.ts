import { describe, expect, it } from 'vitest';
import { lineCount } from './workshop.ts';

describe('lineCount', () => {
  it('counts the lines of the print details, whatever ends them', () => {
    expect(lineCount('Main street 1')).toBe(1);
    expect(lineCount('Main street 1\nPhone\r\nTax number\rBank')).toBe(4);
    // A blank line inside prints, so it counts.
    expect(lineCount('Main street 1\n\nPhone')).toBe(3);
  });

  it('leaves out the blank lines at the start and the end, and gives 0 for a blank text', () => {
    expect(lineCount('\n  Main street 1\nPhone\n\n')).toBe(2);
    expect(lineCount('')).toBe(0);
    expect(lineCount(' \n\t\n ')).toBe(0);
  });
});
