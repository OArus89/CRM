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
    appIntro:
      'Установите приложение MotoService: откройте эту страницу на телефоне и скачайте приложение. Android попросит разрешить установку из этого источника.',
    appQrHint: 'Камера телефона откроет эту страницу, если навести её на код ниже.',
    downloadApp: 'Скачать приложение',
    appVersionLabel: 'Версия приложения',
    appChecksumLabel: 'Контрольная сумма файла (SHA-256)',
    appChecksumHint:
      'Сверьте её с суммой в MotoService, открытом по защищённому адресу, в разделе «Настройки» → «О программе»: эта страница открыта без защиты, и сумму на ней могли подменить.',
    phoneIntro: 'Откройте на телефоне приложение MotoService и отсканируйте этот код.',
  },
  app: {
    brand: 'MotoService',
    loading: 'Загрузка…',
    connection: {
      lost: 'Нет связи с сервером',
      lostHint: 'Проверьте сеть. Страница переподключится сама.',
    },
    menu: {
      label: 'Разделы',
      open: 'Открыть меню',
      close: 'Закрыть меню',
    },
    /** The menu of spec §4, in its order. */
    sections: {
      home: 'Главная',
      workOrders: 'Заказы',
      calendar: 'Календарь',
      clients: 'Клиенты',
      vehicles: 'Техника',
      inventory: 'Склад',
      sales: 'Продажи',
      storage: 'Хранение',
      finance: 'Финансы',
      reports: 'Отчёты',
      settings: 'Настройки',
    },
    placeholder: 'Этот раздел появится в одном из следующих обновлений.',
    settings: {
      about: 'О программе',
      aboutHint: 'Версии сервера и приложения для телефонов',
    },
    scan: {
      heading: 'Отсканирован код',
      searching: 'Ищем по коду…',
      /** By the kind the server tells; any other kind is shown as a barcode. */
      kinds: {
        workshop_label: 'Этикетка мастерской',
        vin: 'VIN',
        barcode: 'Штрихкод',
      },
      noMatches: 'По этому коду ничего не найдено.',
      unpaired:
        'Этот компьютер не подключён к MotoService. Попросите владельца подключить его, и тогда записи будут находиться по коду.',
      unauthenticated: 'Чтобы найти запись по коду, войдите в MotoService.',
      forbidden: 'У вас нет права искать записи по коду.',
      failed: 'Не удалось найти запись по коду. Попробуйте ещё раз.',
      dismiss: 'Закрыть',
    },
    status: {
      heading: 'Сервер мастерской',
      serverVersion: 'Версия сервера',
      apiVersion: 'Версия API',
      appVersion: 'Приложение для телефонов',
      appChecksum: 'Контрольная сумма приложения (SHA-256)',
      unavailable: 'Не удалось получить данные сервера.',
    },
    notFound: {
      heading: 'Страница не найдена',
      backHome: 'На главную',
    },
  },
} as const;

export type Messages = typeof ru;
