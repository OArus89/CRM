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
    fingerprintHint:
      'Сверьте его с отпечатком в MotoService на уже подключённом компьютере, в разделе «Настройки» → «О программе»: эта страница открыта без защиты, и отпечаток на ней могли подменить.',
    addressesHeading: 'Адреса MotoService',
    phoneHeading: 'Телефон',
    appIntro:
      'Установите приложение MotoService: откройте эту страницу на телефоне и скачайте приложение. Android попросит разрешить установку из этого источника.',
    appQrHint:
      'Камера телефона откроет эту страницу, если навести её на QR-код в MotoService на компьютере: «Настройки» → «Устройства» → «Подключить телефон».',
    downloadApp: 'Скачать приложение',
    appVersionLabel: 'Версия приложения',
    appChecksumLabel: 'Контрольная сумма файла (SHA-256)',
    appChecksumHint:
      'Сверьте её с суммой в MotoService, открытом по защищённому адресу, в разделе «Настройки» → «О программе»: эта страница открыта без защиты, и сумму на ней могли подменить.',
    appMissing: 'Приложения для телефона в этой версии сервера пока нет.',
    phoneIntro:
      'Чтобы подключить телефон, попросите владельца открыть в MotoService на компьютере «Настройки» → «Устройства» → «Подключить телефон» и отсканируйте приложением QR-код с экрана.',
  },
  app: {
    brand: 'MotoService',
    loading: 'Загрузка…',
    connection: {
      lost: 'Нет связи с сервером',
      lostHint: 'Проверьте сеть. Страница переподключится сама.',
      failing: 'Сервер сообщил об ошибке',
      failingHint: 'Страница повторит запрос сама через несколько секунд.',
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
      devices: 'Устройства',
      devicesHint: 'Компьютеры и телефоны мастерской: подключение и отключение',
      backups: 'Резервные копии',
      backupsHint: 'Ежедневные копии данных мастерской: состояние, скачивание и восстановление',
      services: 'Прайс-лист',
      servicesHint: 'Услуги мастерской и их цены',
      printDetails: 'Реквизиты для печати',
      printDetailsHint: 'Адрес, телефон и ИНН в шапке печатных документов',
    },
    /**
     * Settings → Backups (architecture §15): the server's backups, one made now, downloads, and
     * restoring one.
     */
    backups: {
      heading: 'Резервные копии',
      schedule:
        'Каждый день после {time} по времени мастерской сервер копирует базу данных, сертификаты и файлы. Хранятся копии за {days}, по одной в день, и за {weeks}, по одной в неделю.',
      days: { one: '{count} день', few: '{count} дня', many: '{count} дней', other: '{count} дня' },
      weeks: {
        one: '{count} неделю',
        few: '{count} недели',
        many: '{count} недель',
        other: '{count} недели',
      },
      noPermission: 'У вас нет права работать с резервными копиями.',
      create: 'Сделать копию сейчас',
      creating: 'Делаем копию…',
      created: 'Копия сделана: {dateTime}.',
      createFailed: {
        noSpace: 'Копия не сделана: на диске сервера не хватает места.',
        checkFailed:
          'Копия не сделана: она не прошла проверку. Возможно, повреждена база данных. Подробности — в журнале сервера.',
        failed: 'Копия не сделана из-за ошибки на сервере. Подробности — в журнале сервера.',
        unreachable:
          'Нет связи с сервером, и неизвестно, сделана ли копия. Когда связь вернётся, обновите список.',
      },
      lastFailure: 'Не удалось сделать копию ({dateTime}): {reason}',
      reasons: {
        noSpace: 'на диске сервера не хватает места.',
        checkFailed: 'она не прошла проверку. Возможно, повреждена база данных.',
        failed: 'ошибка на сервере. Подробности — в журнале сервера.',
      },
      retryAt: 'Сервер попробует снова {dateTime}.',
      listLabel: 'Резервные копии',
      empty: 'Копий пока нет.',
      download: 'Скачать',
      downloadNamed: 'Скачать копию от {dateTime}',
      downloadWarning:
        'В копии все данные мастерской и закрытый ключ её сертификата. Храните скачанный файл там, где его не прочтут посторонние.',
      loadFailed: 'Не удалось загрузить список копий.',
      retry: 'Повторить',
      /** What came of the latest restore, which the server carried out as it started. */
      lastRestore: {
        restored: 'Данные восстановлены {dateTime} из копии от {backup}.',
        restoredUnnamed: 'Данные восстановлены {dateTime}.',
        failed:
          'Не удалось восстановить копию от {backup} ({dateTime}). Данные остались прежними; подробности — в журнале сервера.',
        failedUnnamed:
          'Не удалось восстановить копию ({dateTime}). Данные остались прежними; подробности — в журнале сервера.',
      },
      /** Restoring a backup: asked for here, carried out by the server as it restarts. */
      restore: {
        action: 'Восстановить',
        actionNamed: 'Восстановить копию от {dateTime}',
        heading: 'Восстановить копию от {dateTime}?',
        dataLost:
          'Данные мастерской вернутся к состоянию на {dateTime}. Всё, что изменилось после, пропадёт.',
        signInAgain:
          'Сервер перезапустится, и всем придётся войти заново. Телефоны, подключённые после этой копии, нужно будет подключить снова; компьютеры подключатся сами, когда с них войдут.',
        kept: 'Нынешние данные сервер не удалит, а отложит в папку рядом с копиями.',
        password: 'Ваш пароль',
        cancel: 'Отмена',
        confirm: 'Восстановить',
        confirming: 'Проверяем копию…',
        checking:
          'Сервер распаковывает и проверяет копию. Большую копию он проверяет несколько минут.',
        wrongPassword: 'Неверный пароль.',
        rateLimited: {
          one: 'Слишком много неверных паролей. Попробуйте снова через {count} минуту.',
          few: 'Слишком много неверных паролей. Попробуйте снова через {count} минуты.',
          many: 'Слишком много неверных паролей. Попробуйте снова через {count} минут.',
          other: 'Слишком много неверных паролей. Попробуйте снова через {count} минуты.',
        },
        damaged: 'Копия не прошла проверку: она повреждена. Выберите другую.',
        beforeSetup:
          'Эта копия сделана до настройки сервера, и данных мастерской в ней нет. Выберите другую.',
        tooNew:
          'Эту копию сделала более новая версия MotoService, чем стоит на сервере, и он не может её открыть. Сначала обновите сервер.',
        noSpace:
          'На диске сервера не хватает места, чтобы распаковать копию. Освободите место и попробуйте снова.',
        notFound: 'Этой копии уже нет на сервере. Выберите другую.',
        forbidden: 'У вас нет права восстанавливать копии.',
        refused: 'Сервер не принял запрос. Обновите страницу и попробуйте снова.',
        unavailable: 'Сервер сейчас запускается или останавливается. Попробуйте через минуту.',
        pending:
          'Восстановление копии уже запрошено: сервер перезапускается. Это может занять несколько минут. Когда он вернётся, страница откроется заново.',
        failed:
          'Не удалось запросить восстановление из-за ошибки на сервере. Подробности — в журнале сервера.',
        unreachable:
          'Нет связи с сервером, и неизвестно, принят ли запрос. Когда связь вернётся, обновите страницу.',
        restartingHeading: 'Восстанавливаем копию',
        restarting:
          'Сервер восстанавливает копию от {dateTime} и перезапускается. Это может занять несколько минут. Когда он вернётся, страница откроется заново.',
        slow: 'Сервер возвращается дольше обычного. Проверьте, что он включён, или обновите страницу; подробности — в журнале сервера.',
        reload: 'Обновить страницу',
      },
    },
    /** Settings → Devices: pairing phones, and revoking devices (architecture §7.3–7.5). */
    devices: {
      heading: 'Устройства',
      intro: 'Компьютеры и телефоны, с которых работают в MotoService мастерской.',
      pcHint:
        'Компьютер подключается сам, когда с него входят в MotoService. Телефон подключают здесь, QR-кодом.',
      noPermission: 'У вас нет права управлять устройствами.',
      pairPhone: 'Подключить телефон',
      listLabel: 'Подключённые устройства',
      kinds: { pc: 'Компьютер', phone: 'Телефон' },
      current: 'Это устройство',
      pairedAt: 'Подключено {date}',
      lastSeenAt: 'Последняя работа {dateTime}',
      neverSeen: 'С него ещё не входили',
      revokedAt: 'Отключено {date}',
      revoke: 'Отключить',
      revokeNamed: 'Отключить «{name}»',
      loadFailed: 'Не удалось загрузить список устройств.',
      retry: 'Повторить',
      revokeDialog: {
        heading: 'Отключить устройство?',
        body: 'Все входы на «{name}» закончатся сразу. Компьютер подключится снова, когда с него войдут; телефон — когда снова отсканирует QR-код подключения.',
        confirm: 'Отключить',
        confirming: 'Отключаем…',
        cancel: 'Отмена',
        unreachable:
          'Нет связи с сервером, и неизвестно, отключено ли устройство. Проверьте сеть и попробуйте снова.',
        failed: 'Не удалось отключить устройство. Попробуйте снова.',
      },
      conflict:
        'Устройство изменилось, пока был открыт список. Список обновлён: проверьте его и повторите.',
      /** The owner's QR code that pairs a phone (architecture §7.4). */
      code: {
        phoneHeading: 'Подключение телефона',
        creating: 'Готовим QR-код…',
        phoneApp: 'Установите на телефон приложение MotoService со страницы подключения:',
        phoneScan: 'Откройте приложение и отсканируйте этот QR-код.',
        qrLabel: 'QR-код для подключения телефона',
        phoneUnavailable:
          'У сервера нет адреса в сети мастерской, поэтому телефон подключить нельзя. Проверьте сетевые настройки сервера.',
        expires: 'QR-код действует до {time} и подключает один телефон.',
        newCode: 'Новый QR-код',
        close: 'Закрыть',
        unreachable: 'Нет связи с сервером, QR-код не получен. Проверьте сеть и попробуйте снова.',
        failed: 'Не удалось получить QR-код. Попробуйте снова.',
      },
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
      /** Opens a match, where the page didn't open it by itself, such as over a form. */
      open: 'Открыть',
      /** Offered for a VIN that matches no vehicle: a new one, with that VIN. */
      addVehicle: 'Добавить технику',
      unpaired:
        'Этот компьютер отключили от MotoService. Войдите снова, чтобы найти запись по коду.',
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
      caFingerprint: 'Отпечаток сертификата мастерской (SHA-256)',
      unavailable: 'Не удалось получить данные сервера.',
    },
    /** Settings → About: the licences of the software the web client is made of (#44). */
    licences: {
      heading: 'Лицензии',
      thirdParty: 'Лицензии стороннего программного обеспечения',
      thirdPartyHint: 'Библиотеки, из которых собран веб-интерфейс, и тексты их лицензий.',
    },
    /** Clients (spec §9.2, docs/modules/clients.md): the list, a client's card and the form. */
    clients: {
      heading: 'Клиенты',
      noPermission: 'У вас нет права просматривать клиентов.',
      search: 'Поиск по имени или телефону',
      archive: 'Архив',
      create: 'Новый клиент',
      listLabel: 'Клиенты',
      empty: 'Клиентов пока нет.',
      emptyArchive: 'В архиве никого нет.',
      notFound: 'Никого не нашли.',
      more: 'Показать ещё',
      loadFailed: 'Не удалось загрузить клиентов.',
      /**
       * Above the rows, and by «Показать ещё», when reading them again failed: they stay, and may
       * be out of date.
       */
      refreshFailed: 'Не удалось загрузить список клиентов заново. Возможно, он устарел.',
      retry: 'Повторить',
      organization: 'Организация',
      vehicleCount: {
        one: '{count} единица техники',
        few: '{count} единицы техники',
        many: '{count} единиц техники',
        other: '{count} единицы техники',
      },
      types: { individual: 'Частное лицо', organization: 'Организация' },
      card: {
        back: 'Ко всем клиентам',
        loadFailed: 'Не удалось загрузить карточку клиента.',
        notFound: 'Такого клиента нет.',
        archived: 'Клиент в архиве',
        contacts: 'Другие контакты',
        email: 'Эл. почта',
        address: 'Адрес',
        notes: 'Заметки',
        vehicles: 'Техника',
        addVehicle: 'Добавить технику',
        noVehicles: 'Техники пока нет.',
        vehiclesFailed: 'Не удалось загрузить технику.',
        edit: 'Изменить',
        archive: 'В архив',
        restore: 'Вернуть из архива',
        restoring: 'Возвращаем…',
        restoreFailed: 'Не удалось вернуть клиента из архива. Попробуйте снова.',
        changed:
          'Карточку клиента изменили, пока она была открыта. Проверьте её и повторите действие.',
      },
      form: {
        createHeading: 'Новый клиент',
        editHeading: 'Изменение клиента',
        noCreatePermission: 'У вас нет права добавлять клиентов.',
        noEditPermission: 'У вас нет права изменять клиентов.',
        type: 'Тип',
        name: 'ФИО',
        organizationName: 'Название',
        phone: 'Телефон',
        contacts: 'Другие контакты',
        contactsHint: 'Другие телефоны, мессенджеры, контактное лицо',
        email: 'Эл. почта',
        emailInvalid: 'Адрес почты выглядит неверно: в нём должен быть знак @.',
        address: 'Адрес',
        notes: 'Заметки',
        save: 'Сохранить',
        saving: 'Сохраняем…',
        cancel: 'Отмена',
        unreachable:
          'Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.',
        failed: 'Не удалось сохранить из-за ошибки на сервере. Попробуйте снова.',
        conflict: 'Карточку клиента уже изменили. Загрузите её заново и повторите правку.',
        reload: 'Загрузить заново',
        archived: 'Клиента перенесли в архив. Верните его из архива, чтобы изменить.',
        toCard: 'К карточке клиента',
      },
      duplicates: {
        heading: 'Похоже, такой клиент уже есть',
        intro: 'Проверьте, не этот ли клиент вам нужен:',
        noList: 'Найден клиент с таким же именем или телефоном.',
        archived: 'в архиве',
        open: 'Открыть',
        saveAnyway: 'Всё равно сохранить',
        back: 'Вернуться к форме',
      },
      archiveDialog: {
        heading: 'Перенести клиента в архив?',
        body: 'Он пропадёт из поиска, а история сохранится.',
        confirm: 'В архив',
        confirming: 'Переносим…',
        cancel: 'Отмена',
        unreachable: 'Нет связи с сервером. Попробуйте снова.',
        failed: 'Не удалось перенести клиента в архив. Попробуйте снова.',
      },
    },
    /**
     * Clients' vehicles (spec §9.3, §6, docs/modules/vehicles.md): the list, a vehicle's card with
     * its readings, the form, and the reading dialog.
     */
    vehicles: {
      heading: 'Техника',
      noPermission: 'У вас нет права просматривать технику.',
      search: 'VIN, госномер, марка или модель',
      archive: 'Архив',
      create: 'Добавить технику',
      listLabel: 'Техника',
      empty: 'Техники пока нет.',
      emptyArchive: 'В архиве нет техники.',
      notFound: 'Ничего не нашли.',
      more: 'Показать ещё',
      loadFailed: 'Не удалось загрузить технику.',
      /**
       * Above the rows, and by «Показать ещё», when reading them again failed: they stay, and may
       * be out of date.
       */
      refreshFailed: 'Не удалось загрузить список техники заново. Возможно, он устарел.',
      retry: 'Повторить',
      /** A vehicle's title: its make and model, then its year, such as «Honda CB500X, 2021». */
      titleWithYear: '{title}, {year}',
      /** By category code; a code from a newer server is shown as `other`. */
      categories: {
        motorcycle: 'Мотоцикл',
        scooter: 'Скутер/мопед',
        atv: 'Квадроцикл',
        snowmobile: 'Снегоход',
        other: 'Другое',
      },
      readingTypes: { mileage: 'Пробег', engine_hours: 'Моточасы' },
      /** The units of readings, by code: of mileage in the form, of any reading in the dialog. */
      unitNames: { km: 'км', mi: 'мили', h: 'ч' },
      /** A reading's value in its unit, with a no-break space, as `formatReading` writes it. */
      units: {
        km: '{value}\u00a0км',
        mi: {
          one: '{count}\u00a0миля',
          few: '{count}\u00a0мили',
          many: '{count}\u00a0миль',
          other: '{count}\u00a0мили',
        },
        h: '{value}\u00a0ч',
      },
      engineCcValue: '{value}\u00a0см³',
      card: {
        back: 'Ко всей технике',
        loadFailed: 'Не удалось загрузить карточку техники.',
        notFound: 'Такой техники нет.',
        archived: 'Техника в архиве',
        client: 'Клиент',
        category: 'Категория',
        vin: 'VIN/номер рамы',
        registration: 'Госномер',
        engineCc: 'Объём двигателя',
        color: 'Цвет',
        notes: 'Заметки',
        edit: 'Изменить',
        archive: 'В архив',
        restore: 'Вернуть из архива',
        restoring: 'Возвращаем…',
        restoreFailed: 'Не удалось вернуть технику из архива. Попробуйте снова.',
        changed:
          'Карточку техники изменили, пока она была открыта. Проверьте её и повторите действие.',
      },
      /** Mileage and engine hours on a vehicle's card: the newest of each, and the history. */
      readings: {
        heading: 'Показания',
        /** The newest reading of a type: «Пробег: 12 345 км, 01.12.2026». */
        latest: '{type}: {value}, {date}',
        none: 'Показаний пока нет.',
        add: 'Внести показание',
        history: 'История показаний',
        /** A reading of the history: «Пробег: 12 345 км». */
        entry: '{type}: {value}',
        author: 'Кто внёс: {name}',
        reason: 'Причина: {reason}',
        historyFailed: 'Не удалось загрузить историю показаний.',
      },
      readingDialog: {
        heading: 'Новое показание',
        type: 'Показание',
        /** The value, in the unit the reading takes: «Значение, км». */
        value: 'Значение, {unit}',
        mileageInvalid: 'Введите пробег целым числом.',
        hoursInvalid: 'Введите моточасы числом, не больше одного знака после запятой.',
        tooLarge: 'Слишком большое значение.',
        date: 'Дата',
        dateInFuture: 'Дата показания не может быть позже сегодняшней.',
        dateTooEarly: 'Дата показания не может быть раньше {date}.',
        /** A value below the reading before it; {reading} is that reading, such as «12 345 км». */
        lower: 'Это меньше предыдущего показания ({reading}, {date}). Укажите причину.',
        higher: 'Это больше следующего показания ({reading}, {date}). Укажите причину.',
        /** The server wants a reason the history shown didn't call for: it changed meanwhile. */
        outOfOrder: 'Показание не вписывается в историю. Укажите причину.',
        reason: 'Причина',
        forbidden: 'Нет права вносить такое показание. Обратитесь к владельцу.',
        archived: 'Технику перенесли в архив. Сначала верните её.',
        save: 'Сохранить',
        saving: 'Сохраняем…',
        cancel: 'Отмена',
        unreachable:
          'Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.',
        failed: 'Не удалось сохранить из-за ошибки на сервере. Попробуйте снова.',
      },
      form: {
        createHeading: 'Новая техника',
        editHeading: 'Изменение техники',
        noCreatePermission: 'У вас нет права добавлять технику.',
        noEditPermission: 'У вас нет права изменять технику.',
        client: 'Клиент',
        clientSearch: 'Имя или телефон клиента',
        clientResults: 'Найденные клиенты',
        clientNone: 'Никого не нашли.',
        clientMore: 'Показаны не все: уточните поиск.',
        clientSearchFailed: 'Не удалось найти клиентов. Попробуйте снова.',
        clientChange: 'Выбрать другого',
        clientRequired: 'Выберите клиента.',
        clientNoPermission: 'Чтобы выбрать клиента, нужно право просматривать клиентов.',
        clientHidden: 'Клиент скрыт: нет права просматривать клиентов.',
        clientLoadFailed: 'Не удалось загрузить клиента, для которого добавляется техника.',
        category: 'Категория',
        make: 'Марка',
        model: 'Модель',
        year: 'Год выпуска',
        yearInvalid: 'Год выпуска — от {min} до {max}.',
        vin: 'VIN/номер рамы',
        vinForbiddenLetters: 'В VIN не бывает букв I, O и Q. Проверьте номер.',
        vinCheckDigit:
          'Контрольная цифра VIN не сходится. Для техники не из Северной Америки это нормально.',
        registration: 'Госномер',
        engineCc: 'Объём двигателя, см³',
        engineCcInvalid: 'Объём двигателя — целое число от {min} до {max}.',
        color: 'Цвет',
        mileageUnit: 'Единицы пробега',
        unitReason: 'Причина',
        unitReasonHint: 'Прежние показания останутся в своих единицах.',
        unitForbidden:
          'Нет права менять единицы пробега, когда уже есть показания. Обратитесь к владельцу.',
        notes: 'Заметки',
        save: 'Сохранить',
        saving: 'Сохраняем…',
        cancel: 'Отмена',
        unreachable:
          'Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.',
        failed: 'Не удалось сохранить из-за ошибки на сервере. Попробуйте снова.',
        conflict: 'Карточку техники уже изменили. Загрузите её заново и повторите правку.',
        reload: 'Загрузить заново',
        clientArchived: 'Клиента перенесли в архив. Выберите другого или верните его из архива.',
        clientNotFound: 'Такого клиента нет. Выберите другого.',
        archived: 'Технику перенесли в архив. Верните её из архива, чтобы изменить.',
        toCard: 'К карточке техники',
      },
      duplicates: {
        heading: 'Техника с таким VIN уже есть',
        intro: 'Проверьте, не эта ли техника вам нужна:',
        noList: 'Найдена техника с таким же VIN.',
        archived: 'в архиве',
        open: 'Открыть',
        saveAnyway: 'Всё равно сохранить',
        back: 'Вернуться к форме',
      },
      archiveDialog: {
        heading: 'Перенести технику в архив?',
        body: 'Она пропадёт из поиска, а история сохранится.',
        confirm: 'В архив',
        confirming: 'Переносим…',
        cancel: 'Отмена',
        unreachable: 'Нет связи с сервером. Попробуйте снова.',
        failed: 'Не удалось перенести технику в архив. Попробуйте снова.',
      },
    },
    /**
     * The price list (spec §9.5, docs/modules/services.md), in Settings: the list, a service's
     * page, which is its form, and the archive dialog.
     */
    services: {
      heading: 'Прайс-лист',
      noPermission: 'У вас нет права просматривать прайс-лист.',
      search: 'Поиск по названию или категории',
      categoryFilter: 'Категория',
      allCategories: 'Все категории',
      archive: 'Архив',
      create: 'Новая услуга',
      listLabel: 'Услуги',
      empty: 'Услуг пока нет.',
      emptyArchive: 'В архиве нет услуг.',
      notFound: 'Ничего не нашли.',
      more: 'Показать ещё',
      loadFailed: 'Не удалось загрузить прайс-лист.',
      /**
       * Above the rows, and by «Показать ещё», when reading them again failed: they stay, and may
       * be out of date.
       */
      refreshFailed: 'Не удалось загрузить прайс-лист заново. Возможно, он устарел.',
      retry: 'Повторить',
      /** A price with its unit, kept on one line: «1 500,00 ₽ / ч». */
      priceWithUnit: '{price}\u00a0/\u00a0{unit}',
      /** A price of 0: it is agreed for each order, and entered on its line. */
      priceInOrder: 'цена в заказе',
      /** The units as a price shows them, by code. */
      unitShort: { service: 'усл.', hour: 'ч', piece: 'шт.', set: 'компл.' },
      /** The units as the form names them, by code. */
      unitNames: { service: 'Услуга', hour: 'Час', piece: 'Штука', set: 'Комплект' },
      /** A unit from a newer server, whose code this client doesn't know. */
      unknownUnit: 'ед.',
      card: {
        back: 'К прайс-листу',
        loadFailed: 'Не удалось загрузить услугу.',
        notFound: 'Такой услуги нет.',
        archived: 'Услуга в архиве',
        archive: 'В архив',
        restore: 'Вернуть из архива',
        restoring: 'Возвращаем…',
        restoreFailed: 'Не удалось вернуть услугу из архива. Попробуйте снова.',
        restoreTaken:
          'Не удалось вернуть из архива: в этой категории уже есть действующая услуга с таким названием. Переименуйте её или перенесите в архив.',
        changed: 'Услугу изменили, пока страница была открыта. Проверьте её и повторите действие.',
      },
      form: {
        createHeading: 'Новая услуга',
        noCreatePermission: 'У вас нет права добавлять услуги.',
        noEditPermission: 'У вас нет права изменять услуги.',
        name: 'Название',
        nameTaken: 'Такая услуга уже есть в этой категории.',
        category: 'Категория',
        categoryHint: 'Например: ТО, Двигатель, Шиномонтаж',
        price: 'Цена',
        priceHint: '0 — цену укажут в заказ-наряде',
        priceInvalid: 'Цена — это рубли и копейки, например 1 500,50.',
        priceNegative: 'Цена не может быть меньше нуля.',
        /** {max} is the highest price, in the workshop's currency: «99 999 999,99 ₽». */
        priceTooHigh: 'Цена не может быть больше {max}.',
        unit: 'Единица',
        description: 'Описание',
        save: 'Сохранить',
        saving: 'Сохраняем…',
        cancel: 'Отмена',
        saved: 'Изменения сохранены.',
        unreachable:
          'Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.',
        failed: 'Не удалось сохранить из-за ошибки на сервере. Попробуйте снова.',
        conflict: 'Услугу уже изменили. Загрузите её заново и повторите правку.',
        reload: 'Загрузить заново',
        archived: 'Услуга в архиве. Верните её из архива, чтобы изменить.',
      },
      archiveDialog: {
        heading: 'Перенести услугу в архив?',
        body: 'Её нельзя будет выбрать в заказ-наряде, а прежние заказы не изменятся.',
        confirm: 'В архив',
        confirming: 'Переносим…',
        cancel: 'Отмена',
        unreachable: 'Нет связи с сервером. Попробуйте снова.',
        failed: 'Не удалось перенести услугу в архив. Попробуйте снова.',
      },
    },
    /**
     * Settings → the print details (docs/modules/work-orders.md, Web; decision 9): the text the
     * printed documents carry under the workshop's name, which only the owner changes.
     */
    printDetails: {
      heading: 'Реквизиты для печати',
      noPermission: 'У вас нет права изменять реквизиты для печати.',
      loadFailed: 'Не удалось загрузить реквизиты.',
      retry: 'Повторить',
      field: 'Реквизиты',
      hint: 'Адрес, телефон, ИНН — так, как их печатать в шапке документов',
      /** {length} and {lines} are the limits: «Не больше 1 000 символов и 10 строк.» */
      tooLong: 'Не больше {length} символов и {lines} строк.',
      save: 'Сохранить',
      saving: 'Сохраняем…',
      saved: 'Изменения сохранены.',
      /** In the clients' words: sent again unchanged, the save is a retry, never saved twice. */
      unreachable:
        'Нет связи с сервером: неизвестно, сохранилось ли. Нажмите «Сохранить» ещё раз, ничего не меняя, — копии не будет.',
      failed: 'Не удалось сохранить из-за ошибки на сервере. Попробуйте снова.',
      conflict: 'Реквизиты уже изменили. Загрузите их заново и повторите правку.',
      reload: 'Загрузить заново',
    },
    /**
     * The names of the codes of the permission catalog (packages/domain, permissions.ts), by area,
     * in the order the permission sets list them (docs/modules/users.md, «Наборы прав»). Each
     * module's contracts name the codes it adds: a test fails on a code without a name.
     */
    permissions: {
      areas: {
        workOrders: {
          name: 'Заказ-наряды',
          codes: {
            'work_orders.read': 'Просмотр своих заказ-нарядов',
            'work_orders.read_all': 'Просмотр всех заказ-нарядов',
            'work_orders.create': 'Создание заказ-нарядов и приёмка техники',
            'work_orders.edit': 'Изменение заказ-нарядов и строк, без цен',
            'work_orders.prices': 'Цены и скидки в заказ-нарядах',
            'work_orders.assign': 'Назначение ответственного и исполнителей',
            'work_orders.status': 'Смена статусов заказ-нарядов',
            'work_orders.approve': 'Решение клиента по смете',
            'work_orders.close': 'Закрытие заказ-нарядов',
            'work_orders.cancel': 'Отмена заказ-нарядов',
            'work_orders.comment': 'Комментарии к заказ-нарядам',
          },
        },
        clients: {
          name: 'Клиенты',
          codes: {
            'clients.read': 'Просмотр клиентов',
            'clients.create': 'Добавление клиентов',
            'clients.edit': 'Изменение клиентов',
            'clients.archive': 'Архив клиентов',
          },
        },
        vehicles: {
          name: 'Техника',
          codes: {
            'vehicles.read': 'Просмотр техники',
            'vehicles.create': 'Добавление техники',
            'vehicles.edit': 'Изменение техники, в том числе смена клиента',
            'vehicles.archive': 'Архив техники',
            'readings.create': 'Внесение показаний пробега и моточасов',
            'readings.lower': 'Показания не по порядку и смена единиц пробега',
          },
        },
        services: {
          name: 'Прайс-лист',
          codes: {
            'services.read': 'Просмотр прайс-листа',
            'services.create': 'Добавление услуг',
            'services.edit': 'Изменение услуг и цен',
            'services.archive': 'Архив услуг',
          },
        },
        workshop: {
          name: 'Мастерская',
          codes: {
            'scan.resolve': 'Поиск по отсканированному коду',
            'workshop.edit': 'Реквизиты для печати',
            'audit.read': 'Журнал изменений',
            'devices.manage': 'Подключение и отключение устройств',
            'backups.manage': 'Резервные копии: просмотр, создание и скачивание',
            'backups.restore': 'Восстановление из резервной копии',
            'users.manage': 'Управление сотрудниками',
          },
        },
      },
    },
    notFound: {
      heading: 'Страница не найдена',
      backHome: 'На главную',
    },
    form: {
      required: 'Заполните это поле.',
    },
    /** Signing in and out, which also pairs a PC that isn't paired yet (AUTH-001, §7.3). */
    auth: {
      signIn: {
        heading: 'Вход в MotoService',
        login: 'Логин',
        password: 'Пароль',
        submit: 'Войти',
        submitting: 'Входим…',
        invalid: 'Неверный логин или пароль.',
        rateLimited: {
          one: 'Слишком много попыток входа. Попробуйте снова через {count} минуту.',
          few: 'Слишком много попыток входа. Попробуйте снова через {count} минуты.',
          many: 'Слишком много попыток входа. Попробуйте снова через {count} минут.',
          other: 'Слишком много попыток входа. Попробуйте снова через {count} минуты.',
        },
        unreachable: 'Нет связи с сервером, вход не выполнен. Проверьте сеть и попробуйте снова.',
        failed: 'Не удалось войти. Попробуйте снова.',
        /** On a new server, until its owner finishes the setup (architecture §6, First run). */
        defaultOwner:
          'Сервер ещё не настроен. Войдите с логином admin и паролем admin — затем MotoService попросит задать свой пароль.',
      },
      sessionEnded: {
        heading: 'Сеанс завершён',
        body: 'Войдите снова, чтобы продолжить. Введённое на странице сохранится.',
      },
      signOut: {
        action: 'Выйти',
        pending: 'Выходим…',
        failed: 'Не удалось выйти: нет связи с сервером. Попробуйте снова.',
      },
    },
    /** Finishing the setup: the owner a new server made chooses a password (AUTH-005, architecture §6). */
    setup: {
      heading: 'Настройка MotoService',
      intro:
        'Вы вошли со стандартным паролем. Задайте свой пароль, а заодно проверьте название мастерской, часовой пояс и свои имя и логин.',
      workshop: {
        title: 'Мастерская',
        name: 'Название мастерской',
        timezone: 'Часовой пояс',
        timezoneHint: 'Даты и время в MotoService показываются в этом поясе.',
        /** An entry of the time zone list: its IANA name and its offset from UTC now. */
        zoneOption: '{zone} ({offset})',
      },
      owner: {
        title: 'Владелец',
        intro:
          'Учётная запись владельца мастерской: у неё все права, с неё подключают сотрудников и устройства.',
        displayName: 'Имя',
        login: 'Логин',
        loginHint: 'Буквы, цифры и знаки . _ - @, не длиннее 64 знаков.',
        loginTaken: 'Этот логин уже занят. Выберите другой.',
        password: 'Новый пароль',
        passwordHint: 'Не короче 8 знаков. Стандартный пароль admin больше не подойдёт.',
        passwordAgain: 'Новый пароль ещё раз',
      },
      invalidLogin: 'В логине могут быть только буквы, цифры и знаки . _ - @.',
      passwordTooShort: 'Пароль должен быть не короче 8 знаков.',
      passwordMismatch: 'Пароли не совпадают.',
      submit: 'Сохранить и начать работу',
      submitting: 'Сохраняем…',
      unreachable:
        'Нет связи с сервером. Проверьте сеть и нажмите «Сохранить и начать работу» ещё раз: введённое сохранится.',
      inProgress:
        'Сервер сейчас восстанавливают из резервной копии или настраивают с другого компьютера. Подождите несколько секунд и попробуйте снова.',
      rejected: 'Сервер не принял данные. Проверьте поля и попробуйте снова.',
      failed: 'Не удалось сохранить настройку. Попробуйте снова.',
      /** Restoring a backup in place of the setup, or in safe mode (architecture §15). */
      restore: {
        offer:
          'Этот сервер заменяет прежний? Тогда вместо новой настройки верните данные мастерской из его резервной копии.',
        start: 'Восстановить из резервной копии',
        heading: 'Восстановление из копии',
        intro:
          'Данные мастерской вернутся к состоянию на момент копии, и сервер перезапустится. Затем войдите с логином и паролем из этой копии.',
        safeModeHeading: 'Безопасный режим',
        safeModeIntro:
          'При запуске сервер нашёл свою базу данных повреждённой и не стал её открывать. Пока данные не восстановлены из резервной копии, работать в MotoService нельзя.',
        safeModeKept:
          'Повреждённые данные сервер не удалит, а отложит в папку рядом с копиями. Всё, что изменилось после выбранной копии, пропадёт. Затем войдите с логином и паролем из этой копии.',
        /** On the sign-in page of a server in safe mode. */
        safeModeSignIn:
          'Чтобы восстановить данные из резервной копии, войдите с логином admin и паролем admin.',
        lastFailed:
          'Не удалось восстановить копию от {backup} ({dateTime}). Подробности — в журнале сервера.',
        lastFailedUnnamed:
          'Не удалось восстановить копию ({dateTime}). Подробности — в журнале сервера.',
        source: 'Где копия',
        fromServer: 'На сервере',
        fromFile: 'В файле на этом компьютере',
        backup: 'Резервная копия',
        /** A backup in the list: when it was made, and its size. */
        backupOption: '{dateTime}, {size}',
        file: 'Файл копии',
        fileHint:
          'Файл вида motoservice-2026-12-30T03-00-00.000Z.tar.gz, который скачивают в разделе «Резервные копии».',
        fileRequired: 'Выберите файл копии.',
        sending: 'Загружаем файл на сервер…',
        /** How much of the file is sent, in whole percent. */
        sent: '{percent} %',
        checkingFile:
          'Файл отправлен. Сервер распаковывает и проверяет его; большую копию — несколько минут.',
        fileDamaged:
          'Файл не прошёл проверку: он повреждён или это не резервная копия MotoService. Выберите другой.',
        fileNoSpace:
          'На диске сервера не хватает места для этой копии. Освободите место и попробуйте снова.',
        fileExists:
          'На сервере уже есть исправная копия, сделанная в то же время, но с другим содержимым. Выберите копию на сервере или другой файл.',
        fileUnreachable:
          'Связь с сервером прервалась, и файл не загружен. Когда связь вернётся, попробуйте снова.',
        fileRefused: 'Сервер не принял файл. Обновите страницу и попробуйте снова.',
        fileFailed:
          'Не удалось загрузить файл из-за ошибки на сервере. Подробности — в журнале сервера.',
        none: 'На сервере нет резервных копий. Загрузите файл копии с этого компьютера.',
        copyInstead:
          'Файл можно и скопировать в папку /var/lib/motoservice/backups на сервере, не меняя его имени, с владельцем motoservice, например так: sudo install -o motoservice -g motoservice -m 600 motoservice-2026-12-30T03-00-00.000Z.tar.gz /var/lib/motoservice/backups/. Затем обновите список.',
        refresh: 'Обновить список',
        loadFailed: 'Не удалось загрузить список копий.',
        submit: 'Восстановить',
        submitting: 'Проверяем копию…',
        inProgress:
          'Сервер сейчас настраивают или восстанавливают из другой копии. Подождите немного и попробуйте снова.',
        back: 'Назад к настройке',
      },
    },
  },
} as const;

export type Messages = typeof ru;
