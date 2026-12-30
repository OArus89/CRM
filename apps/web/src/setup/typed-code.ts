import { CODE_ALPHABET, formatCode } from '@motoservice/domain';

/*
 * The Russian keyboard layout (JCUKEN) puts a Cyrillic letter on each Latin key. A code typed with
 * it still on comes out in those letters, so each is read as the Latin letter of its key.
 */
const RUSSIAN_KEYS =
  '\u0439\u0446\u0443\u043a\u0435\u043d\u0433\u0448\u0449\u0437\u0444\u044b\u0432\u0430\u043f\u0440\u043e\u043b\u0434\u044f\u0447\u0441\u043c\u0438\u0442\u044c';
const LATIN_KEYS = 'qwertyuiopasdfghjklzxcvbnm';

/**
 * TEXT, as typed or pasted into a field for a code of GROUPS groups (packages/domain, codes.ts),
 * as the field shows it: in capitals, in its groups with hyphens, without what no code holds, and
 * cut at its length. I and L become 1, and O becomes 0, as the server reads them anyway.
 */
export function typedCode(text: string, groups: number): string {
  const latin = [...text.toLowerCase()]
    .map((character) => {
      const key = RUSSIAN_KEYS.indexOf(character);
      return key === -1 ? character : LATIN_KEYS.charAt(key);
    })
    .join('')
    .toUpperCase()
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  const kept = [...latin].filter((character) => CODE_ALPHABET.includes(character));
  return formatCode(kept.slice(0, groups * 4).join(''));
}
