import { describe, expect, it } from 'vitest';
import { lineCount, normalizeLineBreaks } from './workshop.ts';

describe('normalizeLineBreaks', () => {
  it('writes each line break as \\n, whatever ends the line', () => {
    expect(normalizeLineBreaks('Main street 1\r\nPhone\rTax number\nBank')).toBe(
      'Main street 1\nPhone\nTax number\nBank',
    );
    expect(normalizeLineBreaks('\r\n\r\n')).toBe('\n\n');
    // A lone \r ends a line of its own, before \r\n as after \n.
    expect(normalizeLineBreaks('a\r\r\nb\n\rc')).toBe('a\n\nb\n\nc');
    expect(normalizeLineBreaks('Main street 1')).toBe('Main street 1');
  });
});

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
