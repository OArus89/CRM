import { describe, expect, it } from 'vitest';
import { hashPassword, hashToken, newToken, verifyPassword } from './secrets.ts';

describe('passwords', () => {
  it('verifies the password a hash was made from, and no other', async () => {
    const stored = await hashPassword('Moto-Cycle-2026');

    expect(await verifyPassword('Moto-Cycle-2026', stored)).toBe(true);
    expect(await verifyPassword('moto-cycle-2026', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('names scrypt and its parameters, with a salt of its own each time', async () => {
    const [first, second] = await Promise.all([hashPassword('same'), hashPassword('same')]);

    expect(first).toMatch(/^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(first).not.toBe(second);
  });

  it('treats the same text in another Unicode form as the same password', async () => {
    // Cyrillic short i as one code point, and as i plus a combining breve.
    const stored = await hashPassword('\u0439');

    expect(await verifyPassword('\u0438\u0306', stored)).toBe(true);
  });

  it('refuses a stored value it cannot read, rather than throwing', async () => {
    for (const stored of ['', 'plain', 'bcrypt$10$abc$def', 'scrypt$32768$8$1$c2FsdA']) {
      expect(await verifyPassword('anything', stored)).toBe(false);
    }
  });
});

describe('tokens', () => {
  it('are 256 random bits, as base64url', () => {
    const tokens = new Set(Array.from({ length: 100 }, newToken));

    expect(tokens.size).toBe(100);
    for (const token of tokens) expect(token).toMatch(/^[\w-]{43}$/);
  });

  it('are kept as their SHA-256', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
