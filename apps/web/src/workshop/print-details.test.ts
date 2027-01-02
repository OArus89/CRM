import type { WorkshopSettings } from '@motoservice/contracts';
import { describe, expect, it } from 'vitest';
import { fitsLimits, holds, printDetailsOf, textOf, updateRequest } from './print-details.ts';

/** The workshop's settings as the server sends them, with OVERRIDES. */
function settings(overrides: Partial<WorkshopSettings> = {}): WorkshopSettings {
  return { name: 'Test workshop', printDetails: 'Main street 1\nPhone', version: 4, ...overrides };
}

/** N lines of text, each named by its number. */
const lines = (n: number): string =>
  Array.from({ length: n }, (_, i) => `Line ${i + 1}`).join('\n');

describe('textOf', () => {
  it('starts the field from the print details, or from nothing', () => {
    expect(textOf('Main street 1\nPhone')).toBe('Main street 1\nPhone');
    expect(textOf(null)).toBe('');
  });

  it('writes every line break as the field does', () => {
    expect(textOf('Main street 1\r\nPhone\rTax number\nBank')).toBe(
      'Main street 1\nPhone\nTax number\nBank',
    );
  });
});

describe('printDetailsOf', () => {
  it('keeps the text as typed, without the blank lines and spaces around it', () => {
    expect(printDetailsOf('\n  Main street 1\n\n  Phone \n\n')).toBe('Main street 1\n\n  Phone');
  });

  it('gives null for nothing, and for a text that prints as nothing', () => {
    expect(printDetailsOf('')).toBeNull();
    expect(printDetailsOf(' \n\t\n ')).toBeNull();
  });

  it('writes each line break as \\n, as the server keeps them', () => {
    expect(printDetailsOf('Main street 1\r\nPhone\rTax number\r\n')).toBe(
      'Main street 1\nPhone\nTax number',
    );
  });
});

describe('fitsLimits', () => {
  it('takes 1,000 characters, and 10 lines, with what prints as nothing around them', () => {
    expect(fitsLimits('x'.repeat(1000))).toBe(true);
    expect(fitsLimits(`  ${'x'.repeat(1000)}\n\n`)).toBe(true);
    expect(fitsLimits(lines(10))).toBe(true);
    expect(fitsLimits(`\n\n${lines(10)}\n \n`)).toBe(true);
    expect(fitsLimits('')).toBe(true);
  });

  it('refuses 1,001 characters, and 11 lines, a blank line inside among them', () => {
    expect(fitsLimits('x'.repeat(1001))).toBe(false);
    expect(fitsLimits(lines(11))).toBe(false);
    expect(fitsLimits(`${lines(9)}\n\nLast`)).toBe(false);
  });

  it('counts a line break as one character, as the server does, however it is written', () => {
    const most = `${lines(10)}${'x'.repeat(1000 - lines(10).length)}`;
    expect(fitsLimits(most.replaceAll('\n', '\r\n'))).toBe(true);
    expect(fitsLimits(`${most}x`.replaceAll('\n', '\r\n'))).toBe(false);
  });
});

describe('updateRequest', () => {
  /** The request that saves TEXT, as typed, over SETTINGS. */
  const requestOf = (settingsNow: WorkshopSettings, text: string) =>
    updateRequest(settingsNow, printDetailsOf(text));

  it('sends the print details when they change, as the server keeps them', () => {
    expect(requestOf(settings(), ' Main street 2\nPhone \n')).toEqual({
      version: 4,
      printDetails: 'Main street 2\nPhone',
    });
    expect(requestOf(settings({ printDetails: null }), 'Main street 2')).toEqual({
      version: 4,
      printDetails: 'Main street 2',
    });
  });

  it('clears them with null once nothing that prints is left', () => {
    expect(requestOf(settings(), '  \n ')).toEqual({ version: 4, printDetails: null });
  });

  it('sends the version alone for a text that changes nothing, however it is typed', () => {
    expect(requestOf(settings(), 'Main street 1\nPhone')).toEqual({ version: 4 });
    expect(requestOf(settings(), '\nMain street 1\nPhone  ')).toEqual({ version: 4 });
    expect(requestOf(settings({ printDetails: null }), ' ')).toEqual({ version: 4 });
    // Details with \r\n in them, which the server no longer keeps, as the field shows them.
    const saved = settings({ printDetails: 'Main street 1\r\nPhone' });
    expect(requestOf(saved, textOf(saved.printDetails))).toEqual({ version: 4 });
  });
});

describe('holds', () => {
  it('tells whether the workshop, as the server has it, holds the change sent', () => {
    expect(
      holds(settings({ version: 5 }), { version: 4, printDetails: 'Main street 1\nPhone' }),
    ).toBe(true);
    expect(holds(settings({ printDetails: null }), { version: 4, printDetails: null })).toBe(true);
    expect(holds(settings(), { version: 4, printDetails: 'Main street 2' })).toBe(false);
    expect(holds(settings(), { version: 4, printDetails: null })).toBe(false);
  });

  it('never takes a CONFLICT that a request with the version alone met for its own save', () => {
    // A save that changes nothing never moves the version: whatever the workshop holds, someone
    // else changed it.
    expect(holds(settings({ version: 5 }), { version: 4 })).toBe(false);
    expect(holds(settings({ printDetails: null, version: 5 }), { version: 4 })).toBe(false);
  });
});
