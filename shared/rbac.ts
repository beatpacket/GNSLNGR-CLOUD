export const ROLE_CODES = [
  'owner',
  'admin',
  'manager',
  'seller',
  'warehouse',
  'finance',
] as const;

export type RoleCode = (typeof ROLE_CODES)[number];

export interface RoleDefinition {
  code: RoleCode;
  name: string;
  isSystem: boolean;
}

export const SYSTEM_ROLES: readonly RoleDefinition[] = [
  { code: 'owner', name: 'Владелец', isSystem: true },
  { code: 'admin', name: 'Администратор', isSystem: true },
  { code: 'manager', name: 'Управляющий', isSystem: true },
  { code: 'seller', name: 'Продавец', isSystem: true },
  { code: 'warehouse', name: 'Сотрудник склада', isSystem: true },
  { code: 'finance', name: 'Финансовый сотрудник', isSystem: true },
] as const;

export const PERMISSION_CODES = [
  'dashboard.read',
  'products.read',
  'products.write',
  'inventory.read',
  'inventory.write',
  'inventory.post',
  'inventory.cancel',
  'purchases.read',
  'purchases.write',
  'purchases.post',
  'purchases.cancel',
  'sales.read',
  'sales.write',
  'sales.post',
  'sales.cancel',
  'sales.price_override',
  'sales.return_without_sale',
  'pos.operate',
  'pos.shift.manage',
  'pos.fiscal.read',
  'pos.kkt.manage',
  'pos.fiscal.reconcile',
  'customers.read',
  'customers.write',
  'finance.read',
  'finance.write',
  'finance.accounts.manage',
  'finance.payments.post',
  'finance.allocations.manage',
  'finance.reports.read',
  'tax.read',
  'tax.configure',
  'tax.recalculate',
  'tax.export',
  'tax.period.lock',
  'analytics.read',
  'documents.read',
  'employees.read',
  'employees.manage',
  'settings.read',
  'settings.manage',
  'audit.read',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export interface PermissionDefinition {
  code: PermissionCode;
  module: string;
  description: string;
}

export const SYSTEM_PERMISSIONS: readonly PermissionDefinition[] = [
  { code: 'dashboard.read', module: 'dashboard', description: 'Просмотр главной панели и состояния системы' },
  { code: 'products.read', module: 'products', description: 'Просмотр каталога товаров и категорий' },
  { code: 'products.write', module: 'products', description: 'Создание и редактирование товаров, цен и категорий' },
  { code: 'inventory.read', module: 'inventory', description: 'Просмотр складских остатков и движений' },
  { code: 'inventory.write', module: 'inventory', description: 'Создание и редактирование складских документов' },
  { code: 'inventory.post', module: 'inventory', description: 'Проведение складских корректировок и списаний' },
  { code: 'inventory.cancel', module: 'inventory', description: 'Отмена и сторнирование проведённых складских документов' },
  { code: 'purchases.read', module: 'purchases', description: 'Просмотр закупок, поступлений и поставщиков' },
  { code: 'purchases.write', module: 'purchases', description: 'Создание и редактирование закупок и поступлений' },
  { code: 'purchases.post', module: 'purchases', description: 'Проведение поступлений и возвратов поставщикам' },
  { code: 'purchases.cancel', module: 'purchases', description: 'Отмена и сторнирование проведённых закупочных документов' },
  { code: 'sales.read', module: 'sales', description: 'Просмотр продаж, возвратов и онлайн-заказов' },
  { code: 'sales.write', module: 'sales', description: 'Создание и редактирование продаж и возвратов покупателей' },
  { code: 'sales.post', module: 'sales', description: 'Проведение продаж и возвратов покупателей' },
  { code: 'sales.cancel', module: 'sales', description: 'Отмена и сторнирование проведённых продаж и возвратов' },
  { code: 'sales.price_override', module: 'sales', description: 'Ручное изменение цены и произвольная скидка в продажах' },
  { code: 'sales.return_without_sale', module: 'sales', description: 'Оформление возврата покупателя без исходной продажи' },
  { code: 'pos.operate', module: 'pos', description: 'Работа кассира в POS: корзина, поиск товаров, оформление розничной продажи и просмотр текущей смены' },
  { code: 'pos.shift.manage', module: 'pos', description: 'Открытие и закрытие кассовых смен, внесение и изъятие наличных, сверка смены' },
  { code: 'pos.fiscal.read', module: 'pos', description: 'Просмотр фискальных чеков, попыток фискализации, статусов ККТ и очереди сверки' },
  { code: 'pos.kkt.manage', module: 'pos', description: 'Регистрация и настройка касс, карточек ККТ (1062/ФФД/ФН) и проверка состояния связи ККТ' },
  { code: 'pos.fiscal.reconcile', module: 'pos', description: 'Разбор и сверка неопределённых исходов ККТ (unknown_outcome), запуск безопасного повтора' },
  { code: 'customers.read', module: 'customers', description: 'Просмотр профилей покупателей и истории покупок' },
  { code: 'customers.write', module: 'customers', description: 'Создание и редактирование карточек покупателей' },
  { code: 'finance.read', module: 'finance', description: 'Просмотр финансового контура, счетов, платежей и взаиморасчётов' },
  { code: 'finance.write', module: 'finance', description: 'Создание черновиков платежей, обязательств и управленческих начислений' },
  { code: 'finance.accounts.manage', module: 'finance', description: 'Создание, редактирование и архивирование денежных счетов и финансовых статей' },
  { code: 'finance.payments.post', module: 'finance', description: 'Проведение, отмена платежей и внутренние переводы между счетами' },
  { code: 'finance.allocations.manage', module: 'finance', description: 'Разнесение платежей по обязательствам и управление взаиморасчётами' },
  { code: 'finance.reports.read', module: 'finance', description: 'Просмотр отчётов ДДС, управленческого P&L и валовой маржи' },
  { code: 'tax.read', module: 'taxes', description: 'Просмотр налогового профиля, режимов, справочника ФФД и журнала Pre-Fiscal Validation' },
  { code: 'tax.configure', module: 'taxes', description: 'Настройка налогового профиля ИП, режимов, ставок, патентов, атрибутов ФФД и подтверждение NEEDS_REVIEW' },
  { code: 'tax.recalculate', module: 'taxes', description: 'Запуск пересчёта налоговых регистров и корректировок (Stage 4D)' },
  { code: 'tax.export', module: 'taxes', description: 'Экспорт налоговых регистров и сверки бухгалтеру (Stage 4D)' },
  { code: 'tax.period.lock', module: 'taxes', description: 'Закрытие и аудируемая разблокировка налоговых периодов (Stage 4D)' },
  { code: 'analytics.read', module: 'analytics', description: 'Просмотр аналитических отчётов и показателей' },
  { code: 'documents.read', module: 'documents', description: 'Просмотр единого реестра документов' },
  { code: 'employees.read', module: 'employees', description: 'Просмотр списка сотрудников и ролей' },
  { code: 'employees.manage', module: 'employees', description: 'Управление сотрудниками и назначением ролей' },
  { code: 'settings.read', module: 'settings', description: 'Просмотр системных настроек и очередей' },
  { code: 'settings.manage', module: 'settings', description: 'Изменение системных настроек и запуск служебных задач' },
  { code: 'audit.read', module: 'audit', description: 'Просмотр журнала аудита действий' },
] as const;

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  owner: [...PERMISSION_CODES],
  admin: [...PERMISSION_CODES],
  manager: [
    'dashboard.read',
    'products.read',
    'products.write',
    'inventory.read',
    'inventory.write',
    'inventory.post',
    'inventory.cancel',
    'purchases.read',
    'purchases.write',
    'purchases.post',
    'purchases.cancel',
    'sales.read',
    'sales.write',
    'sales.post',
    'sales.cancel',
    'sales.price_override',
    'sales.return_without_sale',
    'pos.operate',
    'pos.shift.manage',
    'pos.fiscal.read',
    'customers.read',
    'customers.write',
    'finance.read',
    'finance.reports.read',
    'tax.read',
    'analytics.read',
    'documents.read',
    'employees.read',
    'settings.read',
  ],
  seller: [
    'dashboard.read',
    'products.read',
    'inventory.read',
    'sales.read',
    'sales.write',
    'sales.post',
    'pos.operate',
    'pos.shift.manage',
    'customers.read',
    'customers.write',
    'documents.read',
  ],
  warehouse: [
    'dashboard.read',
    'products.read',
    'inventory.read',
    'inventory.write',
    'inventory.post',
    'purchases.read',
    'purchases.write',
    'purchases.post',
    'documents.read',
  ],
  finance: [
    'dashboard.read',
    'purchases.read',
    'sales.read',
    'pos.fiscal.read',
    'pos.fiscal.reconcile',
    'finance.read',
    'finance.write',
    'finance.accounts.manage',
    'finance.payments.post',
    'finance.allocations.manage',
    'finance.reports.read',
    'tax.read',
    'tax.export',
    'analytics.read',
    'documents.read',
  ],
};

export type NavSectionId =
  | 'home'
  | 'dashboard'
  | 'events'
  | 'notifications'
  | 'pos'
  | 'products'
  | 'inventory'
  | 'purchases'
  | 'sales'
  | 'site'
  | 'missed-demand'
  | 'customers'
  | 'suppliers'
  | 'finance'
  | 'taxes'
  | 'analytics'
  | 'documents'
  | 'employees'
  | 'integrations'
  | 'pos-settings'
  | 'settings';

export type NavGroupId = 'primary' | 'operations' | 'management' | 'system';

export interface NavSectionDefinition {
  id: NavSectionId;
  path: string;
  label: string;
  group: NavGroupId;
  permission: PermissionCode;
  stageLabel: string;
  summary: string;
  plannedCapabilities: readonly string[];
}

export const NAV_SECTIONS: readonly NavSectionDefinition[] = [
  {
    id: 'home',
    path: '/',
    label: 'Главная',
    group: 'primary',
    permission: 'dashboard.read',
    stageLabel: 'Этап 4C.2',
    summary: 'Оперативный обзор бизнеса: продажи, касса, ключевые показатели, быстрые действия и лента событий.',
    plannedCapabilities: [],
  },
  {
    id: 'dashboard',
    path: '/dashboard',
    label: 'Дашборд',
    group: 'primary',
    permission: 'dashboard.read',
    stageLabel: 'Этап 4C.2',
    summary: 'Центр управления видимостью виджетов главной страницы и организационными настройками по умолчанию.',
    plannedCapabilities: [],
  },
  {
    id: 'events',
    path: '/events',
    label: 'Журнал событий',
    group: 'primary',
    permission: 'dashboard.read',
    stageLabel: 'Этап 4C.2',
    summary: 'Единый журнал активных, просроченных и завершённых событий из всех разделов ERP.',
    plannedCapabilities: [],
  },
  {
    id: 'notifications',
    path: '/notifications',
    label: 'Уведомления',
    group: 'primary',
    permission: 'dashboard.read',
    stageLabel: 'Этап 4C.2',
    summary: 'Персональная история уведомлений, критичные сигналы и переходы к документам-источникам.',
    plannedCapabilities: [],
  },
  {
    id: 'products',
    path: '/products',
    label: 'Товары',
    group: 'operations',
    permission: 'products.read',
    stageLabel: 'Этап 1',
    summary: 'Единый товарный справочник, категории, артикулы, штрихкоды, история цен и фотографии.',
    plannedCapabilities: [
      'Импорт каталога, категорий и тегов из CloudShop (READ ONLY)',
      'Единая учётная карточка товара и история изменения цен',
      'Фоновое зеркалирование изображений в объектное хранилище',
    ],
  },
  {
    id: 'inventory',
    path: '/inventory',
    label: 'Склад',
    group: 'operations',
    permission: 'inventory.read',
    stageLabel: 'Этап 1 / 4',
    summary: 'Остатки по складам, начальный снимок, журнал складских движений и контроль расхождений.',
    plannedCapabilities: [
      'Базовый снимок остатков и неизменяемый журнал движений (Stock Ledger)',
      'Автоматическая сверка расхождений и контроль онлайн-резервов',
      'Собственные инвентаризации, списания и корректировки на Этапе 4',
    ],
  },
  {
    id: 'purchases',
    path: '/purchases',
    label: 'Закупки',
    group: 'operations',
    permission: 'purchases.read',
    stageLabel: 'Этап 1 / 4',
    summary: 'Поступления товара, история закупочных цен, поставщики и заказы поставщикам.',
    plannedCapabilities: [
      'Импорт истории поступлений и закупочных цен из CloudShop',
      'Реестр поставщиков и контроль условий поставки',
      'Собственные заказы поставщикам и приёмка с доп. расходами',
    ],
  },
  {
    id: 'pos',
    path: '/pos',
    label: 'Касса (POS)',
    group: 'operations',
    permission: 'pos.operate',
    stageLabel: 'Этап 4B',
    summary: 'Рабочее место кассира, кассовые смены, фискализация через ККТ/ОФД, сверка неопределённых исходов и администрирование касс.',
    plannedCapabilities: [
      'Быстрое рабочее место кассира поверх продаж (4A.3) и возвратов (4A.4)',
      'Fail-closed Pre-Fiscal Validation Gate (4B.0) и transactional outbox (fiscal_attempts)',
      'Управление ККТ (1062/ФФД/ФН), кассовые смены и очередь сверки unknown_outcome',
    ],
  },
  {
    id: 'sales',
    path: '/sales',
    label: 'Продажи',
    group: 'operations',
    permission: 'sales.read',
    stageLabel: 'Этап 1 / 3 / 4',
    summary: 'Розничные продажи, возвраты, онлайн-заказы и управление онлайн-резервами.',
    plannedCapabilities: [
      'Импорт истории розничных продаж и возвратов из CloudShop',
      'Приём онлайн-заказов с сайта и атомарное резервирование на Этапе 3',
      'Собственные продажи и кассовый контур на Этапах 4–5',
    ],
  },
  {
    id: 'site',
    path: '/site',
    label: 'Сайт',
    group: 'operations',
    permission: 'sales.read',
    stageLabel: 'Этап 5 (заглушка)',
    summary: 'Администрирование действующего интернет-магазина, онлайн-заказов, витрины и синхронизации остатков.',
    plannedCapabilities: [
      'Управление заказами сайта, статусами сборки и отправками',
      'Витринный слой товаров (цены, описания, фотографии) и техсовместимость',
      'API обмена остатками и резервами с действующим сайтом',
    ],
  },
  {
    id: 'missed-demand',
    path: '/missed-demand',
    label: 'Упущенный спрос',
    group: 'operations',
    permission: 'sales.read',
    stageLabel: 'Этап 2B.4.6',
    summary: 'Быстрая фиксация неудовлетворённого спроса, отказов, предложений аналогов и оценки упущенной выручки.',
    plannedCapabilities: [
      'Мгновенная фиксация обращения в 1 клик без обязательных ручных полей (D-09)',
      'Учёт исхода предложения аналогов и живых складских остатков',
      'Аналитическая оценка упущенной выручки отдельно от NetRevenue и P&L',
    ],
  },
  {
    id: 'customers',
    path: '/customers',
    label: 'Покупатели',
    group: 'operations',
    permission: 'customers.read',
    stageLabel: 'Этап 1 / 2',
    summary: 'Профили покупателей, внешние привязки и история покупок без избыточной CRM-воронки.',
    plannedCapabilities: [
      'Импорт профилей покупателей CloudShop с отделением анонимных чеков',
      'Связка профилей сайта и розницы без опасной автосклейки по имени',
      'Показатели частоты покупок, среднего чека и групп покупателей',
    ],
  },
  {
    id: 'suppliers',
    path: '/suppliers',
    label: 'Поставщики',
    group: 'operations',
    permission: 'purchases.read',
    stageLabel: 'Этап 1 / 4',
    summary: 'Единый справочник поставщиков, реквизитов, закупочных цен, сроков поставки и взаиморасчётов.',
    plannedCapabilities: [
      'Импорт и систематизация справочника поставщиков из CloudShop',
      'Карточка поставщика с историей поступлений, цен и артикулов',
      'Контроль сроков поставки, недопоставок и взаиморасчётов на Этапе 4',
    ],
  },
  {
    id: 'finance',
    path: '/finance',
    label: 'Финансы',
    group: 'management',
    permission: 'finance.read',
    stageLabel: 'Этап 4C',
    summary: 'Денежные счета, платежи, ДДС, взаиморасчёты, комиссии эквайринга и управленческий P&L (строго management).',
    plannedCapabilities: [
      'Денежные счета, финансовые статьи, поступления, выплаты и внутренние перемещения',
      'Обязательства (дебиторка/кредиторка), разнесение платежей и комиссии эквайринга (BR-055)',
      'Фактический ДДС и управленческий P&L поверх фактической FIFO-себестоимости',
    ],
  },
  {
    id: 'taxes',
    path: '/taxes',
    label: 'Налоги и ККТ',
    group: 'management',
    permission: 'tax.read',
    stageLabel: 'Этап 4B.0',
    summary: 'Налоговый профиль ИП, режимы и совмещения, ставки и НДС, патенты, классификация ФФД (1212) и Pre-Fiscal Validation Gate.',
    plannedCapabilities: [
      'Версионируемая настройка режимов ИП РФ, патентов, НДС и нормативного справочника ФФД',
      'Детерминированный TaxRuleResolver и 15-пунктовый Pre-Fiscal Validation Gate (fail-closed)',
      'Отдельный не-ККТ маршрут НПД и неизменяемый журнал проверок',
    ],
  },
  {
    id: 'analytics',
    path: '/analytics',
    label: 'Аналитика',
    group: 'management',
    permission: 'analytics.read',
    stageLabel: 'Этап 2B.4',
    summary: 'Единая аналитика продаж, ассортимента ABC/XYZ, запасов, маржинальности, прогнозов, упущенного спроса и качества данных.',
    plannedCapabilities: [
      'Обзор бизнеса, динамика выручки, матрица ABC/XYZ и совместные покупки (stat_bought_together)',
      'Здоровье запасов (BR-066), двухконтурная маржинальность, RFM и сценарные рекомендации пополнения',
      'Контроль качества данных, 6 сверок CloudShop ↔ ERP, реестр исключений и сквозной drill-down',
    ],
  },
  {
    id: 'documents',
    path: '/documents',
    label: 'Документы',
    group: 'management',
    permission: 'documents.read',
    stageLabel: 'Этап 1 / 4',
    summary: 'Единый реестр хозяйственных документов поверх профильных таблиц и вложения.',
    plannedCapabilities: [
      'Общий поиск и фильтрация по поступлениям, продажам, возвратам и актам',
      'Единый жизненный цикл документов (черновик, на проверке, проведён, отменён)',
      'Хранение сканов накладных и договоров через StorageAdapter',
    ],
  },
  {
    id: 'employees',
    path: '/employees',
    label: 'Сотрудники',
    group: 'system',
    permission: 'employees.read',
    stageLabel: 'Каркас / Этап 1',
    summary: 'Учётные записи сотрудников, роли, матрица прав доступа и журнал действий.',
    plannedCapabilities: [],
  },
  {
    id: 'integrations',
    path: '/integrations',
    label: 'Интеграции',
    group: 'system',
    permission: 'settings.read',
    stageLabel: 'Этап 1 / 3',
    summary: 'Управление внешними подключениями, синхронизацией CloudShop (READ ONLY) и обменом с интернет-магазином.',
    plannedCapabilities: [
      'Контроль синхронизации CloudShop в режиме READ ONLY и журнал запросов',
      'Мониторинг очереди фоновых задач обмена и повторный запуск',
      'Обмен каталогом, остатками и онлайн-заказами с сайтом на Этапе 3',
    ],
  },
  {
    id: 'pos-settings',
    path: '/pos/settings',
    label: 'Касса',
    group: 'system',
    permission: 'pos.operate',
    stageLabel: 'Этап 4B',
    summary: 'Настройка кассовых мест и ККТ, список смен и журнал операций кассы.',
    plannedCapabilities: [],
  },
  {
    id: 'settings',
    path: '/settings',
    label: 'Настройки',
    group: 'system',
    permission: 'settings.read',
    stageLabel: 'Каркас / Этап 1',
    summary: 'Параметры системы, состояние хранилища, очередь фоновых задач и журнал аудита.',
    plannedCapabilities: [],
  },
] as const;

export const APP_VERSION = '0.1.0';
