# 00_MASTER_PLAN.md — Операционный мастер-план реализации GUNSLINGER ERP

**Проект:** GUNSLINGER ERP  
**Версия:** 1.8 (Stage 1 + Control Gate `1A`–`1C` закрыты; **Stage 2A полностью завершён (2A.1–2A.5)** — живой `System Overview` + `HomePage`, Read-Only каталог `/products`, склад `/inventory`, реестр документов `/documents` / `/sales` / `/purchases`, контрагенты `/customers` / `/suppliers`, мониторинг интеграций и качества данных `/integrations`, а также архитектурный справочник `docs/09_MODULES.md`; следующий этап — **Stage 2B (Аналитика)** после калибровки порогов по `docs/07_ANALYTICS.md`)  
**Дата актуализации:** 2026-12-18  
**Текущий статус:** **Stage 2A (Read-Only UI и API над PostgreSQL) ЗАВЕРШЁН (2A.1–2A.5 выполнены). Следующий этап — калибровка числовых порогов по `docs/07_ANALYTICS.md` и реализация Stage 2B (Аналитика и упущенный спрос).**  
**Роль документа:** операционный трекер статуса, контрольных ворот, принятых решений и очереди следующих работ.  
**Связанные управляющие документы:**
- `docs/10_DEVELOPMENT_RULES.md` — обязательный инструментально-независимый стандарт разработки ERP для всех участников (Gemini, ChatGPT, Neon, других AI-агентов и разработчиков);
- `docs/09_MODULES.md` — модульная архитектура, границы ответственности, владение таблицами, публичные HTTP/RBAC-контракты фактически реализованных модулей (v1.0);
- `docs/07_ANALYTICS.md` — утверждённая аналитическая методология (формулы, ABC/XYZ, запасы, RFM, достоверность, точечное неразрушающее исключение `23.07.2019`);
- `docs/ERP_UNIFIED_DEVELOPMENT_ROADMAP_2026-12-17.md` — детальный поэтапный инженерный план (`Stage 1 Control Gate → 2A → 2B → 3–5`);
- `docs/DOCUMENTATION_REVISION_2026-12-17.md` — полный аудит документации, карта документов 01–10 и исходный перечень решений владельца;
- `docs/ERP_INDEPENDENT_AUDIT_2026-12-17.md` — независимый аудит кода и живой БД (источник базовой фиксации от 2026-12-17);
- `AUDIT_COMPARISON_REPORT.md` — **исторический** вспомогательный отчёт сравнения ранних аудитов (не является актуальной дорожной картой).

---

## 1. Разграничение состояний системы (не смешивать уровни)

Для исключения расхождений между отчётами, кодом и БД статусы всегда разделяются на пять уровней:

| Уровень | Фактическое состояние на 2026-12-18 |
|---|---|
| **1. Спроектировано в документации** | Полный комплект проектной документации `01–10` (включая `docs/07_ANALYTICS.md` v1.0, `docs/09_MODULES.md` v1.0 и `docs/10_DEVELOPMENT_RULES.md` v1.0) описывает целевую систему из 5 этапов (75 таблиц + `v_documents_registry` + доработки Stage 2B из `07_ANALYTICS.md` разд. 3.3) и 101 бизнес-правило (`BR-001`–`BR-101`, из них `88` согласованы и `13` ожидают решений Этапов 3–4/Cutover). |
| **2. Реализовано в коде и схеме БД** | В PostgreSQL развёрнуты **45 таблиц** Stage 1, `v_documents_registry`, 9 триггеров (включая защиту снимков остатков), Drizzle-миграции `0001`–`0002`, RBAC (6 ролей, 14 базовых разрешений в `shared/rbac.ts`), серверные сервисы авторизации/настроек/аудита и адаптер `cloudshop` (`READ ONLY`). **Реализован весь Read-Only контур Stage 2A (2A.1–2A.5):** живой `GET /api/system/overview` + `HomePage.tsx`; каталог товаров (`/api/products/*` + `ProductsPage.tsx`); склад (`/api/inventory/*` + `InventoryPage.tsx`); единый реестр документов и карточки операций (`/api/documents/*` + `DocumentsPage.tsx` для `/documents`, `/sales`, `/purchases` со сквозными ссылками на контрагентов, товары и склад); справочники контрагентов (`/api/customers/*` + `CustomersPage.tsx`, `/api/suppliers/*` + `SuppliersPage.tsx` с явной маркировкой обобщённого поставщика CloudShop «Поставщик»); мониторинг интеграций и качества данных (`/api/integrations/*` + `IntegrationsPage.tsx` с чётким разделением исторической загрузки, регулярной синхронизации, нормализации, фоновых задач, воркера и складских расхождений). Работают **12 маршрутов UI** (`Auth`, `Home`, `Products`, `Inventory`, `Documents`, `Sales`, `Purchases`, `Customers`, `Suppliers`, `Integrations`, `Employees`, `Settings`); на `ModulePlaceholderPage` остаются только разделы будущих этапов (`Analytics`, `Missed Demand`, `Online Orders`, `Finance`). Автоматический cron-планировщик polling и воркер S3-зеркалирования изображений отложены до Stage 3. |
| **3. Загружено в PostgreSQL** | `42 065` записей в `cloudshop_raw_records` (включая `34 480` raw-документов и raw-справочники), `46 625` записей в `cloudshop_import_results` (`42 969` `processed`, `2 525` `warning`, `1 129` `skipped_unchanged`, **`2` `failed`**), `33 686` нормализованных документов (`v_documents_registry`), `72 490` движений в `stock_movements` (`10 311` с `external_qty_before/after`), **`1 161`** запись в `inventory_discrepancies` (`1 158` `movement_chain_gap` + `3` `physical_vs_ledger_mismatch`, `0` `movement_internal_qty_mismatch`), **`123`** завершённых задачи в `background_jobs` (`0` pending/running/failed/dead), `3 908` ссылок в `product_images` (`mirror_status = 'pending'`, `media_files = 0`), `worker_heartbeats = 1` (`gunslinger-worker-stage1a`, `stopped`; `RUN_EMBEDDED_WORKER=false` в dev). |
| **4. Пройдено верификацией (Control Gate и Stage 2A)** | **Stage 1 Control Gate (`1A`–`1C`) ПРОЙДЕН (`PASS`) 2026-12-18.** **Весь Stage 2A (2A.1–2A.5) верифицирован (2026-12-18):** `tests/system-overview.test.ts` (`7/7`), `tests/catalog-products.test.ts` (`5/5`), `tests/inventory.test.ts` (`6/6`), `tests/documents.test.ts` (`7/7`), `tests/counterparties-integrations.test.ts` (`5/5`) — **итого `30/30 PASS` по Stage 2A**, `tsc --noEmit` (`0` ошибок), `vite build` (`PASS`), live HTTP RBAC (`401` без сессии, строго `GET`-only маршруты), live READ-ONLY проверки на PostgreSQL (`0` записей в БД, `0` HTTP к CloudShop). |
| **5. Эксплуатационная готовность (Production)** | **`cloudshop_sync_enabled = false`**, **`cloudshop_mirror_images_enabled = false`**. Stage 1 и Stage 2A полностью закрыты: владелец и сотрудники получили полноценный read-only доступ ко всем накопленным данным ERP (Главная, Каталог, Склад, Документы/Продажи/Закупки, Покупатели, Поставщики, Интеграции и качество данных). Операционная запись, аналитика Stage 2B и витрина Stage 3 реализуются на следующих этапах. |

---

## 2. Общая дорожная карта проекта

| Этап | Содержание | Текущий статус |
|---|---|---|
| **Stage 1 — Фундамент и историческая миграция CloudShop** | PostgreSQL (45 таблиц, `v_documents_registry`, триггеры снимков), RBAC/сессии, `StorageAdapter`, Worker/очередь, READ ONLY клиент CloudShop, сырой слой, Master Data, `initial_cloudshop` baseline, загрузка и нормализация 5 потоков документов (2019–2026), Control Gate `1A`–`1C` | **Завершён и закрыт (2026-12-18)** |
| **Этап 2A — Операционный доступ к накопленным данным ERP (Read-Only UI/API)** | `2A.1` живой `System Overview` / `HomePage`; `2A.2` каталог товаров `/products`; `2A.3` склад `/inventory`; `2A.4` единый реестр документов `/documents`, `/sales`, `/purchases`; `2A.5` контрагенты `/customers`, `/suppliers`, журнал интеграций/качества данных `/integrations` и `docs/09_MODULES.md` | **Завершён и верифицирован (2026-12-18)** |
| **Проектирование аналитики (`07_ANALYTICS.md`)** | Утверждение подходов Этапа 2 (`BR-060`, `BR-066`, `BR-067`, `BR-071`), правил исключения аномалий (`23.07.2019 ±1 млрд`), политики по `684950d9e00c6509963df05a` и создание методологического документа `docs/07_ANALYTICS.md` | **Методология утверждена и создана (`docs/07_ANALYTICS.md`, v1.0); перед запуском Stage 2B требуется калибровка настраиваемых числовых порогов на данных магазина** |
| **Этап 2B — Аналитическая система** | Дневные витрины продаж и остатков, оборачиваемость и дефицит/излишки/медленно оборачиваемые/неликвиды, ABC/XYZ, маржинальность с контролем `cost_completeness`, быстрая фиксация и анализ упущенного спроса, RFM-аналитика покупателей, неразрушающий слой исключений (`analytics_excluded_documents`), страница «Методика и достоверность» | **Планируется (после Stage 2A и калибровки числовых порогов по `docs/07_ANALYTICS.md`)** |
| **Этап 3 — Интеграция интернет-магазина и регулярная синхронизация** | Утверждение правил `BR-011`, `BR-016`, `BR-039`, `BR-041`, `BR-043`, `BR-044`, `BR-047`, `BR-048`; витринный слой (`product_storefront`), API `/api/v1/storefront/*`, онлайн-заказы и атомарные резервы, конфликты с розницей; планировщик регулярного polling и фоновый обработчик S3-зеркалирования фото (`cloudshop_sync_enabled` / `cloudshop_mirror_images_enabled` включаются только после отдельного решения) | **Планируется (параллельно с Этапом 2B при готовности сайта и решений владельца)** |
| **Этап 4 — Собственные операционные модули и финансы** | Утверждение `BR-022`, `BR-028`, `BR-029`, `BR-057`; закупки и поставщики, собственные складские документы и инвентаризации, собственные продажи и возвраты, финансовый модуль (счета, платежи, обязательства, P&L, налоги) | **Планируется** |
| **Cutover — Контролируемое переключение CloudShop → ERP** | Утверждение `BR-023`; полная сверка, запечатанный снимок `transition_cutover` (`unknown_stock_items_count = 0`), обнуление `pending_external_outflow_qty`, атомарное переключение `erp_accounting_mode: cloudshop_transition → erp_master` | **Планируется (отдельная процедура после Этапа 4)** |
| **Этап 5 — Касса и расширенная аналитика** | Собственный кассовый модуль, группы покупателей, статистические связи товаров и подтверждённая совместимость, прогнозирование спроса и рекомендации | **Планируется** |

---

## 3. Трекер подэтапов Stage 1 и Control Gate (1.1–1.9 + Gate)

| Подэтап | Область | Статус | Ключевой результат / остаток |
|---|---|---|---|
| **Stage 1.1** | Database Foundation | **Выполнен** | 45 таблиц PostgreSQL (`0001`–`0002`), `v_documents_registry`, 3 триггера `stock_snapshots`, стартовые RBAC и `system_settings` |
| **Stage 1.2** | CloudShop Read-Only Client | **Выполнен** | Строго `HTTP GET` по белому списку 16 маршрутов (`BR-084`), бюджет `≤ 45 req/min`, маскирование токенов и ПДн |
| **Stage 1.3** | Raw Data Ingestion | **Выполнен** | Идемпотентная загрузка в `cloudshop_raw_records` (`SHA-256`), окна ≤ 31 дн., `sync_runs` и `sync_cursors` |
| **Stage 1.4** | Normalization Services & Worker | **Выполнен (без cron и S3-обработчика фото)** | `CatalogNormalizer`, `StockNormalizer`, `DocumentNormalizer`, очередь PostgreSQL; периодический планировщик polling и зеркалирование фото в S3 оставлены на этап включения операционной синхронизации |
| **Stage 1.5** | Controlled Master Data Raw Load | **Выполнен** | Raw-данные складов (`3`), категорий (`182`), тегов (`41`), активных товаров (`3 886`), покупателей (`824`) |
| **Stage 1.6** | Master Data Normalization + Batch Optimization | **Выполнен** | Нормализованы `3 886` активных товаров, `182` категории, `41` тег, `2 950` связей тегов, `3 886` цен, `1` allowlist-склад, `824` покупателя (`1` `failed`: `684950d9e00c6509963df05a`) |
| **Stage 1.7** | Initial Stock Snapshot (`initial_cloudshop`) | **Выполнен** | Активирован baseline `7c533ec2-e063-4edf-89a1-c094b77d84fd` (`2026-12-17T14:42:59.023Z`): `3 886` позиций (`3 845` `ok`, `41` `stock_unknown`, `0` missing/error, `8` отрицательных, сумма `13 345.000`) |
| **Stage 1.8** | Historical Documents Backfill | **Выполнен** | Загружено `34 480` исторических raw-документов по 5 потокам (`2019-07-01`–`2026-12-17`); 5 курсоров `documents_*` завершены |
| **Stage 1.9** | Deleted Products & Historical Normalization | **Выполнен** | Восстановлены `2 688` архивных удалённых карточек (`2 557` из `2 558` ссылок); нормализовано `33 686` документов и `72 490` движений; `1` `failed` продажа (`69c7ca001c3e747b6f7432c4`) |
| **Control Gate (1A–1C)** | Финальное закрытие Stage 1 | **Выполнен (`PASS`, 2026-12-18)** | **1A (PASS):** оптимизирована `reconcileLedgerAndMovements()` (`81bb524f`), штатно выполнена задача `078ca7fd-6372-4be3-a624-d99a4af00c86` за `6.35` сек (`0` HTTP к CloudShop); зафиксированы `1 161` расхождений (`1 158` `movement_chain_gap` + `3` `physical_vs_ledger_mismatch`, `0` `movement_internal_qty_mismatch`), `100%` совпадение с READ-ONLY проверкой. **1B (Закрыт):** утверждены и закрыты все 3 решения (`684950d9e00c6509963df05a` → `NULL`, `69c7ca001c3e747b6f7432c4` → ограничение источника `set`, `23.07.2019 ±1 млрд` → неразрушающее исключение на уровне движений в Stage 2B). **1C (PASS):** воспроизводимые счётчики БД, health probes `200`, `background_jobs = 123` (`0` зависших), `lint` и `build` зелёные, `npm test` (`45 pass / 0 fail`; 8 DB-наборов требуют отдельной `STAGE1_TEST_DB_NAME`) |

### 3.1. Трекер подэтапов Stage 2A (Read-Only операционный контур, 2A.1–2A.5)

| Подэтап | Область | Статус | Ключевой результат / охват |
|---|---|---|---|
| **Stage 2A.1** | Живой `System Overview` + `HomePage` | **Выполнен (2026-12-18)** | Убраны заглушки `'not_configured'` в `system.service.ts` и `HomePage.tsx`; реализован read-only `system.repository.ts` с фактическими метриками PostgreSQL, честным статусом CloudShop (`historical_readonly`) и нейтральным статусом Worker (`external_idle` при `RUN_EMBEDDED_WORKER=false`), серверной RBAC-фильтрацией секций и тестами `tests/system-overview.test.ts` (`7/7 PASS`) |
| **Stage 2A.2** | Read-Only каталог товаров (`/products`, `/api/products`) | **Выполнен (2026-12-18)** | Реализованы `GET /api/products/filters`, `GET /api/products`, `GET /api/products/:id` (`products.repository.ts` → `products.service.ts` → `products.routes.ts`) и экран `ProductsPage.tsx`: серверная пагинация (`25/50/100`, лимит `≤ 100`), поиск по названию/кодам/штрихкодам, фильтры по категориям (`182` + «Без категории»), тегам (`41`) и статусу (`active`/`archived`/`all`), сортировка, карточка товара (коды, внешние связи, штрихкоды, характеристики, цены, реальная `product_price_history`, фото-галерея с fallback, архивный статус), серверное маскирование закупочных цен/себестоимости для `seller`; тесты `tests/catalog-products.test.ts` (`5/5 PASS`), подтверждён строгий READ-ONLY (`0` записей в БД, `0` HTTP к CloudShop) |
| **Stage 2A.3** | Склад, остатки, движения и расхождения (`/inventory`, `/api/inventory`) | **Выполнен (2026-12-18)** | Реализованы 5 read-only эндпоинтов (`GET /api/inventory/summary`, `/balances`, `/balances/:id`, `/movements`, `/discrepancies`, `inventory.repository.ts` → `inventory.service.ts` → `inventory.routes.ts`) под `requireAuth` + `requirePermission('inventory.read')` и экран `InventoryPage.tsx`: раздельные `physical_qty` и `ledger_qty` + `diff_qty`, честное отображение `41` `stock_unknown` (`null`, не `0`) и `8` отрицательных остатков, карточка остатка с данными baseline (`stock_snapshots`/`stock_snapshot_items`), пост-baseline движений и переходом в карточку товара, серверный журнал `stock_movements` (`72 490`) с JOIN к `v_documents_registry`, фильтрами по складу/товару/типу/направлению/периоду, обзор `inventory_discrepancies` (`1 161`) и активного baseline, серверное маскирование `unitCost`/`costSource` для `seller`; тесты `tests/inventory.test.ts` (`6/6 PASS`), подтверждён строгий READ-ONLY (`0` записей в БД, `0` HTTP к CloudShop) |
| **Stage 2A.4** | Единый реестр документов и карточки операций (`/documents`, `/sales`, `/purchases`, `/api/documents`) | **Выполнен (2026-12-18)** | Реализованы 3 строго GET-only эндпоинта (`GET /api/documents/summary`, `/api/documents`, `/api/documents/:docType/:id`, `documents.repository.ts` → `documents.service.ts` → `documents.routes.ts`) под `requireAuth` + `requirePermission('documents.read')` с серверным по-типовым RBAC (`sales.read` / `purchases.read` / `inventory.read`), маскированием себестоимости (`seller`) и контактов покупателей (без `customers.read`). Единый адаптивный `DocumentsPage.tsx` обслуживает `/documents` (все доступные типы), `/sales` (продажи и возвраты покупателей) и `/purchases` (поступления и возвраты поставщикам) без дублирования UI; реализованы карточки всех 4 типов документов со строками, переходом в `/products?product=<id>`, связанными движениями/расхождениями с переходом в `/inventory`, честными примечаниями об ограничениях источника, и сквозные переходы к документам из журнала движений и расхождений `/inventory`; тесты `tests/documents.test.ts` (`7/7 PASS`), подтверждён строгий READ-ONLY (`0` записей в БД, `0` HTTP к CloudShop) |
| **Stage 2A.5** | Контрагенты, журнал интеграции/качества данных и `docs/09_MODULES.md` | **Выполнен (2026-12-18)** | Реализованы 10 строго GET-only эндпоинтов (`/api/customers/*`, `/api/suppliers/*`, `/api/integrations/*`) и адаптивные экраны `CustomersPage.tsx` (`824` покупателя, `950` привязанных и `25 747` обезличенных продаж без создания фиктивных карточек), `SuppliersPage.tsx` (`26` поставщиков с явной маркировкой обобщённого поставщика CloudShop «Поставщик» — `2 228` из `2 349` поступлений) и `IntegrationsPage.tsx` (чёткое разделение подключения `historical_readonly`, исторической загрузки `42 065`, нормализации `46 625` с `2` ошибками и `2 525` предупреждениями, воркера `external_idle`, `123` выполненных задач, `3 908` фото `pending` и `1 161` складского расхождения); добавлены сквозные ссылки из карточек документов на профили покупателей/поставщиков; создан `docs/09_MODULES.md` (v1.0); тесты `tests/counterparties-integrations.test.ts` (`5/5 PASS`), подтверждён строгий READ-ONLY (`0` записей в БД, `0` HTTP к CloudShop) |

---

## 4. Фактические показатели PostgreSQL (с разделением уровней)

### 4.1. Разделение уровней подсчёта
Чтобы числа в отчётах и на будущих дашбордах никогда не путались:
- `cloudshop_raw_records`: **`42 065`** строк всего (включают сырые снимки складов, категорий, тегов, товаров, удалённых товаров, покупателей и **`34 480`** сырых документов).
- `cloudshop_import_results`: **`46 625`** записей результатов обработки по всем сущностям (`46 623` успешно/предупреждения/пропуск и **`2` `failed`**).
- Рабочие нормализованные таблицы документов и `v_documents_registry`: **`33 686`** документов.
- Складские движения `stock_movements`: **`72 490`** строк (`10 311` содержат `external_qty_before/after` из `inventory_movements[]` CloudShop).

### 4.2. Итоги нормализации 5 потоков документов (Stage 1.8–1.9)

| Поток | Raw-документов | Processed | Skipped | Warnings | Failed | Нормализовано документов | Создано строк | Создано `stock_movements` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `purchases` (`purchase_receipts`) | 2 350 | 2 343 | 0 | 7 | 0 | 2 349 | 12 108 | 12 108 |
| `sales` (`sales`) | 27 321 | 25 459 | 452 | 1 409 | 1 | 26 697 | 50 694 | 50 694 |
| `return_sales` (`customer_return`) | 452 | 449 | 0 | 3 | 0 | 449 | 649 | 649 |
| `return_purchases` (`supplier_return`) | 2 | 2 | 0 | 0 | 0 | 2 | 5 | 5 |
| `stock_changes` (`stock_adjustments`) | 4 355 | 3 989 | 0 | 366 | 0 | 4 189 | 9 034 | 9 034 |
| **Итого документы** | **34 480** | **32 242** | **452** | **1 785** | **1** | **33 686** | **72 490** | **72 490** |

### 4.3. Сводка справочников, остатков и фонового контура
- **Курсоры `sync_cursors`:** все 5 backfill- и 5 normalize-курсоров завершены (`hasMore = false`).
- **Каталог и контрагенты:** `products = 6 574` (`3 886` активных + `2 688` архивных удалённых), `categories = 182`, `product_tags = 41`, `product_tag_links = 2 950`, `warehouses = 1` (`5d29ab510bd70c0fae06f8eb`), `suppliers = 26`, `customers = 824`, `product_images = 3 908` (`pending`, `media_files = 0`).
- **Цены и оплаты:** `product_price_history` содержит `3 886` `retail`, `12 088` `purchase`, `10 105` `cost`. По `26 697` продажам: `cash = 11 780`, `card = 11 434`, `sbp = 2 111`, `unknown = 820`, `mixed = 418`, `NULL = 134`; себестоимость `full = 5 291`, `partial = 297`, `missing = 21 109`.
- **Складской регистр:** `sum(physical_qty) = 13 345.000`, `sum(ledger_qty) = 13 342.000` (дельта `-3.000` от `3` движений после baseline `2026-12-17T14:42:59.023Z`).
- **Внутренняя сверка `reconcileLedgerAndMovements()` (Gate `1A` — PASS, 2026-12-18):** штатно выполнена задача `cloudshop.normalize.reconcile_ledger` (`background_jobs.id = 078ca7fd-6372-4be3-a624-d99a4af00c86`, длительность `6.35` сек, `0` HTTP к CloudShop). Проверено `2 531` пар `(склад, товар)`, обновлено балансов `0`, зафиксировано **`1 161`** открытых расхождений (`stream = 'ledger_reconciliation'`, `severity = 'warning'`): `1 158` `movement_chain_gap` (по `506` товарам: `401` активному и `105` архивным) и `3` `physical_vs_ledger_mismatch` (по 3 пост-baseline движениям, дефицит `-1.000` по каждому); `0` `movement_internal_qty_mismatch`.
- **Очередь и воркер:** `background_jobs = 123` (`123` `completed`, `0` `pending`/`running`/`failed`/`dead`); `worker_heartbeats = 1` (`gunslinger-worker-stage1a`, `stopped`); `RUN_EMBEDDED_WORKER = false` в dev.
- **Флаги синхронизации:** `cloudshop_sync_enabled = false`, `cloudshop_mirror_images_enabled = false`.

---

## 5. Реестр архитектурных и бизнес-решений Stage 1

| ID | Решение | Зафиксированное правило / параметр |
|---|---|---|
| **ADR-1.1** | Схема БД Этапа 1 | 45 таблиц PostgreSQL (`0001`–`0002`), `NUMERIC(14, 2)` / `NUMERIC(14, 3)` / `TIMESTAMPTZ`, неизменяемый `cloudshop_raw_records`, раздельные таблицы документов + `v_documents_registry` |
| **Б-1** | `stock_snapshots` и `stock_unknown` | 5-й счётчик `unknown_stock_items_count` и `capture_status = 'stock_unknown'` (`qty = NULL`). Для `initial_cloudshop` допустимо `is_complete = TRUE` и `is_active_baseline = TRUE` при `unknown_stock_items_count > 0` (`missing = 0`, `error = 0`, `source_pagination_completed = TRUE`); для `transition_cutover` требуется `unknown_stock_items_count = 0` |
| **Б-2** | Идентификация кодов товаров | `products.sku` без глобального `UNIQUE`; код CloudShop `code` в `products.external_code`; жёсткий ключ импорта — `product_external_links(source, external_id)` |
| **ADR-1.2** | Allowlist складов и системный клиент | `cloudshop_warehouse_allowlist = ["5d29ab510bd70c0fae06f8eb"]`; `cloudshop_system_customer_ids = ["5d29ab510bd70c0fae06f8ed"]` («Розничный покупатель» → `customer_id = NULL`) |
| **ADR-1.3** | Параметры CloudShop API при backfill | Без `deleted=0`/`deleted=false` в `/documents/*`; булевы строго `1`/`0`; окна ≤ 31 дн.; бюджет `≤ 45 req/min` |
| **ADR-1.4** | Разделение `sales` / `return_sales` и контрагенты | В потоке `sales` документы с `tags = 'return_sales'` (`452` шт.) пропускаются (`skipped_unchanged`). В `return_sale` покупатель в `payload.source`, в `return_purchase` поставщик в `payload.destination`; `isStoreParty` блокирует превращение складов в контрагентов |
| **Б-3** | Классификация оплат | `cloudshop_payment_account_map = {"5d29ab510bd70c0fae06f8ee": "card"}`; приоритет: `status = false → unknown`; `cash = true → cash`; `meta.paymentMethod = "sberbank" → sbp`; `cash = null → unknown`; прочие по счёту `...8ee → card`; `mixed` сохраняется |
| **ADR-1.5** | Пакетная оптимизация нормализаторов | Пакетные волны O(1) SQL/волна с автоматическим per-record fallback, сохранением идемпотентности и изоляцией ошибок |
| **ADR-1.6** | Транзакционная пакетная сверка (`81bb524f`) | `reconcileLedgerAndMovements()` выполняет все 3 шага сверки пакетным SQL внутри единой PostgreSQL-транзакции под advisory lock `'reconcile_ledger'`; покрыто 8 unit/PG-интеграционными тестами (`tests/cloudshop-reconciliation.test.ts`), подтверждён полный rollback при сбое |
| **Б-4** | Рамки полноты исторической миграции | Отсутствующие в источнике CloudShop поля не достраиваются искусственно (`NULL` / `unknown`); Stage 1 закрыт прохождением Control Gate (`1A`–`1C`) |

---

## 6. Реестр технического долга, failed-записей и известных ограничений

1. **Две `failed`-записи в `cloudshop_import_results` (закрыты решениями владельца в Gate `1B` — пересмотру не подлежат):**
   - **Продажа `external_id = 69c7ca001c3e747b6f7432c4`** (от `2026-03-28T12:30:56Z`): ошибка `product_not_found` из-за удалённого CloudShop-комплекта типа `set` (`69c7c8dfa330f87372133524`), недоступного через API (`/product` и `/product/deleted`). Принято как ограничение источника; заглушка не создаётся.
   - **Покупатель `external_id = 684950d9e00c6509963df05a`**: ошибка `missing_customer_name` (пустое имя в источнике). Утверждено (`BR-060`, `07_ANALYTICS.md` разд. 8.1): `customer_id = NULL`, фиктивная карточка не создаётся; raw-запись и результат импорта сохранены для аудита.
2. **Исторические расхождения складской сверки (`inventory_discrepancies = 1 161`, закрыто в Gate `1A`):**
   - Выполнена штатная сверка `reconcileLedgerAndMovements()` (job `078ca7fd-6372-4be3-a624-d99a4af00c86`): зафиксированы `1 158` `movement_chain_gap` (разрывы внешних цепочек CloudShop в истории) и `3` `physical_vs_ledger_mismatch` (отклонение `-1.000` по 3 пост-baseline движениям). Исторические движения не переписываются; данные выводятся на просмотр в Stage 2A и учитываются в индикаторах достоверности Stage 2B.
3. **Неполнота себестоимости исторических продаж:**
   - `cost_completeness`: `full = 5 291`, `partial = 297`, `missing = 21 109`; по строкам: `10 105` `cloudshop_movement` и `40 589` `unknown` (`unit_cost = NULL`). В аналитике Этапа 2B обязателен контроль `cost_coverage_pct` (`BR-033`, `BR-071`).
4. **Обобщённый поставщик в исторических документах:**
   - `2 228` из `2 349` приходов и `2` возврата поставщику привязаны в источнике к обобщённому контрагенту «Поставщик» (`5d29ab510bd70c0fae06f8ec`).
5. **341 документ исторического склада вне `cloudshop_warehouse_allowlist`:**
   - `171` продажа, `166` корректировок, `3` возврата покупателей, `1` приход оставлены вне складского регистра с предупреждением `warehouse_not_in_allowlist`.
6. **Неизвестные (`41`) и отрицательные (`8`) остатки в `initial_cloudshop`:**
   - Сохранены без искусственной правки; позиции `stock_unknown` закрыты для онлайн-резервирования (`BR-087`), а перед Cutover потребуется `unknown_stock_items_count = 0`.
7. **Два аномальных складских движения от 23.07.2019 (`±1 млрд`, закрыто в Gate `1B`):**
   - Документы/движения `5d3721330bd70c68c67a47e6` (`+1 000 000 013.000`) и `5d37289b0bd70c1e5a75f959` (`-999 999 998.000`) по архивному товару `5d29ab510bd70c0fae06f8f1` взаимно компенсируются до нетто `+15.000` и не затрагивают текущий baseline. **Утверждено владельцем (`BR-071`, `07_ANALYTICS.md` разд. 10):** первичные записи не удаляются, а исключаются из аналитических графиков и расчётов Stage 2B через неразрушающую таблицу `analytics_excluded_documents` строго на уровне конкретных движений (`stock_movement_id` / `document_item_id`).
8. **Инфраструктурные хвосты (UI-заглушка Главной устранена в Stage 2A.1):**
   - ~~`system.service.ts` и `HomePage.tsx` со статусом `'not_configured'`~~ — **исправлено в Stage 2A.1 (2026-12-18)**; Главная и `/api/system/overview` работают от реальных read-only запросов к PostgreSQL.
   - Планировщик периодического polling и обработчик S3-зеркалирования (`3 908` `product_images` `pending`, `media_files = 0`) отложены до Stage 3; автоматический polling не включается до явного разрешения.
   - На инстансе Cloud SQL отсутствует отдельная тестовая БД (`STAGE1_TEST_DB_NAME`), из-за чего 8 legacy DB-тест-наборов в `npm test` защитно пропускаются/отменяются (инфраструктурное ограничение dev-среды, `0` упавших проверок).

---

## 7. Состояние документации 01–10 и план создания недостающих документов

| Документ | Назначение | Текущее состояние | Когда создавать / обновлять |
|---|---|---|---|
| `01`–`06` | Проектное ядро (концепция, процессы, карта функций, архитектура, БД, бизнес-правила) | Существуют (`docs/01-*`–`06-*`); в версии 2026-12-17 устранены фактические устаревшие пометки API-проверок и внутренние расхождения счётчиков; сохранены 5 междокументных расхождений и 17 вопросов к владельцу (`06` разд. 15–16) | Точечная синхронизация формулировок по мере принятия решений владельца |
| `07_ANALYTICS.md` | Аналитическая методология (метрики, формулы, источники, достоверность, аномалии) | **Создан и выверен (`docs/07_ANALYTICS.md`, v1.0 от 2026-12-17)** на основании принятых решений владельца по `BR-060`, `BR-066`, `BR-067`, `BR-071`, аномалиям `23.07.2019` и `684950d9e00c6509963df05a`; унифицирован `cost_coverage_pct`, зафиксированы приоритеты `stock_health`, формулы ABC/XYZ/RFM/оборачиваемости и точечное исключение на уровне `stock_movement_id` | Калибровка настраиваемых числовых порогов на фактических данных магазина и реализация миграций Stage 2B (`разд. 3.3`, `11.2`, `14`) |
| `08-cloudshop-api.md` | Карта CloudShop API, ограничения и правила интеграции | **Существует** (`docs/08-cloudshop-api.md`, v4, актуален; дубликат под именем `08_CLOUDSHOP_API.md` не создаётся) | При появлении новых эндпоинтов / изменении режимов polling / перед Cutover |
| `09_MODULES.md` | Модульная архитектура, границы ответственности, контракты и зависимости модулей (без дубля `03`) | **Создан (`docs/09_MODULES.md`, v1.0 от 2026-12-18)** — описывает все фактически реализованные модули Stage 1 и Stage 2A (`Auth/RBAC`, `System/Settings/Audit`, `Catalog`, `Inventory`, `Documents`, `Counterparties`, `Integrations`, `CloudShop Read-Only Adapter`, `Worker/Queue/Storage`), владение таблицами, HTTP/RBAC-контракты и границы нереализованных этапов | Дополнять по мере включения модулей Stage 2B, Stage 3, Stage 4 и Stage 5 |
| `10_DEVELOPMENT_RULES.md` | Единый инструментально-независимый стандарт разработки ERP для всех участников (Gemini, ChatGPT, Neon, других AI и разработчиков) | **Создан (`docs/10_DEVELOPMENT_RULES.md`, v1.0 от 2026-12-17)** — обязателен к применению перед началом разработки Stage 2A | При изменении стека, правил миграций, RBAC или регламента интеграций |

---

## 8. Ближайшая последовательность работ

1. **Завершено (Stage 1 + Control Gate `1A`–`1C`):** фундамент БД (45 таблиц), историческая миграция (2019–2026), оптимизация и штатная сверка `reconcileLedgerAndMovements()`, закрытие решений `1B` и техническая проверка `1C`, регламент `docs/10_DEVELOPMENT_RULES.md` и методология `docs/07_ANALYTICS.md`.
2. **Завершено (Этап 2A — Read-Only операционный контур ERP поверх PostgreSQL, 2A.1–2A.5, 2026-12-18):**
   - **2A.1 — Живая Главная и System Overview (`[Выполнен]`):** заглушки `'not_configured'` убраны; `GET /api/system/overview` и `HomePage.tsx` отображают фактические показатели БД, CloudShop (`historical_readonly`), baseline, `unknown`/`negative` остатки, `1 161` расхождение и состояние worker/очереди с RBAC-фильтрацией.
   - **2A.2 — Каталог товаров (`/products`, `/api/products`) (`[Выполнен]`):** активные (`3 886`) и архивные (`2 688`) карточки, серверная пагинация (`≤ 100`), поиск по названию/кодам/штрихкодам, фильтры по категориям (`182` + «Без категории») и тегам (`41`), сортировка, карточка товара с штрихкодами, историей цен (`retail`/`purchase`/`cost` с RBAC-маскированием закупки/себестоимости для `seller`) и CloudShop-фото с fallback.
   - **2A.3 — Склад, остатки, движения и расхождения (`/inventory`, `/api/inventory`) (`[Выполнен]`):** реализованы 5 read-only эндпоинтов `/api/inventory/*` и экран `InventoryPage.tsx`, раздельное отображение `physical_qty` и `ledger_qty`, честная маркировка `41` `stock_unknown` (`null`, не `0`) и `8` отрицательных остатков, блок активного baseline `initial_cloudshop`, журнал `stock_movements` (`72 490`) и реестр расхождений `inventory_discrepancies` (`1 161`).
   - **2A.4 — Единый реестр документов и карточки операций (`/documents`, `/sales`, `/purchases`, `/api/documents`) (`[Выполнен]`):** реализованы 3 GET-only эндпоинта `/api/documents/*` и единый адаптивный `DocumentsPage.tsx`, серверная пагинация/фильтры по `v_documents_registry` (`33 686`), карточки всех 4 типов документов со строками, движениями, расхождениями и сквозными переходами.
   - **2A.5 — Контрагенты, журнал интеграций/качества данных и `docs/09_MODULES.md` (`[Выполнен]`):** реализованы 10 GET-only эндпоинтов (`/api/customers/*`, `/api/suppliers/*`, `/api/integrations/*`) и адаптивные экраны `CustomersPage.tsx`, `SuppliersPage.tsx`, `IntegrationsPage.tsx`, сквозные ссылки из карточек документов на контрагентов и создан `docs/09_MODULES.md` (v1.0); `30/30` Stage 2A тестов PASS, `tsc --noEmit` и `vite build` зелёные. *(Отложенная UI-полировка внешнего вида каталога товаров и склада запланирована по желанию владельца отдельно.)*
3. **Сейчас / следующий этап (Этап 2B — Аналитика по `docs/07_ANALYTICS.md`):** откалибровать настраиваемые числовые пороги на реальных данных магазина, добавить миграцию `0003` (включая `analytics_excluded_documents` для пары `23.07.2019`), реализовать расчётный движок в worker и аналитические экраны (выручка/маржа с `cost_coverage_pct`, оборачиваемость и здоровье запасов, ABC/XYZ, RFM, упущенный спрос, «Методика и достоверность»).
4. **Далее (Этап 3 → Этап 4 → Cutover → Этап 5):** интернет-магазин и онлайн-резервы (после решений по `BR-011/016/039/041/043/044/047/048`), собственный операционный и финансовый контур, контролируемый Cutover (`BR-023`) и кассовый модуль.
