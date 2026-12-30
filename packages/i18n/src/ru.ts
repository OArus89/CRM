/** The Russian message catalog: the only place for UI text (CLAUDE.md, Language rules). */
export const ru = {
  bootstrap: {
    pageTitle: 'MotoService — подключение к серверу',
    heading: 'Подключение к серверу MotoService',
    computerHeading: 'Компьютер',
    intro:
      'Этот компьютер ещё не доверяет серверу мастерской. Скачайте сертификат мастерской и установите его, затем откройте MotoService по защищённому адресу.',
    downloadCa: 'Скачать сертификат мастерской',
    fingerprintLabel: 'Отпечаток сертификата (SHA-256)',
    fingerprintHint: 'Он должен совпадать с отпечатком на экране владельца.',
    addressesHeading: 'Адреса MotoService',
    phoneHeading: 'Телефон',
    phoneIntro: 'Откройте на телефоне приложение MotoService и отсканируйте этот код.',
  },
  app: {
    brand: 'MotoService',
    loading: 'Загрузка…',
    connection: {
      lost: 'Нет связи с сервером',
      lostHint: 'Проверьте сеть. Страница переподключится сама.',
    },
    status: {
      heading: 'Сервер мастерской',
      serverVersion: 'Версия сервера',
      apiVersion: 'Версия API',
      unavailable: 'Не удалось получить данные сервера.',
    },
    notFound: {
      heading: 'Страница не найдена',
      backHome: 'На главную',
    },
  },
} as const;

export type Messages = typeof ru;
