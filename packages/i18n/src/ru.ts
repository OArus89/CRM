/** The Russian message catalog: the only place for UI text (CLAUDE.md, Language rules). */
export const ru = {
  bootstrap: {
    pageTitle: 'MotoService — подключение компьютера',
    heading: 'Подключение к серверу MotoService',
    intro:
      'Этот компьютер ещё не доверяет серверу мастерской. Скачайте сертификат мастерской и установите его, затем откройте MotoService по защищённому адресу.',
    downloadCa: 'Скачать сертификат мастерской',
    fingerprintLabel: 'Отпечаток сертификата (SHA-256)',
    fingerprintHint: 'Он должен совпадать с отпечатком на экране владельца.',
    addressesHeading: 'Адреса MotoService',
  },
} as const;

export type Messages = typeof ru;
