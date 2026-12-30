import { describe, expect, it } from 'vitest';
import { typedCode } from './typed-code.ts';

describe('typedCode', () => {
  it('shows a code in capitals and in its groups, as it is typed', () => {
    expect(typedCode('7kq4', 3)).toBe('7KQ4');
    expect(typedCode('7kq4m', 3)).toBe('7KQ4-M');
    expect(typedCode('7KQ4-M2XD-9H3B', 3)).toBe('7KQ4-M2XD-9H3B');
    expect(typedCode(' 7KQ4 m2xd 9h3b ', 3)).toBe('7KQ4-M2XD-9H3B');
  });

  it('reads letters typed with the Russian layout on as the Latin letters of their keys', () => {
    // 7, then the Cyrillic letters on the K and Q keys, 4; the letters on M, X and D in capitals.
    expect(typedCode('7\u043b\u04394\u042c2\u0427\u0412', 3)).toBe('7KQ4-M2XD');
  });

  it('drops what no code holds, and cuts the code at its length', () => {
    expect(typedCode('7KQ4!M2XD?9H3B', 3)).toBe('7KQ4-M2XD-9H3B');
    expect(typedCode('7KQ4M2XD9H3B0000', 3)).toBe('7KQ4-M2XD-9H3B');
    expect(typedCode('UUUU', 3)).toBe('');
  });

  it('takes I and L for 1, and O for 0', () => {
    expect(typedCode('oil', 3)).toBe('011');
  });
});
