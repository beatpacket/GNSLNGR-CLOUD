# GUNSLINGER ERP
## Документ 05. DATABASE.md — Структура базы данных и модель данных

**Версия:** 0.15 (`2026-12-23` — синхронизировано по итогам **Stage 4C.1** с `docs/00_MASTER_PLAN.md` v2.16 и `docs/STAGE_4C1_RECONCILIATION_REPORT.md`: миграции **`0015`** (`10` таблиц Контура Н.1, `4` триггера, `8` налоговых режимов, `9` версий, `41` запись ФФД), **`0016`** (`8` таблиц Контура М, `2` триггера, `4` частичных уникальных индекса) и **`0017`** (`6` таблиц Контура Ж со строгим `CHECK (accounting_scope = 'management')`, `3` триггера, расширение `v_documents_registry` на `'payment'`, `14` системных статей, последовательности `PM`/`OB`) **фактически применены на живой Neon PostgreSQL (`neondb`)**, RBAC обновлён до **`42` прав** (`owner = 42`); итого в Neon развёрнуто `17` миграций (`0001`–`0017`), **`94` доменных/аналитических таблицы + `schema_migrations` = `95` базовых таблиц, `1` VIEW, `13` триггеров**; live-PG тесты `4A`–`4C` ещё ожидают прогона, таблицы `Stage 4D` (`7` таблиц) и `Stage 5` остаются в проекте `0018+`)  
**Статус:** Согласованная целевая архитектура БД (`0001`–`0017` фактически развёрнуты на живой Neon PostgreSQL `neondb`; `0018+` планируются поэтапно в `Stage 4D` / `5`)  
**Основание:** `00_MASTER_PLAN.md` (v2.16), `01-concept-and-requirements.md` (v0.7), `02-business-processes-and-transition.md` (v0.11), `03-functional-map.md` (v0.12), `04-architecture.md` (v0.12), `06-business-rules.md` (v0.14), `07_ANALYTICS.md` (v2.5), `09_MODULES.md` (v2.15), `STAGE_4C1_RECONCILIATION_REPORT.md`  
**Назначение:** Определить полную целевую реляционную модель данных GUNSLINGER ERP в PostgreSQL (под реализацию через Drizzle ORM и контролируемые SQL-миграции) с жёстким разграничением **фактически развёрнутых в Neon** таблиц (`0001`–`0017`) и **целевых** таблиц (`0018+`).

---

# 1. Принципы модели данных

1. **Единая PostgreSQL без лишней инфраструктуры.** Вся операционная база, очередь фоновых задач (`SKIP LOCKED`), сессии сотрудников, сырой слой импорта CloudShop и аналитические витрины первого и второго этапов хранятся в одной PostgreSQL.
2. **Строгие типы данных:**
   - Внутренние первичные ключи: `UUID` (`gen_random_uuid()`).
   - Деньги, цены, себестоимость, скидки, суммы платежей и обязательств: строго `NUMERIC(14, 2)`. Типы `FLOAT`, `REAL`, `DOUBLE PRECISION` запрещены.
   - Количества товаров, остатки, движения и резервы: строго `NUMERIC(14, 3)` (CloudShop API допускает дробные значения, например `142.615`).
   - Временные метки: строго `TIMESTAMPTZ` (хранение в UTC). Часовой пояс магазина хранится в `system_settings` (`store_timezone`) и применяется на уровне расчёта смен, суточных витрин и календарных периодов отчётов.
   - Сырые ответы интеграций и гибкие структуры: `JSONB`.
   - **Ограничение TypeScript:** драйвер PostgreSQL возвращает `NUMERIC` как строку (`string`); в бизнес-логике запрещено бездумное приведение денежных сумм к JS `number` — расчёты выполняются точными десятичными утилитами или в целых минорных единицах (`bigint`) с обратной сериализацией в строку `NUMERIC(14, 2)`.
3. **Жёсткое разделение контуров (никаких «универсальных таблиц документов»):**
   - `online_orders` (намерение), `reservations` (обязательство выделить товар), `payments` (движение денег), `financial_obligations` (долг/предоплата), `sales` (факт реализации) и `stock_movements` (складское движение) — **отдельные сущности и таблицы**.
   - Единый «Реестр документов» из `03_FUNCTIONAL_MAP.md` реализуется как SQL-представление `v_documents_registry`, а не как единая физическая таблица всех хозяйственных операций.
4. **Ацикличность (DAG) внешних ключей:** между таблицами нет циклических `FOREIGN KEY`, которые мешают проведению документов или миграциям.
5. **Унифицированные статусы хозяйственных документов:** `draft` (черновик), `pending_review` (на проверке), `posted` (проведён), `cancelled` (отменён).
6. **Трёхслойный READ ONLY импорт CloudShop:** сырые неизменяемые снимки (`cloudshop_raw_records`) отделены от результатов обработки (`cloudshop_import_results`) и нормализованных таблиц ERP. Внешние ID всегда хранятся отдельно от внутренних `UUID`.
7. **Масштабирование без переделки фундамента:** на старте используется 1 магазин и 1 склад (`4 000 SKU`, `~13 500` единиц), но `warehouse_id` присутствует во всех складских таблицах и резервах.

---

# 2. Общая ER-структура и связи между контурами

Чтобы диаграммы оставались читаемыми, схема разбита на 4 связанных контура.

### 2.1. Контур доступа, каталога, витрины и файлов

```mermaid
erDiagram
    users ||--o{ user_roles : has
    roles ||--o{ user_roles : assigned
    roles ||--o{ role_permissions : grants
    permissions ||--o{ role_permissions : granted
    users ||--o{ user_sessions : owns
    users ||--o{ audit_logs : performs

    categories ||--o{ categories : parent
    categories ||--o{ products : contains
    products ||--o| product_storefront : storefront_profile
    products ||--o{ product_barcodes : has_barcodes
    products ||--o{ product_external_links : external_ids
    products ||--o{ product_price_history : price_log
    products ||--o{ product_tag_links : tagged
    product_tags ||--o{ product_tag_links : used_in
    products ||--o{ product_attribute_values : has_attrs
    product_attributes ||--o{ product_attribute_values : defines
    products ||--o{ product_images : has_images
    media_files ||--o{ product_images : stores
    media_files ||--o{ document_attachments : attached_as
```

### 2.2. Контур склада, закупок, продаж и возвратов

```mermaid
erDiagram
    warehouses ||--o{ inventory_balances : tracks
    products ||--o{ inventory_balances : balanced
    stock_snapshots ||--o{ stock_snapshot_warehouses : scopes
    warehouses ||--o{ stock_snapshot_warehouses : scoped_in
    stock_snapshot_warehouses ||--o{ stock_snapshot_items : bounds_warehouse
    stock_snapshots ||--o{ stock_snapshot_items : contains
    products ||--o{ stock_snapshot_items : snapshot_product
    warehouses ||--o{ stock_movements : ledger
    products ||--o{ stock_movements : moved
    warehouses ||--o{ inventory_discrepancies : alerts

    suppliers ||--o{ purchase_orders : receives
    purchase_orders ||--o{ purchase_order_items : lines
    suppliers ||--o{ purchase_receipts : supplies
    purchase_orders ||--o{ purchase_receipts : fulfilled_by
    purchase_receipts ||--o{ purchase_receipt_items : lines
    products ||--o{ purchase_receipt_items : received

    customers ||--o{ sales : buys
    online_orders ||--o| sales : realized_as
    sales ||--o{ sale_items : lines
    products ||--o{ sale_items : sold

    sales ||--o{ returns : refunded_by
    purchase_receipts ||--o{ returns : returned_to_supplier
    returns ||--o{ return_items : lines
    products ||--o{ return_items : returned
```

### 2.3. Контур интернет-магазина, резервов и финансов

```mermaid
erDiagram
    customers ||--o{ customer_external_links : links
    customers ||--o| customer_metrics : aggregates
    customers ||--o{ online_orders : places
    online_orders ||--o{ online_order_items : lines
    online_orders ||--o{ online_order_status_history : status_log
    online_order_items ||--o| reservations : reserves
    online_orders ||--o{ reservations : has_reserves
    warehouses ||--o{ reservations : allocated_at
    products ||--o{ reservations : reserved_product
    sales ||--o{ reservations : closes_on_fulfill
    reservations ||--o{ reservation_status_history : history

    financial_accounts ||--o{ payments : money_flow
    financial_categories ||--o{ payments : categorizes
    financial_categories ||--o{ financial_entries : classifies
    payments ||--o{ payment_allocations : settles
    financial_obligations ||--o{ payment_allocations : settled_by
```

### 2.4. Контур импорта CloudShop, фоновых задач и аналитики

```mermaid
erDiagram
    sync_runs ||--o{ cloudshop_raw_records : captures
    sync_runs ||--o{ cloudshop_import_results : logs
    sync_runs ||--o{ stock_snapshots : produces
    cloudshop_raw_records ||--o{ cloudshop_import_results : processed_into

    analytics_calc_runs ||--o{ analytics_daily_product_metrics : produces
    analytics_calc_runs ||--o{ analytics_assortment_snapshots : produces
    products ||--o{ analytics_daily_product_metrics : daily_kpi
    products ||--o{ analytics_assortment_snapshots : abc_xyz
    products ||--o{ product_relations : source_product
    products ||--o{ product_relations : related_product
    products ||--o{ unmet_demand_entries : missed_demand
```

---

# 3. Полный каталог таблиц *(разграничение: факт `0001`–`0014` vs цель `0015+`)*

> **Фактически развёрнуто в живой Neon PostgreSQL 18.7 на `2026-12-23`:** применены **14 миграций (`0001`–`0014`)**, существуют **70 доменных/аналитических таблиц** (`45` Stage 1 + `10` Stage 2B.4 + `4` Stage 3A + `3` Stage 3B + `4` Stage 3C + `4` Stage 3D: `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses`; `0014` Stage 4A.1 — аддитивное расширение без новых таблиц; плюс служебная `schema_migrations` = **71 базовая таблица** в схеме `public`), **1 представление** (`v_documents_registry`, включая `stock_transfer`, `inventory_count` и `purchase_order`), **4 пользовательских триггера** (`3` защиты `stock_snapshots*` + `trg_stock_movements_protect_immutable`) и `28` прав RBAC.  
> Таблицы последующих этапов (`Stage 4B.0`–`Stage 5`: **`17` сущностей Контура Н** в `4B.0`/`4D`, **`kkt_registrations`** и **`fiscal_attempts`** в Контуре М `4B`, `cash_*`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_jobs`, `financial_*`, `payments*`, `online_orders*`, `reservations*`, `product_storefront`, `product_relations` и др.) являются **целевой архитектурой (`0015+`)** и в текущей БД ещё **НЕ созданы** (точный список по этапам — в Разделе 9).

| # | Таблица | Контур | Назначение | Этап |
|---|---|---|---|---|
| 1 | `users` | А. Доступ | Сотрудники и учётные записи ERP | Этап 1 |
| 2 | `roles` | А. Доступ | Роли пользователей | Этап 1 |
| 3 | `permissions` | А. Доступ | Справочник прав по разделам и действиям | Этап 1 |
| 4 | `role_permissions` | А. Доступ | Связь ролей и прав (M:N) | Этап 1 |
| 5 | `user_roles` | А. Доступ | Связь сотрудников и ролей (M:N) | Этап 1 |
| 6 | `user_sessions` | А. Доступ | Серверные сессии сотрудников | Этап 1 |
| 7 | `audit_logs` | А. Доступ | Журнал критических действий и изменений | Этап 1 |
| 8 | `system_settings` | А. Доступ | Параметры системы (часовой пояс, пороги, режим) | Этап 1 |
| 9 | `categories` | Б. Каталог | Иерархия категорий (`ext-category` CloudShop) | Этап 1 |
| 10 | `product_tags` | Б. Каталог | Теги (`ext-tags` CloudShop и внутренние метки) | Этап 1 |
| 11 | `product_tag_links` | Б. Каталог | Связь товаров и тегов (M:N) | Этап 1 |
| 12 | `products` | Б. Каталог | Внутренняя учётная карточка товара | Этап 1 |
| 13 | `product_barcodes` | Б. Каталог | Дополнительные штрихкоды товара | Этап 1 |
| 14 | `product_external_links` | Б. Каталог | Внешние ID товара (CloudShop, сайт и др.) | Этап 1 |
| 15 | `product_price_history` | Б. Каталог | История закупочных, розничных, витринных цен и себестоимости | Этап 1 |
| 16 | `product_attributes` | Б. Каталог | Справочник характеристик по категориям | Этап 3 |
| 17 | `product_attribute_values` | Б. Каталог | Значения характеристик конкретного товара | Этап 3 |
| 18 | `product_storefront` | Б. Каталог / Сайт | Витринные данные товара (изолированы от CloudShop) | Этап 3 |
| 19 | `product_suppliers` | Б. Каталог / Закупки | Поставщики товара, артикулы и сроки поставки | Этап 4 |
| 20 | `warehouses` | В. Склад | Склады и торговые точки | Этап 1 |
| 21 | `inventory_balances` | В. Склад | Оперативные остатки (`physical_qty`, `ledger_qty`, `reserved_qty`) | Этап 1 |
| 22 | `stock_snapshots` | В. Склад | Заголовок единого снимка остатков (статус, полнота, базовая точка, запуск) | Этап 1 |
| 23 | `stock_snapshot_warehouses` | В. Склад | Охват складов внутри единого снимка (ссылочная целостность и пустые склады) | Этап 1 |
| 24 | `stock_snapshot_items` | В. Склад | Позиции остатков внутри единого снимка по складам и товарам | Этап 1 |
| 25 | `stock_movements` | В. Склад | Неизменяемый журнал складских движений (`Stock Ledger`) | Этап 1 |
| 26 | `stock_adjustments` | В. Склад | Документы списаний, корректировок и `/documents/changes` | Этап 1 / Stage 3C (`0012`) |
| 27 | `stock_adjustment_items` | В. Склад | Позиции списаний и корректировок | Этап 1 / Stage 3C (`0012`) |
| 28 | `inventory_discrepancies` | В. Склад | Расхождения: конфликты резервов и сверка учёта/импорта/инвентаризаций | Этап 1 / Stage 3C (`0012`) |
| 29 | `inventory_counts` | В. Склад | Документы инвентаризации | Stage 3C (`0012`, развёрнута) |
| 30 | `inventory_count_items` | В. Склад | Позиции пересчёта инвентаризации (вкл. `stock_unknown`) | Stage 3C (`0012`, развёрнута) |
| 31 | `stock_transfers` | В. Склад | Документы перемещений между складами | Stage 3C (`0012`, развёрнута) |
| 32 | `stock_transfer_items` | В. Склад | Позиции перемещений (с переносом FIFO-слоёв) | Stage 3C (`0012`, развёрнута) |
| 33 | `suppliers` | Г. Закупки | Справочник поставщиков (контрагентов поступлений, реквизиты и условия сотрудничества) | Этап 1 / Stage 3D (`0013`, развёрнута) |
| 34 | `purchase_orders` | Г. Закупки | Заказы поставщикам (`draft`/`open`/`partial`/`completed`/`closed_short`/`cancelled`) | Stage 3D (`0013`, развёрнута) |
| 35 | `purchase_order_items` | Г. Закупки | Позиции заказов поставщикам (`qty_ordered`, `qty_received`, `unit_price`) | Stage 3D (`0013`, развёрнута) |
| 36 | `purchase_receipts` | Г. Закупки | Документы поступлений (CloudShop и собственные, связь с `purchase_orders`, `BR-029`) | Этап 1 / Stage 3D (`0013`, развёрнута) |
| 37 | `purchase_receipt_items` | Г. Закупки | Позиции поступлений (`base_unit_cost`, `extra_unit_cost`, `effective_unit_cost`) | Этап 1 / Stage 3D (`0013`, развёрнута) |
| 37a | `purchase_receipt_expenses` | Г. Закупки | Строки дополнительных расходов поступления (`delivery`/`transport`/`packaging`/`customs`/`other`, контрагент) | Stage 3D (`0013`, развёрнута) |
| 38 | `sales` | Д. Продажи | Фактические розничные и онлайн-продажи | Этап 1 / 4 |
| 39 | `sale_items` | Д. Продажи | Строки продаж с ценой, скидкой и себестоимостью | Этап 1 / 4 |
| 40 | `returns` | Д. Продажи | Возвраты от покупателей и возвраты поставщикам | Этап 1 / 4 |
| 41 | `return_items` | Д. Продажи | Строки возвратов и решение по состоянию товара | Этап 1 / 4 |
| 42 | `storefront_api_keys` | Е. Онлайн-магазин | Ключи server-to-server авторизации сайта | Этап 3 |
| 43 | `online_orders` | Е. Онлайн-магазин | Онлайн-заказы (намерение, отдельно от продаж) | Этап 3 |
| 44 | `online_order_items` | Е. Онлайн-магазин | Позиции онлайн-заказа и статус откладывания | Этап 3 |
| 45 | `online_order_status_history` | Е. Онлайн-магазин | История статусов онлайн-заказа | Этап 3 |
| 46 | `reservations` | Е. Онлайн-магазин | Онлайн-резервы (отдельно от движений склада) | Этап 3 |
| 47 | `reservation_status_history` | Е. Онлайн-магазин | История изменений статусов и конфликтов резерва | Этап 3 |
| 48 | `financial_accounts` | Ж. Финансы | Кассы и банковские счета | Этап 4 |
| 49 | `financial_categories` | Ж. Финансы | Статьи доходов и расходов | Этап 4 |
| 50 | `financial_obligations` | Ж. Финансы | Задолженности и предоплаты (взаиморасчёты) | Этап 4 |
| 51 | `payments` | Ж. Финансы | Денежные движения (входящие, исходящие, переводы) | Этап 4 |
| 52 | `payment_allocations` | Ж. Финансы | Разнесение платежей по обязательствам (M:N) | Этап 4 |
| 53 | `financial_entries` | Ж. Финансы | Строго управленческие начисления (`accounting_scope = 'management'`, P&L) | Stage 4C |
| 54 | ~~`tax_rules`~~ *(заменена)* | Н. Налоги ИП (РФ) | Устаревшая заглушка v0.1–v0.9; заменена `17` сущностями **Контура Н** (`10` в `Stage 4B.0` + `7` в `Stage 4D`) и `2` сущностями **Контура М** (`kkt_registrations`, `fiscal_attempts`) | Спроектировано |
| 55 | `customers` | З. Покупатели | Профиль покупателя (без авторизации сайта и CRM) | Этап 1 |
| 56 | `customer_external_links` | З. Покупатели | Внешние ID покупателей (CloudShop, сайт) | Этап 1 |
| 57 | `customer_metrics` | З. Покупатели | Предрассчитанные показатели покупателя | Этап 2 |
| 58 | `sync_runs` | И. CloudShop / Worker | Журнал запусков синхронизации | Этап 1 |
| 59 | `sync_cursors` | И. CloudShop / Worker | Курсоры и прогресс выгрузки истории | Этап 1 |
| 60 | `cloudshop_raw_records` | И. CloudShop / Worker | Неизменяемые сырые JSON-ответы CloudShop | Этап 1 |
| 61 | `cloudshop_import_results` | И. CloudShop / Worker | Результаты нормализации и ошибки по записям | Этап 1 |
| 62 | `background_jobs` | И. CloudShop / Worker | Очередь фоновых задач (`SKIP LOCKED`) | Этап 1 |
| 63 | `worker_heartbeats` | И. CloudShop / Worker | Heartbeat воркеров для раздельного мониторинга | Этап 1 |
| 64 | `media_files` | К. Файлы | Метаданные файлов в хранилище с дедупликацией `sha256` | Этап 1 |
| 65 | `product_images` | К. Файлы | Фото товаров и статус зеркалирования из CloudShop в S3 | Этап 1 |
| 66 | `document_attachments` | К. Файлы | Привязка файлов/сканов к документам | Этап 1 / 4 |
| 67 | `unmet_demand_entries` | Л. Аналитика | Быстрая фиксация неудовлетворённого спроса | Этап 2 |
| 68 | `analytics_calc_runs` | Л. Аналитика | История, формулы и достоверность аналитических расчётов | Этап 1 / 2 |
| 69 | `analytics_daily_product_metrics` | Л. Аналитика | Дневные агрегаты продаж, маржи и остатков | Этап 1 / 2 |
| 70 | `analytics_assortment_snapshots` | Л. Аналитика | Срезы ABC/XYZ, оборачиваемости, прогноза дефицита | Этап 2 |
| 71 | `product_relations` | Л. Аналитика | Связи товаров (статистика отдельно от техсовместимости) | Этап 5 |
| 72 | `internal_notes` | Л. Аналитика | Внутренние аналитические заметки сотрудников | Этап 1 |
| 73 | `cash_registers` | М. Касса | Кассовые аппараты (целевой этап) | Этап 5 |
| 74 | `cash_shifts` | М. Касса | Кассовые смены | Этап 5 |
| 75 | `cash_shift_operations` | М. Касса | Внесения и изъятия наличных по смене | Этап 5 |
| VIEW | `v_documents_registry` | Представление | Единый реестр документов поверх профильных таблиц (фактически развёрнуто на `0013`: `purchase_receipt`, `sale`, `return`, `stock_adjustment`, `stock_transfer`, `inventory_count`, **`purchase_order`**; далее Stage 4C → `+ payment`, Stage 5 → `+ online_order`) | Этап 1 / Stage 3C (`0012`) / Stage 3D (`0013`) / 4C–5 |

---

# 4. Детальная схема таблиц (поля, ключи, ограничения, индексы)

## Контур А. Пользователи, роли, сессии и аудит

### `users` (Этап 1)
Учётные записи сотрудников ERP. Покупатели интернет-магазина здесь **не хранятся**.

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Внутренний ID сотрудника |
| `email` | `TEXT` | `NOT NULL, UNIQUE` | Логин / рабочий email (в нижнем регистре) |
| `full_name` | `TEXT` | `NOT NULL` | ФИО сотрудника |
| `phone` | `TEXT` | `NULL` | Рабочий телефон |
| `password_hash` | `TEXT` | `NOT NULL` | Хеш пароля (`argon2id` / `scrypt`) |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Активность доступа |
| `external_cloudshop_id` | `TEXT` | `NULL, UNIQUE` | Опциональная привязка к `actor.id` CloudShop |
| `last_login_at` | `TIMESTAMPTZ` | `NULL` | Дата последнего входа |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Дата создания |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Дата обновления |

- **Индексы:** `UNIQUE (lower(email))` — регистронезависимая авторизация; `INDEX (is_active)` — фильтр активных сотрудников.

### `roles`, `permissions`, `role_permissions`, `user_roles` (Этап 1)
- **`roles`**: `id UUID PK`, `code TEXT NOT NULL UNIQUE` (`owner`, `admin`, `manager`, `seller`, `warehouse`, `finance`), `name TEXT NOT NULL`, `is_system BOOLEAN NOT NULL DEFAULT FALSE`, `created_at TIMESTAMPTZ`.
- **`permissions`**: `id UUID PK`, `code TEXT NOT NULL UNIQUE` (например, `products.read`, `documents.post`, `reservations.release_manual`, `finance.read`, `settings.manage`), `module TEXT NOT NULL`, `description TEXT`.
- **`role_permissions`**: `role_id UUID FK -> roles(id) ON DELETE CASCADE`, `permission_id UUID FK -> permissions(id) ON DELETE CASCADE`, `PK (role_id, permission_id)`.
- **`user_roles`**: `user_id UUID FK -> users(id) ON DELETE CASCADE`, `role_id UUID FK -> roles(id) ON DELETE RESTRICT`, `assigned_by_user_id UUID NULL FK -> users(id)`, `assigned_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `PK (user_id, role_id)`.
- **Индексы:** `INDEX role_permissions(permission_id)`, `INDEX user_roles(role_id)`.

### `user_sessions` (Этап 1)
Серверные сессии сотрудников в PostgreSQL (переживают рестарт контейнера).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID сессии |
| `user_id` | `UUID` | `NOT NULL, FK -> users(id) ON DELETE CASCADE` | Сотрудник |
| `token_hash` | `TEXT` | `NOT NULL, UNIQUE` | SHA-256 хеш cookie-токена (сам токен не хранится) |
| `ip_address` | `INET` | `NULL` | IP входа |
| `user_agent` | `TEXT` | `NULL` | Браузер/устройство |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | Срок истечения сессии |
| `revoked_at` | `TIMESTAMPTZ` | `NULL` | Время принудительного выхода |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время создания |

- **Индексы:** `INDEX (user_id, expires_at)` — отзыв всех сессий пользователя; `INDEX (expires_at) WHERE revoked_at IS NULL` — очистка истёкших сессий воркером.

### `audit_logs` (Этап 1)
Неизменяемый журнал действий (append-only).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID записи аудита |
| `actor_user_id` | `UUID` | `NULL, FK -> users(id) ON DELETE SET NULL` | Кто выполнил (`NULL` для системных задач) |
| `source` | `TEXT` | `NOT NULL` | `web_ui`, `api`, `worker`, `storefront_api` |
| `action` | `TEXT` | `NOT NULL` | Например `document.post`, `reservation.release_manual`, `role.assign` |
| `entity_type` | `TEXT` | `NOT NULL` | Тип сущности (`product`, `sale`, `reservation`, ...) |
| `entity_id` | `UUID` | `NULL` | ID затронутого объекта |
| `old_values` | `JSONB` | `NULL` | Состояние до изменения |
| `new_values` | `JSONB` | `NULL` | Состояние после изменения |
| `result` | `TEXT` | `NOT NULL` | `success` \| `denied` \| `error` |
| `request_id` | `TEXT` | `NULL` | Идентификатор HTTP-запроса/задачи |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время события (UTC) |

- **Индексы:** `INDEX (entity_type, entity_id, created_at DESC)` — история объекта в карточке; `INDEX (actor_user_id, created_at DESC)` — активность сотрудника; `INDEX (created_at DESC)` — общий журнал.

### `system_settings` (Этап 1)
| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `key` | `TEXT` | `PK` | Ключ настройки (`store_timezone`, `erp_accounting_mode`, `reservation_ttl_minutes`, `stock_freshness_threshold_minutes`, `cloudshop_poll_interval_sec`, `default_currency`) |
| `value` | `JSONB` | `NOT NULL` | Значение параметра |
| `description` | `TEXT` | `NULL` | Пояснение |
| `updated_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Кто изменил |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время изменения |

---

## Контур Б. Товары, каталог и витрина

### `categories` (Этап 1)
Дерево категорий (в CloudShop соответствует `ext-category` / группам `_parent`).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Внутренний ID категории |
| `parent_id` | `UUID` | `NULL, FK -> categories(id) ON DELETE RESTRICT` | Родительская категория |
| `name` | `TEXT` | `NOT NULL` | Название категории |
| `slug` | `TEXT` | `NULL, UNIQUE` | URL-слаг (для сайта, Этап 3) |
| `sort_order` | `INTEGER` | `NOT NULL DEFAULT 0` | Порядок сортировки |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Активность |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_id` | `TEXT` | `NULL` | Внешний ID категории |
| `external_uuid` | `TEXT` | `NULL` | Внешний UUID (CloudShop) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Обновлено |

- **Ограничения и индексы:** `UNIQUE (source, external_id) WHERE external_id IS NOT NULL`; `INDEX (parent_id, sort_order)` — построение дерева категорий.

### `product_tags` и `product_tag_links` (Этап 1)
Соответствуют `ext-tags` (категориям CloudShop) и внутренним меткам ERP.
- **`product_tags`**: `id UUID PK`, `name TEXT NOT NULL`, `source TEXT NOT NULL`, `UNIQUE (source, lower(name))`, `created_at TIMESTAMPTZ`.
- **`product_tag_links`**: `product_id UUID FK -> products(id) ON DELETE CASCADE`, `tag_id UUID FK -> product_tags(id) ON DELETE CASCADE`, `PK (product_id, tag_id)`.
- **Индексы:** `INDEX product_tag_links(tag_id)` — фильтрация каталога по тегу.

### `products` (Этап 1 — развёрнута; Stage 3B — расширение брендами, вариантами и `erp_managed_fields`)
Единая учётная карточка SKU. На Этапе 1 развёрнута плоская модель (`6 574` записей). **На Stage 3B без ломки плоских SKU и без дублирования учётных таблиц** добавляется обязательная поддержка родительских карточек и модификаций/вариантов, справочника брендов и защиты ERP-управляемых полей.

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Единый внутренний ID товара/варианта ERP |
| `category_id` | `UUID` | `NULL, FK -> categories(id) ON DELETE SET NULL` | Основная категория |
| `brand_id` *(Stage 3B)* | `UUID` | `NULL, FK -> brands(id) ON DELETE SET NULL` | Бренд/производитель |
| `product_kind` *(Stage 3B)* | `TEXT` | `NOT NULL DEFAULT 'simple', CHECK (product_kind IN ('simple', 'parent_template', 'variant'))` | Тип карточки: `simple` (обычный SKU — все `6 574` текущих записей по умолчанию), `parent_template` (родительская группирующая карточка без собственных остатков/движений), `variant` (конкретная модификация-SKU со своими остатками, ценой, штрихкодом и FIFO-слоями) |
| `parent_product_id` *(Stage 3B)* | `UUID` | `NULL, FK -> products(id) ON DELETE RESTRICT` | Ссылка на родительский `parent_template` (заполнена строго и только для `product_kind = 'variant'`; многоуровневая вложенность запрещена) |
| `variant_attributes` *(Stage 3B)* | `JSONB` | `NULL` | Оси модификации варианта (например `{"caliber": "6.35", "barrel_length_mm": 550, "stock_material": "walnut"}`) |
| `erp_managed_fields` *(Stage 3B)* | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` | Список полей карточки (напр. `["name", "retail_price", "category_id"]`), изменённых в ERP и защищённых от перезаписи в День X по Матрице владения данными |
| `name` | `TEXT` | `NOT NULL` | Учётное наименование |
| `description` | `TEXT` | `NULL` | Учётное описание |
| `sku` | `TEXT` | `NULL` | Артикул (`sku` в CloudShop; не считается гарантированно уникальным; если отсутствует, интерфейс отображает `external_code`) |
| `primary_barcode` | `TEXT` | `NULL` | Основной штрихкод (не считается гарантированно уникальным) |
| `external_code` | `TEXT` | `NULL` | Внешний код товара (`code` в CloudShop; отображается в интерфейсе при отсутствии `sku`) |
| `plu_code` | `TEXT` | `NULL` | PLU-код (`plu_code` в CloudShop) |
| `unit` | `TEXT` | `NOT NULL DEFAULT 'pcs'` | Единица измерения |
| `weight_kg` | `NUMERIC(10, 4)` | `NULL` | Вес (кг) |
| `dimensions_cm` | `JSONB` | `NULL` | Габариты `{length, width, height}` |
| `retail_price` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Актуальная розничная цена (владелец после запуска — исключительно ERP, `BR-011`) |
| `retail_discount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Текущая скидка из карточки |
| `last_purchase_price` | `NUMERIC(14, 2)` | `NULL` | Последняя известная закупочная цена (из поступлений) |
| `last_cost` | `NUMERIC(14, 2)` | `NULL` | Последняя известная/справочная себестоимость (не подменяет партионный FIFO) |
| `strategic_role` *(Stage 2B.4.2)* | `TEXT` | `NOT NULL DEFAULT 'standard'` | Стратегическая роль (`core`/`strategic`/`long_tail`/`complementary`/`seasonal`/`experimental`/`standard`) |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Активен ли товар в ERP |
| `is_deleted_externally` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Помечен удалённым в CloudShop (`/product/deleted`), история в ERP сохраняется |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_meta` | `JSONB` | `NULL` | Необязательные метаданные источника (`packs`, `is_variable`, `variation`, `components`) |
| `last_raw_record_id` | `UUID` | `NULL, FK -> cloudshop_raw_records(id)` | Ссылка на последний сырой JSON импорта |
| `external_updated_at` | `TIMESTAMPTZ` | `NULL` | Время последнего изменения в CloudShop |
| `archived_at` | `TIMESTAMPTZ` | `NULL` | Архивация в ERP |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Обновлено |

- **Дополнительные инварианты вариантов (Stage 3B):**
  - `CHECK ((product_kind = 'variant' AND parent_product_id IS NOT NULL AND parent_product_id <> id) OR (product_kind IN ('simple', 'parent_template') AND parent_product_id IS NULL))`;
  - триггер/серверная проверка: `parent_product_id` обязан ссылаться на запись с `product_kind = 'parent_template'` (исключает 2+ уровней вложенности);
  - серверный инвариант в движке склада/документов: `parent_template` не допускается в строки `stock_movements`, `inventory_balances`, `sale_items`, `purchase_receipt_items` и `inventory_cost_layers` — все количественные и стоимостные операции ведутся строго на `simple` или `variant` (благодаря чему **все существующие таблицы ERP и аналитики работают с вариантами нативно без дублирования**).
- **Таблица `brands` (Stage 3B):** `id UUID PK`, `name TEXT NOT NULL`, `slug TEXT NULL UNIQUE`, `country TEXT NULL`, `description TEXT NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`; `UNIQUE (lower(name))`.
- **Индексы `products`:**
  - `INDEX (category_id, is_active)` — фильтрация каталога по категориям;
  - `INDEX (brand_id, is_active) WHERE brand_id IS NOT NULL` *(Stage 3B)*;
  - `INDEX (parent_product_id) WHERE parent_product_id IS NOT NULL` *(Stage 3B)* — быстрая выборка всех вариантов родительского товара;
  - `INDEX (product_kind, is_active)` *(Stage 3B)*;
  - `INDEX (lower(sku)) WHERE sku IS NOT NULL` — быстрый поиск по артикулу;
  - `INDEX (lower(external_code)) WHERE external_code IS NOT NULL` — быстрый поиск по внешнему коду товара (`code` в CloudShop);
  - `INDEX (primary_barcode) WHERE primary_barcode IS NOT NULL` — быстрый поиск по сканеру штрихкода;
  - `GIN (name gin_trgm_ops)` (расширение `pg_trgm`) — быстрый нечёткий/подстрочный поиск по названию;
  - `INDEX (is_active, is_deleted_externally)` — отбор актуальных позиций.

### `product_barcodes` (Этап 1)
Дополнительные штрихкоды (упаковки, разные партии, коды поставщиков).
- `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `barcode TEXT NOT NULL`, `barcode_type TEXT NULL` (`ean13`, `code128`, `internal`), `is_primary BOOLEAN NOT NULL DEFAULT FALSE`, `source TEXT NOT NULL`, `created_at TIMESTAMPTZ`.
- **Ограничения и индексы:** `UNIQUE (product_id, barcode)` — без дублей внутри одной карточки; `INDEX (barcode)` — мгновенный поиск по штрихкоду (без глобального `UNIQUE`, так как в источниках возможны дубли между товарами).

### `product_external_links` (Этап 1)
Единый реестр внешних идентификаторов товара (основной ключ сопоставления при импорте).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID связи |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id) ON DELETE CASCADE` | Товар ERP |
| `source` | `TEXT` | `NOT NULL` | `cloudshop`, `storefront`, др. каналы |
| `external_id` | `TEXT` | `NOT NULL` | Внешний ID в системе-источнике |
| `external_uuid` | `TEXT` | `NULL` | Внешний UUID (если есть в источнике) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |

- **Ограничения и индексы:** `UNIQUE (source, external_id)` — главный ключ идемпотентности импорта; `UNIQUE (product_id, source)` — один внешний ID источника на товар.

### `product_price_history` (Этап 1)
Неизменяемый журнал истории всех видов цен (чтобы изменение текущей цены не искажало прошлые отчёты).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID записи |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id) ON DELETE RESTRICT` | Товар |
| `warehouse_id` | `UUID` | `NULL, FK -> warehouses(id)` | Склад/точка (`NULL` для базовой цены, заполнено для `store_prices`) |
| `price_type` | `TEXT` | `NOT NULL` | `retail`, `storefront`, `purchase`, `cost` |
| `price` | `NUMERIC(14, 2)` | `NOT NULL` | Значение цены |
| `currency` | `CHAR(3)` | `NOT NULL DEFAULT 'RUB'` | Валюта |
| `effective_from` | `TIMESTAMPTZ` | `NOT NULL` | С какого момента действует |
| `source` | `TEXT` | `NOT NULL` | `cloudshop_catalog`, `cloudshop_purchase`, `cloudshop_movement`, `erp_manual`, `erp_doc` |
| `source_document_type` | `TEXT` | `NULL` | Тип документа-основания |
| `source_document_id` | `UUID` | `NULL` | ID документа-основания |
| `changed_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Кто изменил |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Когда записано |

- **Индексы:** `INDEX (product_id, price_type, effective_from DESC)` — получение цены на любую историческую дату и график динамики цены.

### `product_storefront` (Этап 3)
Витринные данные товара для интернет-магазина (1:1 к `products`). **Импорт CloudShop никогда не изменяет эту таблицу.**

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `product_id` | `UUID` | `PK, FK -> products(id) ON DELETE CASCADE` | Связь 1:1 с учётным товаром |
| `is_published` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Публикуется ли на сайте |
| `slug` | `TEXT` | `NULL, UNIQUE` | ЧПУ-идентификатор на сайте |
| `storefront_title` | `TEXT` | `NULL` | Витринное название (если отличается от учётного) |
| `storefront_description` | `TEXT` | `NULL` | Витринное описание |
| `seo_title` | `TEXT` | `NULL` | SEO Title |
| `seo_description` | `TEXT` | `NULL` | SEO Description |
| `price_mode` | `TEXT` | `NOT NULL DEFAULT 'inherit_retail'` | `inherit_retail` \| `manual_override` |
| `storefront_price` | `NUMERIC(14, 2)` | `NULL` | Специальная цена сайта (при `manual_override`) |
| `compare_at_price` | `NUMERIC(14, 2)` | `NULL` | Старая (зачёркнутая) цена на витрине |
| `image_order` | `JSONB` | `NULL` | Массив `product_image_id` в порядке вывода на сайте |
| `last_synced_to_site_at` | `TIMESTAMPTZ` | `NULL` | Последняя успешная отправка на сайт |
| `updated_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Кто обновил витрину |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время обновления |

- **Индексы:** `INDEX (is_published, updated_at DESC)` — инкрементальная выгрузка опубликованного каталога на сайт; `UNIQUE (slug) WHERE slug IS NOT NULL`.

### `product_attributes` и `product_attribute_values` (Этап 3)
Гибкие характеристики категорий и товаров.
- **`product_attributes`**: `id UUID PK`, `category_id UUID NULL FK -> categories(id)`, `code TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `data_type TEXT NOT NULL` (`text`, `number`, `boolean`, `enum`), `unit TEXT NULL`, `allowed_values JSONB NULL`, `is_filterable_on_site BOOLEAN NOT NULL DEFAULT FALSE`, `sort_order INTEGER NOT NULL DEFAULT 0`.
- **`product_attribute_values`**: `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `attribute_id UUID NOT NULL FK -> product_attributes(id) ON DELETE CASCADE`, `value_text TEXT NULL`, `value_number NUMERIC(14, 4) NULL`, `value_boolean BOOLEAN NULL`, `UNIQUE (product_id, attribute_id)`.
- **Индексы:** `INDEX (attribute_id, value_text)` и `INDEX (attribute_id, value_number)` — фасетная фильтрация каталога и сайта.

### `product_suppliers` (Этап 4)
Связь товаров с поставщиками (`N:M`).
- `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `supplier_id UUID NOT NULL FK -> suppliers(id) ON DELETE CASCADE`, `supplier_sku TEXT NULL`, `last_purchase_price NUMERIC(14, 2) NULL`, `lead_time_days INTEGER NULL`, `is_preferred BOOLEAN NOT NULL DEFAULT FALSE`, `updated_at TIMESTAMPTZ`.
- **Ограничения и индексы:** `UNIQUE (product_id, supplier_id)`; `INDEX (supplier_id, supplier_sku)` — сопоставление артикулов накладных поставщика.

---

## Контур В. Склад и остатки

### `warehouses` (Этап 1)
| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Внутренний ID склада / торговой точки |
| `code` | `TEXT` | `NOT NULL, UNIQUE` | Код склада (`main`) |
| `name` | `TEXT` | `NOT NULL` | Наименование |
| `address` | `TEXT` | `NULL` | Адрес |
| `is_default` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Склад по умолчанию |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Активность |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_id` | `TEXT` | `NULL` | ID склада в CloudShop (`GET /stores`) |
| `external_uuid` | `TEXT` | `NULL` | UUID склада в CloudShop |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |

- **Ограничения:** `UNIQUE (source, external_id) WHERE external_id IS NOT NULL`; частичный `UNIQUE (is_default) WHERE is_default = TRUE`.

### `inventory_balances` (Этап 1)
Оперативная таблица текущих остатков по `(warehouse_id, product_id)`. Не редактируется напрямую пользователем — обновляется только через синхронизацию CloudShop (в переходный период) или атомарно при записи в `stock_movements` / `reservations`.

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID строки остатка |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id)` | Товар |
| `physical_qty` | `NUMERIC(14, 3)` | `NOT NULL DEFAULT 0` | Актуальный физический остаток (в переходный период — из CloudShop; после контролируемого cutover — равен `ledger_qty`) |
| `ledger_qty` | `NUMERIC(14, 3)` | `NOT NULL DEFAULT 0` | Расчётный остаток (от действующего завершённого полного базового снимка `stock_snapshots` + `SUM(stock_movements)`) для контроля расхождений |
| `reserved_qty` | `NUMERIC(14, 3)` | `NOT NULL DEFAULT 0, CHECK (reserved_qty >= 0)` | Сумма активных/подтверждённых онлайн-резервов ERP |
| `pending_external_outflow_qty` | `NUMERIC(14, 3)` | `NOT NULL DEFAULT 0, CHECK (pending_external_outflow_qty >= 0)` | Онлайн-реализации ERP (`channel = 'online_store'`), уже отгруженные/снятые с резерва в ERP, но ещё не подтверждённые в `physical_qty` CloudShop (в переходном режиме; после cutover всегда `0`) |
| `external_synced_at` | `TIMESTAMPTZ` | `NULL` | Время последнего успешного и валидного обновления остатка из CloudShop |
| `external_sync_status` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | Статус синхронизации остатка (`ok`, `missing_in_payload`, `invalid_payload`, `stale`, `unknown`) — защита от обнуления при неполных ответах API |
| `external_sync_note` | `TEXT` | `NULL` | Детали предупреждения/ошибки синхронизации остатка |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время обновления строки |

- **Формула доступного для онлайн-заказа количества (`available_online_qty`):**
  - В переходном режиме (`erp_accounting_mode = 'cloudshop_transition'`): `GREATEST(0, physical_qty - reserved_qty - pending_external_outflow_qty)` (и только при `external_sync_status = 'ok'` и соблюдении порога свежести `external_synced_at`).
  - В собственном режиме ERP (после контролируемого cutover, `erp_accounting_mode = 'erp_master'`): `pending_external_outflow_qty = 0`, физический остаток уменьшается атомарно в транзакции реализации, формула сводится к `GREATEST(0, physical_qty - reserved_qty)`.
- **Ограничения и индексы:**
  - `UNIQUE (warehouse_id, product_id)` — **ключ строки для `SELECT ... ORDER BY product_id FOR UPDATE`** при резервировании;
  - `INDEX (warehouse_id, physical_qty)` — отбор дефицитных/нулевых остатков;
  - `INDEX (warehouse_id) WHERE (reserved_qty + pending_external_outflow_qty) > physical_qty` — мгновенное выявление конфликтов резервов и неотражённых отгрузок;
  - `INDEX (warehouse_id) WHERE physical_qty <> ledger_qty` — мгновенное выявление расхождений с журналом движений;
  - `INDEX (warehouse_id, external_sync_status) WHERE external_sync_status <> 'ok'` — контроль сомнительных/неподтверждённых остатков.

### `stock_snapshots`, `stock_snapshot_warehouses` и `stock_snapshot_items` (Этап 1)
Единая модель «заголовок снимка + охват складов + строки позиций» для фиксации начального снимка остатков на дату подключения ERP (`initial_cloudshop`), периодических контрольных срезов (`periodic_checkpoint`) и контрольного снимка перехода (`transition_cutover`). Снимок не подменяет собой историю движений `stock_movements`.

#### Заголовок единого снимка — `stock_snapshots`

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Единый идентификатор снимка остатков |
| `snapshot_type` | `TEXT` | `NOT NULL` | `initial_cloudshop` \| `periodic_checkpoint` \| `transition_cutover` |
| `status` | `TEXT` | `NOT NULL DEFAULT 'in_progress'` | `in_progress` (формируется) \| `completed` (технически завершён) \| `completed_with_errors` (завершён с ошибками/пропусками) \| `cancelled` (отменён) |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `started_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Дата и время начала формирования снимка |
| `completed_at` | `TIMESTAMPTZ` | `NULL` | Дата и время фиксации/закрытия снимка (для `completed` — временная граница отсечки для сверки со `stock_movements`) |
| `source_pagination_completed` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Подтверждение процессом импорта/формирования, что обход всех страниц/запросов источника завершён без обрывов и усечения |
| `is_complete` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Подтверждённая завершённость процедуры формирования снимка (отдельно от технического статуса `completed` и от активации `is_active_baseline`). Для `initial_cloudshop` означает отсутствие пропущенных позиций (`missing_items_count = 0`) и ошибок обработки (`error_items_count = 0`), но **не означает**, что известен физический остаток каждой позиции при `unknown_stock_items_count > 0`; для `transition_cutover` дополнительно обязательно `unknown_stock_items_count = 0` |
| `is_active_baseline` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Признак единственной действующей базовой исходной точки складского учёта (глобально не более одной на всю БД) |
| `expected_items_count` | `INTEGER` | `NULL` | Ожидаемое количество позиций `(склад × товар)` в охвате снимка (если известно источнику/каталогу; `NULL`, если внешний API не отдаёт достоверный total заранее) |
| `processed_items_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Общее число обработанных позиций в снимке |
| `valid_items_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Число позиций с подтверждённым остатком (`capture_status = 'ok'`) |
| `unknown_stock_items_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Число позиций, присутствующих в снимке, по которым остаток неизвестен даже после точечного `GET /product/{id}` (`capture_status = 'stock_unknown'`, `qty = NULL`, не приравнивается к нулю) |
| `missing_items_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Число позиций, по которым товар или склад отсутствовал в снимке (`capture_status IN ('missing_warehouse_in_payload', 'missing_product_in_payload')`, не приравнивается к нулю) |
| `error_items_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Число позиций с ошибкой схемы или обработки (`capture_status = 'invalid_payload'`) |
| `sync_run_id` | `UUID` | `NULL, FK -> sync_runs(id)` | Связь с общим запуском импорта/синхронизации |
| `created_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Инициатор (для ручного контрольного среза или процедуры `transition_cutover`) |
| `note` | `TEXT` | `NULL` | Комментарий, причина ошибок или отмены |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время создания заголовка |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время последнего обновления статуса / переключения `is_active_baseline` |

- **Ограничения и индексы `stock_snapshots` (гарантии PostgreSQL):**
  - `CHECK (snapshot_type IN ('initial_cloudshop', 'periodic_checkpoint', 'transition_cutover'))` и `CHECK (status IN ('in_progress', 'completed', 'completed_with_errors', 'cancelled'))`;
  - `CHECK (processed_items_count >= 0 AND valid_items_count >= 0 AND unknown_stock_items_count >= 0 AND missing_items_count >= 0 AND error_items_count >= 0 AND (expected_items_count IS NULL OR expected_items_count >= 0))` — все счётчики строго неотрицательны;
  - `CHECK (processed_items_count = valid_items_count + unknown_stock_items_count + missing_items_count + error_items_count)` — строгая арифметическая согласованность всех пяти счётчиков;
  - `CHECK ((status = 'in_progress' AND completed_at IS NULL) OR (status <> 'in_progress' AND completed_at IS NOT NULL))` — незавершённый снимок не имеет `completed_at`, любой закрытый снимок обязан иметь время фиксации/закрытия;
  - `CHECK (NOT is_complete OR (status = 'completed' AND source_pagination_completed = TRUE AND missing_items_count = 0 AND error_items_count = 0 AND (expected_items_count IS NULL OR processed_items_count = expected_items_count) AND (snapshot_type <> 'transition_cutover' OR unknown_stock_items_count = 0)))` — **строгий инвариант полноты (решение Б-1)**:
    - при `is_complete = TRUE` для любого типа снимка гарантируются `status = 'completed'`, завершённая пагинация/выборка (`source_pagination_completed = TRUE`), `missing_items_count = 0`, `error_items_count = 0`, а при заданном `expected_items_count` — точное совпадение `processed_items_count = expected_items_count`;
    - для `initial_cloudshop` наличие `unknown_stock_items_count > 0` само по себе **не блокирует** `is_complete = TRUE` и `is_active_baseline = TRUE` (все товары охвачены без пропусков и ошибок, а позиции со `stock_unknown` получают `qty = NULL`, `inventory_balances.external_sync_status = 'unknown'`, не обнуляют прежний подтверждённый `physical_qty` и не допускаются к онлайн-резервированию до получения достоверного остатка);
    - для `transition_cutover` сохраняется строгое требование **`unknown_stock_items_count = 0`** (следовательно, `valid_items_count = processed_items_count`).
  - `CHECK (NOT is_active_baseline OR (status = 'completed' AND is_complete = TRUE AND snapshot_type IN ('initial_cloudshop', 'transition_cutover')))` — **разделение технического завершения и пригодности в качестве базовой точки**: ни неполный, ни неуспешный, ни `periodic_checkpoint` снимок не может стать действующей базой;
  - **глобальный частичный уникальный индекс единственной активной базовой точки:** `CREATE UNIQUE INDEX uq_stock_snapshots_single_active_baseline ON stock_snapshots ((1)) WHERE is_active_baseline = TRUE` — **жёсткая гарантия PostgreSQL**, что во всей БД в любой момент времени может существовать **не более одного** снимка с `is_active_baseline = TRUE` (невозможно одновременное действие `initial_cloudshop` и `transition_cutover` в расчёте `ledger_qty`);
  - частичный `UNIQUE (snapshot_type) WHERE snapshot_type = 'initial_cloudshop' AND status = 'completed' AND is_complete = TRUE` — запрещает создание второго завершённого полного начального снимка `initial_cloudshop` даже после того, как при cutover исходный `initial_cloudshop` переведён в `is_active_baseline = FALSE` (при этом неуспешные попытки `completed_with_errors` / `cancelled` не блокируют повторное чистое снятие новым снимком с новым `id`);
  - частичный `UNIQUE (snapshot_type) WHERE status = 'in_progress'` — защита от параллельного формирования двух конкурирующих снимков одного типа;
  - `INDEX (snapshot_type, status, started_at DESC)` — поиск действующего снимка и истории всех попыток;
  - `INDEX (sync_run_id) WHERE sync_run_id IS NOT NULL`.

#### Охват складов снимка — `stock_snapshot_warehouses` (Этап 1)
Выделена вместо `JSONB`-массива `warehouse_ids`, поскольку PostgreSQL не поддерживает нативный `FOREIGN KEY` на элементы JSONB-массива, не гарантирует уникальность его элементов без сложных проверок и не позволяет ограничить строки `stock_snapshot_items` составным внешним ключом на охват складов снимка.

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `snapshot_id` | `UUID` | `NOT NULL, FK -> stock_snapshots(id) ON DELETE RESTRICT` | Ссылка на единый снимок остатков |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id) ON DELETE RESTRICT` | Склад, включённый в охват снимка |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время включения склада в охват |

- **Ограничения и индексы `stock_snapshot_warehouses`:**
  - `PRIMARY KEY (snapshot_id, warehouse_id)` — нативно гарантирует отсутствие дублей складов внутри одного снимка и сохраняет факт охвата склада даже при 0 товарных позиций по этому складу;
  - `FOREIGN KEY (warehouse_id) REFERENCES warehouses(id) ON DELETE RESTRICT` — гарантирует существование каждого склада в `warehouses` и запрещает удаление склада, попавшего в снимок;
  - `INDEX (warehouse_id)` — обратный поиск снимков по складу.

#### Строки позиций снимка — `stock_snapshot_items` (Этап 1)

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID строки снимка |
| `snapshot_id` | `UUID` | `NOT NULL, FK -> stock_snapshots(id) ON DELETE RESTRICT` | Ссылка на единый снимок остатков |
| `warehouse_id` | `UUID` | `NOT NULL` | Склад (связан составным FK с `stock_snapshot_warehouses`) |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id)` | Товар |
| `qty` | `NUMERIC(14, 3)` | `NULL` | Зафиксированный остаток (`NULL` при любом `capture_status <> 'ok'`, включая `stock_unknown` — неизвестный остаток и отсутствие позиции **никогда не** подменяются нулём) |
| `capture_status` | `TEXT` | `NOT NULL DEFAULT 'ok'` | `ok` \| `stock_unknown` (товар присутствует в снимке, но остаток неизвестен даже после `GET /product/{id}`) \| `missing_warehouse_in_payload` \| `missing_product_in_payload` (товар/склад отсутствует в снимке) \| `invalid_payload` |
| `unit_cost` | `NUMERIC(14, 2)` | `NULL` | Учётная себестоимость на дату снимка (если известна) |
| `raw_payload_id` | `UUID` | `NULL, FK -> cloudshop_raw_records(id)` | Ссылка на сырой JSON ответа CloudShop для прослеживаемости |
| `note` | `TEXT` | `NULL` | Детали пропуска, неизвестного остатка или ошибки по позиции |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время фиксации строки |

- **Ограничения и индексы `stock_snapshot_items`:**
  - `FOREIGN KEY (snapshot_id, warehouse_id) REFERENCES stock_snapshot_warehouses(snapshot_id, warehouse_id) ON DELETE RESTRICT` — **жёсткая гарантия PostgreSQL**: невозможно записать позицию остатка для склада, не включённого в охват данного снимка (строгий DAG, без циклов);
  - `CHECK (capture_status IN ('ok', 'stock_unknown', 'missing_warehouse_in_payload', 'missing_product_in_payload', 'invalid_payload'))`;
  - `CHECK ((capture_status = 'ok' AND qty IS NOT NULL) OR (capture_status <> 'ok' AND qty IS NULL))` — гарантирует `qty IS NOT NULL` исключительно для `capture_status = 'ok'` и запрещает подмену неизвестного остатка (`stock_unknown`) или отсутствующей позиции фиктивным нулём;
  - `UNIQUE (snapshot_id, warehouse_id, product_id)` — защита от дублей внутри одного снимка при ретрае страницы;
  - `INDEX (snapshot_id, capture_status)` — быстрый отбор проблемных/неизвестных/отсутствующих позиций и быстрая сверка счётчиков при финализации снимка;
  - `INDEX (warehouse_id, product_id, snapshot_id)` — получение базового значения по конкретному товару и складу.

#### Механизм технической неизменяемости на уровне PostgreSQL (триггеры)
Защита завершённых снимков обеспечивается не только текстом регламента, а непосредственно триггерами PostgreSQL (`BEFORE INSERT / UPDATE / DELETE`):
1. **Триггер на заголовке — `trg_stock_snapshots_protect_finalized` (`BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshots`):**
   - **Физический `DELETE`:** **запрещён всегда** (`RAISE EXCEPTION`) — любой снимок (`completed`, `completed_with_errors`, `cancelled` и рабочий `in_progress`, который закрывается переводом в `cancelled`) сохраняется в истории.
   - **`INSERT` (создание нового снимка):** разрешено создавать новую запись **только** в рабочем статусе `status = 'in_progress'` (`is_complete = FALSE`, `is_active_baseline = FALSE`, `completed_at IS NULL`); прямая вставка строки сразу в закрытом статусе (`completed`, `completed_with_errors`, `cancelled`) **запрещена** (`RAISE EXCEPTION`), чтобы ни один снимок не мог обойти проверку счётчиков и охвата складов при закрытии.
   - **`UPDATE` при `OLD.status = 'in_progress'` (этап формирования и закрытия):**
     - пока `NEW.status = 'in_progress'`, разрешено обновление промежуточных счётчиков, `source_pagination_completed`, `note`, `updated_at`;
     - при **любом** переходе из `OLD.status = 'in_progress'` в закрытый статус (`NEW.status IN ('completed', 'completed_with_errors', 'cancelled')`) — в том же `UPDATE`, который закрывает снимок — триггер **обязательно** проверяет в БД точное совпадение всех пяти счётчиков заголовка с фактическим составом строк `stock_snapshot_items` по `snapshot_id = NEW.id`:
       - `NEW.processed_items_count = COUNT(*)` (общее количество строк);
       - `NEW.valid_items_count = COUNT(*) FILTER (WHERE capture_status = 'ok')`;
       - `NEW.unknown_stock_items_count = COUNT(*) FILTER (WHERE capture_status = 'stock_unknown')`;
       - `NEW.missing_items_count = COUNT(*) FILTER (WHERE capture_status IN ('missing_warehouse_in_payload', 'missing_product_in_payload'))`;
       - `NEW.error_items_count = COUNT(*) FILTER (WHERE capture_status = 'invalid_payload')`.
       Для `completed` и `completed_with_errors` проверка выполняется обязательно по фактически записанным строкам; для `cancelled` также фиксируются достоверные счётчики фактически обработанных строк (если снимок отменён до записи каких-либо строк, корректно проходят нулевые значения `0/0/0/0/0`).
     - дополнительно при `NEW.status = 'completed'` (и при `NEW.is_complete = TRUE`) триггер проверяет наличие минимум одного склада в `stock_snapshot_warehouses` для `NEW.id`. При несовпадении любой проверки транзакция откатывается (`RAISE EXCEPTION`). Существующие `CHECK`-ограничения на `is_complete` и `is_active_baseline` при этом сохраняются без ослабления (`completed_with_errors` и `cancelled` никогда не могут стать активной базой, а для `transition_cutover` обязательно `unknown_stock_items_count = 0`).
   - **`UPDATE` при `OLD.status IN ('completed', 'completed_with_errors', 'cancelled')` (закрытый/зафиксированный снимок):**
     - **запрещено изменять любые зафиксированные поля данных и метаданных:** `id`, `snapshot_type`, `status`, `source`, `started_at`, `completed_at`, `source_pagination_completed`, `is_complete`, `expected_items_count`, `processed_items_count`, `valid_items_count`, `unknown_stock_items_count`, `missing_items_count`, `error_items_count`, `sync_run_id`, `created_by_user_id`, `note`, `created_at`;
     - **единственная разрешённая операция `UPDATE` на завершённом снимке:** контролируемое переключение `is_active_baseline` (с обновлением `updated_at`) при условии, что `OLD.status = 'completed' AND OLD.is_complete = TRUE AND OLD.snapshot_type IN ('initial_cloudshop', 'transition_cutover')`, `NEW.is_active_baseline IS DISTINCT FROM OLD.is_active_baseline`, и **все остальные столбцы строго не изменены** (`IS NOT DISTINCT FROM`). Это позволяет в атомарной транзакции cutover перевести `initial_cloudshop` в `is_active_baseline = FALSE` и активировать `transition_cutover` в `is_active_baseline = TRUE`, полностью исключая любое изменение содержимого снимка.
2. **Триггеры на дочерних таблицах — `trg_stock_snapshot_warehouses_protect_finalized` (`BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshot_warehouses`) и `trg_stock_snapshot_items_protect_finalized` (`BEFORE INSERT OR UPDATE OR DELETE ON stock_snapshot_items`):**
   - блокируют родительскую строку `SELECT status FROM stock_snapshots WHERE id = COALESCE(NEW.snapshot_id, OLD.snapshot_id) FOR SHARE` (что также исключает гонку между дозаписью строк и одновременной финализацией заголовка);
   - если родительский `status <> 'in_progress'` (`completed`, `completed_with_errors`, `cancelled`), **запрещены любые `INSERT`, `UPDATE` и `DELETE`** (`RAISE EXCEPTION`);
   - даже при `status = 'in_progress'` запрещена смена `snapshot_id` (`UPDATE` с переносом строки в другой снимок).

#### Разделение гарантий: PostgreSQL vs приложение/процесс импорта
- **Гарантирует непосредственно PostgreSQL (`CHECK`, `UNIQUE`, `FK`, триггеры, транзакции):**
  - неизменяемость зафиксированного снимка, его охвата складов и его строк (`INSERT`/`UPDATE`/`DELETE` заблокированы триггерами; прямой `INSERT` сразу в закрытом статусе и физический `DELETE` запрещены; на `completed` + `is_complete = TRUE` разрешено только переключение `is_active_baseline` + `updated_at`);
  - ссылочную целостность складов (`stock_snapshot_warehouses` → `warehouses`), отсутствие дублей складов, сохранение пустых складов в охвате и невозможность записи строки `stock_snapshot_items` по складу вне охвата снимка (составной FK);
  - отсутствие дублей `(snapshot_id, warehouse_id, product_id)` и запрет непустого `qty` при `capture_status <> 'ok'` (включая `stock_unknown`) либо `NULL` при `capture_status = 'ok'`;
  - неотрицательность всех пяти счётчиков, равенство `processed = valid + unknown_stock + missing + error`, точное совпадение всех пяти счётчиков заголовка с фактическим составом строк `stock_snapshot_items` при **любом** закрытии снимка (`completed`, `completed_with_errors`, `cancelled`, включая `0/0/0/0/0` при отмене до обработки строк), а также наличие минимум одного склада в охвате для `completed`;
  - невозможность установить `is_complete = TRUE` при `status <> 'completed'`, `source_pagination_completed = FALSE`, `missing_items_count > 0`, `error_items_count > 0`, несовпадении с заданным `expected_items_count`, а для `transition_cutover` — также при `unknown_stock_items_count > 0`;
  - невозможность установить `is_active_baseline = TRUE` для неполного/неуспешного снимка или `periodic_checkpoint`, а также **глобальную единственность активной базовой точки** (`uq_stock_snapshots_single_active_baseline`) и невозможность повторного создания завершённого `initial_cloudshop`.
- **Гарантирует приложение / воркер импорта (PostgreSQL не может проверить внешние API):**
  - фактическое прохождение всех страниц/запросов CloudShop API до явного завершения выдачи без сетевого обрыва, скрытого усечения или тихого пропуска страниц (только после этого воркер имеет право выставить `source_pagination_completed = TRUE`);
  - валидацию HTTP-статусов и JSON-схемы ответов, выполнение точечного `GET /product/{id}` для позиций со `stock: []`, сопоставление с полным составом активных физических складов и каталога, корректную классификацию `capture_status` (`ok` / `stock_unknown` / `missing_*` / `invalid_payload`);
  - определение `expected_items_count` там, где источник или внутренний каталог ERP даёт точный ожидаемый объём; если внешний API не отдаёт достоверный total заранее (`expected_items_count IS NULL`), подтверждение полноты внешней выгрузки опирается на корректность процесса импорта и флаг `source_pagination_completed = TRUE`;
  - проверку соответствия `snapshot_type` активной базовой точки текущему режиму `system_settings.erp_accounting_mode` и выполнение регламентных проверок перед cutover (включая подтверждение остатков по всем позициям).

### `stock_movements` (Этап 1)
**Главный неизменяемый журнал складских движений (`Stock Ledger`).** Записи не удаляются и не редактируются задним числом.

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID движения |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id)` | Товар |
| `movement_type` | `TEXT` | `NOT NULL` | `purchase_receipt`, `sale`, `customer_return`, `supplier_return`, `write_off`, `adjustment`, `inventory_count_diff`, `transfer_out`, `transfer_in` |
| `qty_delta` | `NUMERIC(14, 3)` | `NOT NULL, CHECK (qty_delta <> 0)` | Изменение остатка (`+` приход, `-` расход) |
| `unit_cost` | `NUMERIC(14, 2)` | `NULL` | Себестоимость единицы на момент операции |
| `cost_source` | `TEXT` | `NOT NULL DEFAULT 'unknown'` | `cloudshop_movement`, `purchase_doc`, `erp_calculated`, `estimated`, `unknown` |
| `unit_price` | `NUMERIC(14, 2)` | `NULL` | Цена операции (продажи или закупки) |
| `occurred_at` | `TIMESTAMPTZ` | `NOT NULL` | Фактическое время операции |
| `received_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время получения записи ERP |
| `document_type` | `TEXT` | `NOT NULL` | `sale`, `purchase_receipt`, `return`, `stock_adjustment`, `inventory_count`, `stock_transfer` |
| `document_id` | `UUID` | `NOT NULL` | ID документа-основания |
| `document_item_id` | `UUID` | `NULL` | ID строки документа-основания |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_id` | `TEXT` | `NULL` | Устойчивый внешний ключ движения CloudShop: либо нативный ID движения из API (если его наличие и стабильность подтвердятся на живом аккаунте), либо детерминированный составной ключ / SHA-256 fingerprint по полям документа и строки (`{doc_type}:{external_doc_id}:{line_key}:{external_product_id}:{qty_delta}`), позволяющий различать несколько движений внутри одного документа без дублей |
| `external_key_kind` | `TEXT` | `NULL` | Способ формирования `external_id` (`native_movement_id` \| `composite_fingerprint`) |
| `raw_payload_id` | `UUID` | `NULL, FK -> cloudshop_raw_records(id)` | Ссылка на сырой JSON |
| `external_qty_before` | `NUMERIC(14, 3)` | `NULL` | `qty_before` из CloudShop (для автосверки) |
| `external_qty_after` | `NUMERIC(14, 3)` | `NULL` | `qty_after` из CloudShop (для автосверки) |
| `created_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Автор операции |
| `is_reversal` *(Stage 3A)* | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Признак компенсирующего/сторнирующего движения (`BR-075`) |
| `reversal_of_movement_id` *(Stage 3A)* | `UUID` | `NULL, FK -> stock_movements(id) ON DELETE RESTRICT` | Ссылка на исходное сторнируемое движение (уникальна для исключения двойного сторно) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время записи в БД |

- **Ограничения и индексы:**
  - `UNIQUE (source, external_id) WHERE external_id IS NOT NULL` — защита от дублей при импорте CloudShop;
  - *(Stage 1 — текущий индекс)* `uq_stock_movements_erp_doc_item`: `UNIQUE (source, document_type, document_id, document_item_id, movement_type) WHERE source = 'erp' AND document_item_id IS NOT NULL` — **на Stage 3A обязательно пересоздаётся с добавлением `is_reversal`** (`UNIQUE (source, document_type, document_id, document_item_id, movement_type, is_reversal) WHERE source = 'erp' AND document_item_id IS NOT NULL`), плюс `UNIQUE (reversal_of_movement_id) WHERE reversal_of_movement_id IS NOT NULL` и `CHECK ((is_reversal = TRUE AND reversal_of_movement_id IS NOT NULL) OR (is_reversal = FALSE AND reversal_of_movement_id IS NULL))`, чтобы отмена/сторно проведённого документа не конфликтовала с исходным движением и не допускала повторного сторно;
  - `INDEX (product_id, warehouse_id, occurred_at ASC, created_at ASC, id ASC)` — хронологическая история движений товара;
  - `INDEX (document_type, document_id)` — движения по документу;
  - `INDEX (occurred_at DESC, movement_type)` — отчёты за период.

### Служебные поля жизненного цикла документов и нумерация (Stage 3A — расширение `purchase_receipts`, `sales`, `returns`, `stock_adjustments` + новые документные таблицы)
Для реализации единого `DocumentPostingEngine` (`BR-073`–`BR-077`) в миграции Stage 3A на всех документных таблицах унифицируются колонки:
- `posted_by_user_id UUID NULL FK -> users(id)`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `cancelled_at TIMESTAMPTZ NULL`, `cancelled_by_user_id UUID NULL FK -> users(id)`, `cancel_reason TEXT NULL`, `copied_from_id UUID NULL`, `idempotency_key TEXT NULL` (`UNIQUE WHERE idempotency_key IS NOT NULL`), `version INTEGER NOT NULL DEFAULT 1` (оптимистическая блокировка черновиков), `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE` (дополнительный явный маркер пре-cutover тестов вместе с `source = 'erp'`).
- **`document_sequences` (Stage 3A):** `id UUID PK`, `doc_type TEXT NOT NULL`, `year INTEGER NOT NULL`, `prefix TEXT NOT NULL`, `last_value INTEGER NOT NULL DEFAULT 0`, `UNIQUE (doc_type, year)` — потокобезопасная генерация номеров документов ERP.

### Партионное FIFO-ядро себестоимости и урегулирование отрицательных остатков (Stage 3C — `BR-028`, `BR-029`, `BR-022`)
Реализует настоящий слойный учёт FIFO (НЕ аппроксимацию):
- **`inventory_cost_layers`:** партионные слои прихода (`id UUID PK`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `product_id UUID NOT NULL FK -> products(id)`, `layer_type TEXT NOT NULL CHECK (layer_type IN ('purchase_receipt', 'opening_cutover', 'customer_return', 'transfer_in', 'surplus_adjustment'))`, `source_movement_id UUID NULL FK -> stock_movements(id)`, `source_document_type TEXT NOT NULL`, `source_document_id UUID NOT NULL`, `received_at TIMESTAMPTZ NOT NULL`, `qty_initial NUMERIC(14, 3) NOT NULL CHECK (qty_initial > 0)`, `qty_remaining NUMERIC(14, 3) NOT NULL CHECK (qty_remaining >= 0 AND qty_remaining <= qty_initial)`, `unit_base_cost NUMERIC(14, 2) NULL`, `unit_extra_cost NUMERIC(14, 2) NOT NULL DEFAULT 0`, `unit_total_cost NUMERIC(14, 2) NULL`, `cost_status TEXT NOT NULL CHECK (cost_status IN ('actual', 'estimated_opening', 'unknown'))`, `is_closed BOOLEAN NOT NULL DEFAULT FALSE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`). Индекс отбора FIFO: `INDEX (warehouse_id, product_id, received_at ASC, id ASC) WHERE NOT is_closed AND qty_remaining > 0`.
- **`inventory_cost_layer_allocations`:** списание и восстановление слоёв по каждому расходному/возвратному движению (`id UUID PK`, `outflow_movement_id UUID NOT NULL FK -> stock_movements(id)`, `cost_layer_id UUID NOT NULL FK -> inventory_cost_layers(id)`, `qty_allocated NUMERIC(14, 3) NOT NULL CHECK (qty_allocated > 0)`, `unit_cost NUMERIC(14, 2) NULL`, `total_cost NUMERIC(14, 2) NULL`, `is_reversal BOOLEAN NOT NULL DEFAULT FALSE`, `reversal_of_allocation_id UUID NULL FK -> inventory_cost_layer_allocations(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`).
- **`inventory_negative_cost_queue`:** очередь непокрытого количества при продаже в отрицательный остаток (`BR-022`), когда открытых слоёв FIFO не хватило (`id UUID PK`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `product_id UUID NOT NULL FK -> products(id)`, `outflow_movement_id UUID NOT NULL FK -> stock_movements(id)`, `qty_uncovered NUMERIC(14, 3) NOT NULL CHECK (qty_uncovered > 0)`, `qty_remaining_uncovered NUMERIC(14, 3) NOT NULL CHECK (qty_remaining_uncovered >= 0)`, `provisional_unit_cost NUMERIC(14, 2) NULL`, `provisional_source TEXT NOT NULL CHECK (provisional_source IN ('last_purchase_price', 'unknown'))`, `status TEXT NOT NULL CHECK (status IN ('open', 'partially_settled', 'settled'))`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `settled_at TIMESTAMPTZ NULL`).
- **`inventory_cost_settlements`:** прозрачное урегулирование провизорного минуса при последующем поступлении **без переписи проведённой продажи** (`id UUID PK`, `negative_queue_id UUID NOT NULL FK -> inventory_negative_cost_queue(id)`, `inflow_movement_id UUID NOT NULL FK -> stock_movements(id)`, `cost_layer_id UUID NULL FK -> inventory_cost_layers(id)`, `qty_settled NUMERIC(14, 3) NOT NULL CHECK (qty_settled > 0)`, `provisional_unit_cost NUMERIC(14, 2) NULL`, `actual_unit_cost NUMERIC(14, 2) NULL`, `cost_variance_total NUMERIC(14, 2) NULL`, `settled_at TIMESTAMPTZ NOT NULL DEFAULT now()`). При наличии финансового контура (Stage 4C) разница `cost_variance_total` порождает управленческую корректирующую запись в `financial_entries`.

### `stock_adjustments` и `stock_adjustment_items` (Этап 1 для импорта `/documents/changes`, Этап 4 для создания в ERP)
- **`stock_adjustments`**: `id UUID PK`, `document_number TEXT NOT NULL`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `adjustment_kind TEXT NOT NULL` (`write_off`, `surplus`, `correction`, `cloudshop_change`), `status TEXT NOT NULL` (`draft`, `pending_review`, `posted`, `cancelled`), `reason TEXT NULL`, `occurred_at TIMESTAMPTZ NOT NULL`, `posted_at TIMESTAMPTZ NULL`, `source TEXT NOT NULL`, `external_id TEXT NULL`, `raw_payload_id UUID NULL FK -> cloudshop_raw_records(id)`, `created_by_user_id UUID NULL FK -> users(id)`, `posted_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
  - `UNIQUE (source, external_id) WHERE external_id IS NOT NULL`; `INDEX (warehouse_id, occurred_at DESC)`.
- **`stock_adjustment_items`**: `id UUID PK`, `adjustment_id UUID NOT NULL FK -> stock_adjustments(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `qty_delta NUMERIC(14, 3) NOT NULL`, `unit_cost NUMERIC(14, 2) NULL`, `note TEXT NULL`.
  - `INDEX (adjustment_id)`, `INDEX (product_id)`.

### `inventory_discrepancies` (Этап 1 — сверка импорта, Этап 3 — конфликты резервов)
Реализует оба независимых потока страницы «Расхождения» (`03_FUNCTIONAL_MAP.md` п. 5.8).

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID расхождения |
| `stream` | `TEXT` | `NOT NULL` | `reservation_conflict` \| `ledger_reconciliation` \| `inventory_audit` |
| `severity` | `TEXT` | `NOT NULL DEFAULT 'warning'` | `critical` \| `warning` \| `info` |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id)` | Товар |
| `expected_qty` | `NUMERIC(14, 3)` | `NOT NULL` | Ожидаемое количество (или сумма активных резервов) |
| `actual_qty` | `NUMERIC(14, 3)` | `NOT NULL` | Фактическое количество (физический остаток / `qty_before`) |
| `deficit_qty` | `NUMERIC(14, 3)` | `NOT NULL` | Величина расхождения / дефицита |
| `related_movement_id` | `UUID` | `NULL, FK -> stock_movements(id)` | Связанное движение (для `ledger_reconciliation`) |
| `related_order_id` | `UUID` | `NULL, FK -> online_orders(id)` | Затронутый онлайн-заказ (для `reservation_conflict`) |
| `related_reservation_id` | `UUID` | `NULL, FK -> reservations(id)` | Затронутый резерв |
| `probable_cause` | `TEXT` | `NULL` | Предполагаемая причина (`retail_oversell`, `missed_document`, `manual_cloudshop_edit`, `import_gap`, `late_backdated_movement`, `missing_warehouse_in_payload`) |
| `status` | `TEXT` | `NOT NULL DEFAULT 'open'` | `open` \| `in_review` \| `resolved` \| `ignored` |
| `assigned_user_id` | `UUID` | `NULL, FK -> users(id)` | Ответственный сотрудник |
| `resolution_note` | `TEXT` | `NULL` | Как решено |
| `detected_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время обнаружения |
| `resolved_at` | `TIMESTAMPTZ` | `NULL` | Время закрытия |

- **Индексы:** `INDEX (stream, status, detected_at DESC)` — две вкладки страницы «Расхождения»; `INDEX (product_id, warehouse_id) WHERE status IN ('open', 'in_review')` — защита от дублирования открытого алерта по одному и тому же конфликту.

### `inventory_counts`, `inventory_count_items`, `stock_transfers`, `stock_transfer_items` (Stage 3C — развёрнуты в миграции `0012`)
- **`inventory_counts`**: `id UUID PK`, `document_number TEXT NOT NULL`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `status TEXT NOT NULL` (`draft`, `pending_review`, `posted`, `cancelled`), `counted_at TIMESTAMPTZ NOT NULL`, `posted_at TIMESTAMPTZ NULL`, `posted_by_user_id UUID NULL`, `cancelled_at TIMESTAMPTZ NULL`, `cancelled_by_user_id UUID NULL`, `cancel_reason TEXT NULL`, `copied_from_id UUID NULL`, `resulting_adjustment_id UUID NULL FK -> stock_adjustments(id)`, `source TEXT NOT NULL DEFAULT 'erp'`, `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE`, `negative_stock_confirmed BOOLEAN NOT NULL DEFAULT FALSE`, `idempotency_key TEXT NULL`, `version INTEGER NOT NULL DEFAULT 1`, `created_by_user_id UUID NOT NULL FK -> users(id)`, `comment TEXT NULL`, `created_at`, `updated_at`.
- **`inventory_count_items`**: `id UUID PK`, `inventory_count_id UUID NOT NULL FK -> inventory_counts(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `expected_qty NUMERIC(14, 3) NULL` (`NULL` для позиций со `stock_unknown`, не подменяется `0`), `expected_status TEXT NOT NULL` (`known` \| `stock_unknown`), `actual_qty NUMERIC(14, 3) NOT NULL CHECK (actual_qty >= 0)`, `diff_qty NUMERIC(14, 3) NULL`, `unit_cost NUMERIC(14, 2) NULL`, `cost_source TEXT NOT NULL DEFAULT 'unknown'`, `note TEXT NULL`, `UNIQUE (inventory_count_id, product_id)`.
- **`stock_transfers`**: `id UUID PK`, `document_number TEXT NOT NULL`, `from_warehouse_id UUID NOT NULL FK -> warehouses(id)`, `to_warehouse_id UUID NOT NULL FK -> warehouses(id)`, `CHECK (from_warehouse_id <> to_warehouse_id)`, `status TEXT NOT NULL` (`draft`, `pending_review`, `posted`, `cancelled`), `transfer_date TIMESTAMPTZ NOT NULL`, `shipped_at TIMESTAMPTZ NULL`, `received_at TIMESTAMPTZ NULL`, `posted_at TIMESTAMPTZ NULL`, `posted_by_user_id UUID NULL`, `cancelled_at TIMESTAMPTZ NULL`, `cancelled_by_user_id UUID NULL`, `cancel_reason TEXT NULL`, `copied_from_id UUID NULL`, `source TEXT NOT NULL DEFAULT 'erp'`, `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE`, `negative_stock_confirmed BOOLEAN NOT NULL DEFAULT FALSE`, `idempotency_key TEXT NULL`, `version INTEGER NOT NULL DEFAULT 1`, `created_by_user_id UUID NOT NULL FK -> users(id)`, `comment TEXT NULL`, `created_at`, `updated_at`.
- **`stock_transfer_items`**: `id UUID PK`, `transfer_id UUID NOT NULL FK -> stock_transfers(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `qty NUMERIC(14, 3) NOT NULL CHECK (qty > 0)`, `unit_cost NUMERIC(14, 2) NULL`, `cost_source TEXT NOT NULL DEFAULT 'unknown'`, `note TEXT NULL`.
- **Дополнения миграции `0012` к существующим таблицам:**
  - `inventory_cost_layers`: `unit_cost` стал nullable (честный `'unknown'` без подмены `0`), добавлены ссылки происхождения при перемещении `source_cost_layer_id` и `source_allocation_id`, раздельные частичные уникальные индексы (`uq_inventory_cost_layers_source_movement_single` и `uq_inventory_cost_layers_source_movement_alloc`) для многослойных перемещений;
  - `inventory_cost_allocations`: `unit_cost` и `total_cost` стали nullable для аллокаций из слоёв с неизвестной себестоимостью;
  - `inventory_discrepancies`: добавлены `related_document_type`, `related_document_id`, `is_pre_cutover_test` (для контролируемого разбора и привязки к документам инвентаризации/корректировки);
  - `warehouses`: добавлен флаг `is_pre_cutover_test`;
  - `document_attachments`: расширен `CHECK` типами `stock_transfer` и `inventory_count`;
  - `v_documents_registry`: пересоздано с включением `stock_transfer` и `inventory_count`.

---

## Контур Г. Поставщики и закупки

### `suppliers` (Этап 1 — базовое извлечение из поступлений CloudShop, Этап 4 — полноценный справочник)
| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Внутренний ID поставщика |
| `name` | `TEXT` | `NOT NULL` | Наименование |
| `inn` | `TEXT` | `NULL` | ИНН |
| `kpp` | `TEXT` | `NULL` | КПП |
| `phone` | `TEXT` | `NULL` | Контактный телефон |
| `email` | `TEXT` | `NULL` | Email |
| `contacts` | `JSONB` | `NULL` | Дополнительные контакты и реквизиты |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Статус сотрудничества |
| `notes` | `TEXT` | `NULL` | Комментарии |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_id` | `TEXT` | `NULL` | Внешний ID контрагента из документов CloudShop (проверено по `08-cloudshop-api.md`: извлекается из `purchases.source` / `return_purchases.destination`) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Обновлено |

- **Ограничения и индексы:** `UNIQUE (source, external_id) WHERE external_id IS NOT NULL`; `INDEX (lower(name))` — поиск поставщика.

### `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses` и расширения `Stage 3D` (развёрнуты в миграции `0013`)
- **`product_suppliers`**: `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `supplier_id UUID NOT NULL FK -> suppliers(id) ON DELETE CASCADE`, `supplier_sku TEXT NULL`, `supplier_product_name TEXT NULL`, `last_purchase_price NUMERIC(14, 2) NULL`, `last_landed_cost NUMERIC(14, 2) NULL`, `last_purchased_at TIMESTAMPTZ NULL`, `lead_time_days INTEGER NULL`, `moq NUMERIC(14, 3) NULL`, `pack_multiple NUMERIC(14, 3) NULL`, `is_preferred BOOLEAN NOT NULL DEFAULT FALSE`, `notes TEXT NULL`, `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE`, `created_at`, `updated_at`; `UNIQUE (product_id, supplier_id)`.
- **`purchase_orders`**: `id UUID PK`, `order_number TEXT NOT NULL UNIQUE`, `supplier_id UUID NOT NULL FK -> suppliers(id)`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'partial', 'completed', 'closed_short', 'cancelled'))`, `ordered_at TIMESTAMPTZ NOT NULL`, `expected_delivery_at TIMESTAMPTZ NULL`, `closed_at TIMESTAMPTZ NULL`, `closed_by_user_id UUID NULL`, `close_reason TEXT NULL`, `cancelled_at TIMESTAMPTZ NULL`, `cancelled_by_user_id UUID NULL`, `cancel_reason TEXT NULL`, `copied_from_id UUID NULL`, `subtotal_amount NUMERIC(14, 2)`, `total_amount NUMERIC(14, 2)`, `comment TEXT NULL`, `source TEXT NOT NULL DEFAULT 'erp'`, `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE`, `idempotency_key TEXT NULL`, `version INTEGER NOT NULL DEFAULT 1`, `created_by_user_id UUID NOT NULL FK -> users(id)`, `created_at`, `updated_at`.
- **`purchase_order_items`**: `id UUID PK`, `purchase_order_id UUID NOT NULL FK -> purchase_orders(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `supplier_sku TEXT NULL`, `qty_ordered NUMERIC(14, 3) NOT NULL CHECK (qty_ordered > 0)`, `qty_received NUMERIC(14, 3) NOT NULL DEFAULT 0`, `unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0)`, `line_total NUMERIC(14, 2) NOT NULL`, `note TEXT NULL`.
- **`purchase_receipt_expenses`**: `id UUID PK`, `receipt_id UUID NOT NULL FK -> purchase_receipts(id) ON DELETE CASCADE`, `expense_type TEXT NOT NULL CHECK (expense_type IN ('delivery', 'transport', 'packaging', 'customs', 'other'))`, `description TEXT NULL`, `amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0)`, `counterparty_type TEXT NOT NULL CHECK (counterparty_type IN ('goods_supplier', 'separate_carrier', 'other'))`, `counterparty_name TEXT NULL`, `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE`, `created_at`.
- **Расширения существующих таблиц в миграции `0013`:**
  - `suppliers`: `legal_address`, `payment_terms`, `default_lead_time_days`, `min_order_amount`, `archived_at`, `is_pre_cutover_test`;
  - `purchase_receipts`: FK `purchase_order_id -> purchase_orders(id)`, `invoice_number`, `invoice_date`, `extra_cost_allocation_method` (`by_value` \| `by_quantity` \| `manual`), `supplier_payable_amount`, `third_party_expenses_amount`, `over_delivery_confirmed`;
  - `purchase_receipt_items`: FK `purchase_order_item_id -> purchase_order_items(id)`, `ordered_qty`, `base_unit_cost`, `extra_unit_cost`, `extra_cost_allocated`, `effective_unit_cost`, `is_extra_product`;
  - `inventory_cost_layers`: `base_unit_cost`, `extra_unit_cost` (полная `unit_cost = base_unit_cost + extra_unit_cost`);
  - `product_price_history`: `supplier_id`, `extra_cost_per_unit`, `landed_unit_cost`;
  - `v_documents_registry`: пересоздано с включением `purchase_order`.

---

## Контур Д. Продажи и возвраты

### `sales` и `sale_items` (Этап 1 — импорт `/documents/sales`, Этап 4 — собственные продажи)
Фактические реализации (розничные чеки и завершённые/отгруженные онлайн-заказы).

| Поле (`sales`) | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID продажи |
| `sale_number` | `TEXT` | `NOT NULL` | Номер чека / продажи |
| `channel` | `TEXT` | `NOT NULL` | `retail_pos` \| `online_store` |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад списания |
| `customer_id` | `UUID` | `NULL, FK -> customers(id)` | Покупатель (`NULL`, если анонимная розничная продажа) |
| `online_order_id` | `UUID` | `NULL, UNIQUE, FK -> online_orders(id)` | Связь 1:1 с онлайн-заказом при его реализации |
| `cash_shift_id` | `UUID` | `NULL, FK -> cash_shifts(id)` | Кассовая смена (Этап 5) |
| `status` | `TEXT` | `NOT NULL` | `draft`, `pending_review`, `posted`, `cancelled` |
| `sold_at` | `TIMESTAMPTZ` | `NOT NULL` | Дата и время продажи (`processed_at` в CloudShop) |
| `posted_at` | `TIMESTAMPTZ` | `NULL` | Дата проведения |
| `subtotal_amount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Сумма до скидок |
| `discount_amount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Общая скидка |
| `total_amount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Итоговая выручка |
| `total_cost` | `NUMERIC(14, 2)` | `NULL` | Суммарная себестоимость (`NULL`, если данные отсутствуют) |
| `cost_completeness` | `TEXT` | `NOT NULL DEFAULT 'missing'` | `full` \| `partial` \| `missing` (прозрачность для аналитики) |
| `payment_method_summary` | `TEXT` | `NULL` | `cash`, `card`, `sbp`, `mixed`, `unknown` (проверено по `08-cloudshop-api.md`: определяется по массиву `orders[]` и правилу Б-3) |
| `external_financial_status` | `TEXT` | `NULL` | `paid`, `partially_paid`, `pending` |
| `external_reflection_status` | `TEXT` | `NOT NULL DEFAULT 'not_applicable'` | Отражение онлайн-реализации ERP во внешнем учёте в переходный период (`not_applicable`, `pending_cloudshop`, `confirmed_in_cloudshop`); предотвращает возврат отгруженного товара в доступность и двойное вычитание |
| `external_reflected_at` | `TIMESTAMPTZ` | `NULL` | Момент подтверждения отражения онлайн-продажи в CloudShop (после чего уменьшается `pending_external_outflow_qty`) |
| `note` | `TEXT` | `NULL` | Комментарий |
| `source` | `TEXT` | `NOT NULL` | `cloudshop` \| `erp` |
| `external_id` | `TEXT` | `NULL` | ID продажи в CloudShop |
| `external_uuid` | `TEXT` | `NULL` | UUID продажи в CloudShop |
| `raw_payload_id` | `UUID` | `NULL, FK -> cloudshop_raw_records(id)` | Ссылка на сырой JSON |
| `actor_user_id` | `UUID` | `NULL, FK -> users(id)` | Кассир/сотрудник ERP |
| `external_actor_name` | `TEXT` | `NULL` | Имя сотрудника из CloudShop `actor` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано |

- **`sale_items`**: `id UUID PK`, `sale_id UUID NOT NULL FK -> sales(id) ON DELETE CASCADE`, `product_id UUID NULL FK -> products(id)` (`NULL` допустим только при несопоставленной исторической услуге/позиции с обязательным warning в `cloudshop_import_results`), `product_name_snapshot TEXT NOT NULL`, `sku_snapshot TEXT NULL`, `qty NUMERIC(14, 3) NOT NULL CHECK (qty > 0)`, `unit_price NUMERIC(14, 2) NOT NULL`, `discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `line_total NUMERIC(14, 2) NOT NULL`, `unit_cost NUMERIC(14, 2) NULL`, `cost_source TEXT NOT NULL DEFAULT 'unknown'` (`cloudshop_movement`, `erp_calculated`, `estimated`, `unknown`).
- **Ограничения и индексы:**
  - `UNIQUE sales(source, external_id) WHERE external_id IS NOT NULL`;
  - `INDEX sales(sold_at DESC, status)` — отчёты продаж за период;
  - `INDEX sales(customer_id, sold_at DESC) WHERE customer_id IS NOT NULL` — история покупок клиента;
  - `INDEX sales(warehouse_id, sold_at DESC)`;
  - `INDEX sales(external_reflection_status) WHERE external_reflection_status = 'pending_cloudshop'` — контроль и закрытие неотражённых в CloudShop онлайн-реализаций;
  - `INDEX sale_items(sale_id)`;
  - `INDEX sale_items(product_id, sale_id)` — продажи по товару, расчёт спроса и маржи.

### `returns` и `return_items` (Этап 1 — импорт `/documents/return`, Этап 4 — собственные возвраты)
- **`returns`**: `id UUID PK`, `return_number TEXT NOT NULL`, `return_type TEXT NOT NULL` (`customer_return` | `supplier_return`), `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `original_sale_id UUID NULL FK -> sales(id)`, `original_purchase_receipt_id UUID NULL FK -> purchase_receipts(id)`, `customer_id UUID NULL FK -> customers(id)`, `supplier_id UUID NULL FK -> suppliers(id)`, `status TEXT NOT NULL` (4 состояния), `returned_at TIMESTAMPTZ NOT NULL`, `posted_at TIMESTAMPTZ NULL`, `total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `reason_code TEXT NULL`, `reason_note TEXT NULL` (текстовый комментарий из CloudShop `note` или ERP), `source TEXT NOT NULL`, `external_id TEXT NULL`, `raw_payload_id UUID NULL FK -> cloudshop_raw_records(id)`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ`.
- **`return_items`**: `id UUID PK`, `return_id UUID NOT NULL FK -> returns(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `qty NUMERIC(14, 3) NOT NULL CHECK (qty > 0)`, `unit_price NUMERIC(14, 2) NOT NULL`, `line_total NUMERIC(14, 2) NOT NULL`, `unit_cost NUMERIC(14, 2) NULL`, `item_condition TEXT NOT NULL DEFAULT 'unknown'` (`sellable`, `damaged`, `defective`, `unknown`), `restock_decision TEXT NOT NULL DEFAULT 'restock'` (`restock`, `write_off`, `no_stock_effect`).
- **Ограничения и индексы:** `UNIQUE returns(source, external_id) WHERE external_id IS NOT NULL`; `INDEX returns(original_sale_id) WHERE original_sale_id IS NOT NULL`; `INDEX returns(returned_at DESC, return_type)`; `INDEX return_items(return_id)`; `INDEX return_items(product_id)`.
- **Расширения `Stage 4A.1` (миграция `0014`, применена на живой Neon `2026-12-22`):**
  - `sales`: `idempotency_key TEXT NULL` (`UNIQUE WHERE idempotency_key IS NOT NULL`), `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `copied_from_id UUID NULL FK -> sales(id) ON DELETE SET NULL`, неотрицательные `CHECK` для денежных сумм.
  - `sale_items`: `base_unit_price NUMERIC(14, 2) NULL`, `discount_percent NUMERIC(5, 2) NULL CHECK (0..100)`, `price_override_reason TEXT NULL`, `note TEXT NULL`, неотрицательные `CHECK` (`chk_sale_items_unit_price_nonneg` добавлен `NOT VALID` для совместимости с 1 исторической строкой CloudShop `-765.00`, действует на все новые/обновляемые строки).
  - `returns`: `idempotency_key`, `version >= 1`, `updated_at`, `copied_from_id FK -> returns(id) ON DELETE SET NULL`, `cash_shift_id UUID NULL`, `refund_method_summary TEXT NULL`, `total_cost NUMERIC(14, 2) NULL`, `cost_completeness TEXT NOT NULL DEFAULT 'missing'`, неотрицательные `CHECK`.
  - `return_items`: `original_sale_item_id UUID NULL FK -> sale_items(id) ON DELETE RESTRICT` (+ частичный индекс), `product_name_snapshot TEXT NULL`, `sku_snapshot TEXT NULL`, `cost_source TEXT NOT NULL DEFAULT 'unknown'`, `note TEXT NULL`, неотрицательные `CHECK`.
  - `inventory_cost_allocations`: добавлено `settled_queue_id UUID NULL FK -> inventory_negative_stock_queue(id) ON DELETE SET NULL` (+ индекс) для детерминированного отслеживания погашения очереди `BR-022` и безопасного отката при отмене возврата (политика `4A`/`E.4`).

---

## Контур Е. Интернет-магазин и онлайн-резервы (Этап 3)

### `storefront_api_keys` (Этап 3)
Server-to-server авторизация интернет-магазина (отделена от сессий сотрудников).
- `id UUID PK`, `name TEXT NOT NULL`, `key_prefix TEXT NOT NULL`, `key_hash TEXT NOT NULL UNIQUE`, `hmac_secret_ref TEXT NULL`, `scopes JSONB NOT NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `last_used_at TIMESTAMPTZ NULL`, `revoked_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ`.

### `online_orders` и `online_order_items` (Этап 3)
Онлайн-заказ — намерение покупателя, **не является продажей и не списывает физический остаток**.

| Поле (`online_orders`) | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | Внутренний ID заказа ERP |
| `order_number` | `TEXT` | `NOT NULL, UNIQUE` | Человекочитаемый номер заказа |
| `source` | `TEXT` | `NOT NULL DEFAULT 'storefront'` | Канал/источник заказа |
| `external_order_id` | `TEXT` | `NOT NULL` | ID заказа на сайте |
| `idempotency_key` | `TEXT` | `NOT NULL, UNIQUE` | Ключ защиты от дублей при ретраях сайта |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад исполнения |
| `customer_id` | `UUID` | `NULL, FK -> customers(id)` | Профиль покупателя ERP |
| `customer_snapshot` | `JSONB` | `NOT NULL` | Имя, телефон, email, адрес доставки на момент заказа |
| `order_status` | `TEXT` | `NOT NULL` | `new`, `pending_confirmation`, `awaiting_payment`, `paid`, `picking`, `ready_for_pickup`, `shipped`, `completed`, `cancelled` |
| `payment_status` | `TEXT` | `NOT NULL DEFAULT 'unpaid'` | `unpaid`, `partially_paid`, `paid`, `refunded` |
| `delivery_method` | `TEXT` | `NULL` | Способ получения (самовывоз/доставка) |
| `subtotal_amount` | `NUMERIC(14, 2)` | `NOT NULL` | Сумма товаров |
| `discount_amount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Скидка |
| `delivery_amount` | `NUMERIC(14, 2)` | `NOT NULL DEFAULT 0` | Стоимость доставки |
| `total_amount` | `NUMERIC(14, 2)` | `NOT NULL` | Итого к оплате |
| `has_stock_conflict` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Ортогональный флаг конфликта с розницей |
| `stock_synced_at_intake` | `TIMESTAMPTZ` | `NULL` | Свежесть остатка на момент приёма заказа |
| `assigned_user_id` | `UUID` | `NULL, FK -> users(id)` | Ответственный сотрудник |
| `placed_at` | `TIMESTAMPTZ` | `NOT NULL` | Время оформления на сайте |
| `last_status_pushed_at` | `TIMESTAMPTZ` | `NULL` | Последняя передача статуса на сайт |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Создано в ERP |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Обновлено |

- **`online_order_items`**: `id UUID PK`, `online_order_id UUID NOT NULL FK -> online_orders(id) ON DELETE CASCADE`, `product_id UUID NOT NULL FK -> products(id)`, `product_name_snapshot TEXT NOT NULL`, `qty NUMERIC(14, 3) NOT NULL CHECK (qty > 0)`, `unit_price NUMERIC(14, 2) NOT NULL`, `discount_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `line_total NUMERIC(14, 2) NOT NULL`, `picked_physically BOOLEAN NOT NULL DEFAULT FALSE`, `picked_by_user_id UUID NULL FK -> users(id)`, `picked_at TIMESTAMPTZ NULL`.
- **Ограничения и индексы:**
  - `UNIQUE online_orders(source, external_order_id)`;
  - `UNIQUE online_orders(idempotency_key)`;
  - `INDEX online_orders(order_status, placed_at DESC)` — рабочие списки обработки заказов;
  - `INDEX online_orders(has_stock_conflict, placed_at DESC) WHERE has_stock_conflict = TRUE` — проблемные заказы;
  - `INDEX online_orders(customer_id, placed_at DESC) WHERE customer_id IS NOT NULL`;
  - `INDEX online_order_items(online_order_id)`.

### `online_order_status_history` (Этап 3)
- `id UUID PK`, `online_order_id UUID NOT NULL FK -> online_orders(id) ON DELETE CASCADE`, `from_status TEXT NULL`, `to_status TEXT NOT NULL`, `changed_by_user_id UUID NULL FK -> users(id)`, `source TEXT NOT NULL` (`erp`, `storefront_event`, `worker`), `reason TEXT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Индексы:** `INDEX (online_order_id, created_at ASC)`.

### `reservations` и `reservation_status_history` (Этап 3)
Отдельная сущность онлайн-резерва с собственным жизненным циклом и ортогональным флагом конфликта. **Не является складским движением.**

| Поле (`reservations`) | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID резерва |
| `online_order_id` | `UUID` | `NOT NULL, FK -> online_orders(id)` | Онлайн-заказ |
| `online_order_item_id` | `UUID` | `NOT NULL, UNIQUE, FK -> online_order_items(id)` | Строка заказа (1:1, защита от дубля резерва) |
| `warehouse_id` | `UUID` | `NOT NULL, FK -> warehouses(id)` | Склад |
| `product_id` | `UUID` | `NOT NULL, FK -> products(id)` | Товар |
| `qty` | `NUMERIC(14, 3)` | `NOT NULL, CHECK (qty > 0)` | Зарезервированное количество |
| `status` | `TEXT` | `NOT NULL` | `active`, `confirmed`, `expired`, `cancelled`, `fulfilled` |
| `has_conflict` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Отдельный флаг конфликта (не меняет `status`!) |
| `conflict_deficit_qty` | `NUMERIC(14, 3)` | `NOT NULL DEFAULT 0` | Нехватка физического остатка при конфликте |
| `is_paid_protected` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Оплаченный заказ не истекает автоматически по TTL |
| `expires_at` | `TIMESTAMPTZ` | `NULL` | Срок действия неоплаченного резерва |
| `physically_set_aside` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Отложен ли товар продавцом физически с полки |
| `set_aside_by_user_id` | `UUID` | `NULL, FK -> users(id)` | Кто отложил товар |
| `set_aside_at` | `TIMESTAMPTZ` | `NULL` | Когда отложен |
| `fulfilled_sale_id` | `UUID` | `NULL, FK -> sales(id)` | Ссылка на продажу, закрывшую резерв |
| `released_at` | `TIMESTAMPTZ` | `NULL` | Время закрытия/освобождения |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время создания |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Обновлено |

- **`reservation_status_history`**: `id UUID PK`, `reservation_id UUID NOT NULL FK -> reservations(id) ON DELETE CASCADE`, `from_status TEXT NULL`, `to_status TEXT NOT NULL`, `has_conflict BOOLEAN NOT NULL`, `actor_user_id UUID NULL FK -> users(id)`, `source TEXT NOT NULL`, `reason TEXT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Индексы:**
  - `INDEX reservations(warehouse_id, product_id) WHERE status IN ('active', 'confirmed')` — быстрый расчёт и сверка активных резервов;
  - `INDEX reservations(expires_at) WHERE status = 'active' AND is_paid_protected = FALSE AND expires_at IS NOT NULL` — задача воркера по истечению неоплаченных резервов;
  - `INDEX reservations(online_order_id)`;
  - `INDEX reservations(has_conflict) WHERE has_conflict = TRUE AND status IN ('active', 'confirmed')` — экран конфликтов.

---

## Контур Ж. Финансы (Этап 4)

Строгое разделение четырёх уровней: хозяйственный документ (`sales`/`purchase_receipts`) ↔ обязательство (`financial_obligations`) ↔ денежное движение (`payments` + `payment_allocations`) ↔ управленческий/налоговый результат (`financial_entries`).

### `financial_accounts` и `financial_categories` (Этап 4)
- **`financial_accounts`**: `id UUID PK`, `name TEXT NOT NULL`, `account_type TEXT NOT NULL` (`cash_register`, `bank_account`, `acquiring_transit`, `other`), `currency CHAR(3) NOT NULL DEFAULT 'RUB'`, `opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0`, `current_balance NUMERIC(14, 2) NOT NULL DEFAULT 0`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `created_at TIMESTAMPTZ`.
- **`financial_categories`**: `id UUID PK`, `parent_id UUID NULL FK -> financial_categories(id)`, `code TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `kind TEXT NOT NULL` (`income`, `expense`), `is_operating BOOLEAN NOT NULL DEFAULT TRUE`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`.

### `financial_obligations` (Этап 4)
Задолженности перед поставщиками, долги покупателей и предоплаты по онлайн-заказам до момента отгрузки.
- `id UUID PK`, `obligation_type TEXT NOT NULL` (`supplier_payable`, `customer_receivable`, `customer_prepayment`), `counterparty_type TEXT NOT NULL` (`supplier`, `customer`), `counterparty_id UUID NOT NULL`, `source_document_type TEXT NOT NULL` (`purchase_receipt`, `sale`, `online_order`, `return`), `source_document_id UUID NOT NULL`, `amount_total NUMERIC(14, 2) NOT NULL CHECK (amount_total > 0)`, `amount_settled NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (amount_settled >= 0)`, `due_date DATE NULL`, `status TEXT NOT NULL` (`open`, `partially_settled`, `settled`, `cancelled`), `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **Ограничения и индексы:** `UNIQUE (source_document_type, source_document_id, obligation_type)`; `INDEX (counterparty_type, counterparty_id, status)` — сверка взаиморасчётов; `INDEX (due_date) WHERE status IN ('open', 'partially_settled')` — контроль просроченных долгов.

### `payments` и `payment_allocations` (Этап 4)
- **`payments`**: `id UUID PK`, `payment_number TEXT NOT NULL`, `direction TEXT NOT NULL` (`inflow`, `outflow`, `internal_transfer`), `account_id UUID NOT NULL FK -> financial_accounts(id)`, `to_account_id UUID NULL FK -> financial_accounts(id)`, `payment_method TEXT NOT NULL` (`cash`, `card`, `sbp`, `bank_transfer`, `other`), `amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0)`, `acquiring_fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `payment_date TIMESTAMPTZ NOT NULL`, `status TEXT NOT NULL` (`draft`, `pending_review`, `posted`, `cancelled`), `counterparty_type TEXT NULL`, `counterparty_id UUID NULL`, `category_id UUID NULL FK -> financial_categories(id)`, `idempotency_key TEXT NULL UNIQUE`, `comment TEXT NULL`, `source TEXT NOT NULL`, `external_id TEXT NULL`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ`.
- **`payment_allocations`**: `id UUID PK`, `payment_id UUID NOT NULL FK -> payments(id) ON DELETE RESTRICT`, `obligation_id UUID NOT NULL FK -> financial_obligations(id) ON DELETE RESTRICT`, `allocated_amount NUMERIC(14, 2) NOT NULL CHECK (allocated_amount > 0)`, `created_at TIMESTAMPTZ`, `UNIQUE (payment_id, obligation_id)`.
- **Индексы:** `UNIQUE payments(source, external_id) WHERE external_id IS NOT NULL`; `INDEX payments(account_id, payment_date DESC)`; `INDEX payments(payment_date DESC, direction, status)`; `INDEX payment_allocations(obligation_id)`.

### `financial_entries` *(строго управленческий учёт, `Stage 4C`)* и статус старой заглушки `tax_rules`
- **`financial_entries`:** `id UUID PK`, `entry_date TIMESTAMPTZ NOT NULL`, `accounting_scope TEXT NOT NULL DEFAULT 'management' CHECK (accounting_scope = 'management')` *(строго управленческий контур; налоговый учёт вынесен в **Контур Н**)*, `entry_type TEXT NOT NULL` (`revenue`, `cogs`, `operating_expense`, `acquiring_fee`, `refund_adjustment`, `other_income`, `tax_accrual_info`), `category_id UUID NULL FK -> financial_categories(id)`, `amount NUMERIC(14, 2) NOT NULL`, `source_document_type TEXT NOT NULL`, `source_document_id UUID NOT NULL`, `comment TEXT NULL`, `created_at TIMESTAMPTZ`.
- **Индексы:** `INDEX (accounting_scope, entry_date DESC, entry_type)` — быстрый управленческий P&L; `INDEX (source_document_type, source_document_id)`.
- **~~`tax_rules`~~ (устаревшая заглушка v0.1–v0.9 — ЗАМЕНЕНА Контуром Н):** плоская таблица `tax_rules` **не создаётся в БД**; её заменяет версионируемая многорежимная модель **Контура Н** (`Stage 4B.0` + `Stage 4D`, ниже). Справочная строка `tax_accrual_info` в `financial_entries` допустима исключительно как ссылка на рассчитанное значение из `Stage 4D` без смешивания налоговой базы и управленческого P&L (`BR-057`).

---

## Контур З. Покупатели

### `customers` (Этап 1)
Единый профиль покупателя без паролей/сессий сайта и без CRM-воронки.
- `id UUID PK`, `full_name TEXT NOT NULL`, `phone_normalized TEXT NULL`, `email TEXT NULL`, `gender TEXT NULL` (`male`, `female`, `other`), `birthday DATE NULL`, `personal_discount_pct NUMERIC(5, 2) NULL`, `loyalty_bonus_balance NUMERIC(14, 2) NOT NULL DEFAULT 0`, `customer_group_code TEXT NULL`, `notes TEXT NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `archived_at TIMESTAMPTZ NULL`, `merged_into_customer_id UUID NULL FK -> customers(id)`, `source TEXT NOT NULL`, `last_raw_record_id UUID NULL FK -> cloudshop_raw_records(id)`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **Индексы:** `INDEX (phone_normalized) WHERE phone_normalized IS NOT NULL`; `INDEX (lower(email)) WHERE email IS NOT NULL`; `GIN (full_name gin_trgm_ops)` — поиск покупателя; `INDEX (is_active)` — фильтрация активных профилей. *(Объединение профилей никогда не выполняется автоматически по совпадению имени; поля `archived_at` и `merged_into_customer_id` обеспечивают безопасную архивацию и будущее ручное объединение дублей без физического удаления.)*
- **Расширения `Stage 4A.1` (миграция `0014`, применена на живой Neon `2026-12-22`):** `is_pre_cutover_test BOOLEAN NOT NULL DEFAULT FALSE` (`CHECK (NOT is_pre_cutover_test OR source = 'erp')`, частичный индекс `idx_customers_pre_cutover_test`), `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`, `created_by_user_id UUID NULL FK -> users(id)`, `erp_managed_fields TEXT[] NOT NULL DEFAULT '{}'`, `CHECK (personal_discount_pct IS NULL OR personal_discount_pct BETWEEN 0 AND 100)`.

### `customer_external_links` (Этап 1)
- `id UUID PK`, `customer_id UUID NOT NULL FK -> customers(id) ON DELETE CASCADE`, `source TEXT NOT NULL` (`cloudshop`, `storefront`), `external_id TEXT NOT NULL`, `external_uuid TEXT NULL`, `created_at TIMESTAMPTZ`.
- **Ограничения и индексы:** `UNIQUE (source, external_id)` — каждый внешний ID принадлежит строго одному профилю ERP; `INDEX (customer_id, source)` — быстрый поиск внешних привязок профиля. *(Ограничение `UNIQUE (customer_id, source)` намеренно не ставится, чтобы при будущем ручном объединении двух дублей одного покупателя из CloudShop оба внешних ID оставались привязаны к основному профилю ERP и повторный импорт не пересоздавал архивный дубль.)*

### `customer_metrics` (Этап 2)
Предрассчитанные показатели для аналитики покупателей.
- `customer_id UUID PK FK -> customers(id) ON DELETE CASCADE`, `purchases_count INTEGER NOT NULL DEFAULT 0`, `returns_count INTEGER NOT NULL DEFAULT 0`, `total_spent NUMERIC(14, 2) NOT NULL DEFAULT 0`, `avg_check NUMERIC(14, 2) NOT NULL DEFAULT 0`, `first_purchase_at TIMESTAMPTZ NULL`, `last_purchase_at TIMESTAMPTZ NULL`, `top_category_ids JSONB NULL`, `calculated_at TIMESTAMPTZ NOT NULL`.
- **Индексы:** `INDEX (total_spent DESC)`, `INDEX (last_purchase_at DESC)`.

---

## Контур И. Интеграция CloudShop, очередь задач и Worker (Этап 1)

### `sync_runs` и `sync_cursors` (Этап 1)
- **`sync_runs`**: `id UUID PK`, `integration TEXT NOT NULL` (`cloudshop`, `storefront`), `sync_type TEXT NOT NULL` (`initial_catalog`, `products_incremental`, `products_deleted`, `sales_history`, `sales_incremental`, `purchases`, `returns`, `changes`, `customers`, `reconcile`), `status TEXT NOT NULL` (`running`, `completed`, `partial_error`, `failed`), `period_start TIMESTAMPTZ NULL`, `period_end TIMESTAMPTZ NULL`, `records_fetched INTEGER NOT NULL DEFAULT 0`, `records_upserted INTEGER NOT NULL DEFAULT 0`, `records_failed INTEGER NOT NULL DEFAULT 0`, `error_summary TEXT NULL`, `started_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `finished_at TIMESTAMPTZ NULL`.
  - **Индексы:** `INDEX (integration, sync_type, started_at DESC)`.
- **`sync_cursors`**: `id UUID PK`, `integration TEXT NOT NULL`, `stream_name TEXT NOT NULL`, `last_synced_at TIMESTAMPTZ NULL`, `history_backfill_until TIMESTAMPTZ NULL`, `cursor_meta JSONB NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (integration, stream_name)`.

### `cloudshop_raw_records` (Этап 1)
Неизменяемый архив сырых JSON-ответов CloudShop. **При повторной синхронизации исходные записи не перезаписываются.**

| Поле | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | `UUID` | `PK` | ID сырого снимка |
| `source` | `TEXT` | `NOT NULL DEFAULT 'cloudshop'` | Источник |
| `entity_type` | `TEXT` | `NOT NULL` | `store`, `category`, `product`, `product_deleted`, `sale`, `purchase`, `return_sale`, `return_purchase`, `stock_change`, `customer` |
| `external_id` | `TEXT` | `NOT NULL` | Внешний ID записи в CloudShop |
| `payload_hash` | `CHAR(64)` | `NOT NULL` | SHA-256 канонизированного JSON (защита от лишних дублей без перезаписи истории) |
| `raw_payload` | `JSONB` | `NOT NULL` | Полный исходный JSON-объект ответа API |
| `external_updated_at` | `TIMESTAMPTZ` | `NULL` | `updated_at` / `date_modified` из ответа API |
| `sync_run_id` | `UUID` | `NOT NULL, FK -> sync_runs(id)` | В каком запуске получено |
| `received_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` | Время получения ERP |

- **Ограничения и индексы:** `UNIQUE (source, entity_type, external_id, payload_hash)` — если объект не изменился, дубль не создаётся; если изменился, сохраняется новая версия рядом со старой; `INDEX (entity_type, external_id, received_at DESC)`.

### `cloudshop_import_results` (Этап 1)
Отдельный журнал нормализации каждой сырой записи (статусы, ошибки, предупреждения о неполных полях).
- `id UUID PK`, `raw_record_id UUID NOT NULL FK -> cloudshop_raw_records(id)`, `sync_run_id UUID NOT NULL FK -> sync_runs(id)`, `target_entity_type TEXT NULL`, `target_entity_id UUID NULL`, `processing_status TEXT NOT NULL` (`processed`, `skipped_unchanged`, `warning`, `failed`), `error_code TEXT NULL`, `error_message TEXT NULL`, `warnings JSONB NULL`, `processed_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Индексы:** `INDEX (sync_run_id, processing_status)` — разбор ошибок конкретного синка; `INDEX (processing_status, processed_at DESC) WHERE processing_status IN ('failed', 'warning')` — экран проблем импорта.

### `background_jobs` и `worker_heartbeats` (Этап 1)
Очередь задач на PostgreSQL (`FOR UPDATE SKIP LOCKED`) и независимый мониторинг воркера.
- **`background_jobs`**: `id UUID PK`, `job_type TEXT NOT NULL`, `dedup_key TEXT NULL`, `payload JSONB NOT NULL DEFAULT '{}'::jsonb`, `status TEXT NOT NULL DEFAULT 'pending'` (`pending`, `running`, `completed`, `failed`, `dead_letter`), `priority SMALLINT NOT NULL DEFAULT 100`, `attempts SMALLINT NOT NULL DEFAULT 0`, `max_attempts SMALLINT NOT NULL DEFAULT 5`, `run_after TIMESTAMPTZ NOT NULL DEFAULT now()`, `locked_by TEXT NULL`, `locked_at TIMESTAMPTZ NULL`, `started_at TIMESTAMPTZ NULL`, `finished_at TIMESTAMPTZ NULL`, `last_error TEXT NULL`, `result JSONB NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
  - **Ограничения и индексы:**
    - `UNIQUE (dedup_key) WHERE dedup_key IS NOT NULL AND status IN ('pending', 'running')` — защита от дублирования одинаковых фоновых задач;
    - `INDEX (status, priority ASC, run_after ASC) WHERE status = 'pending'` — быстрая выборка `SELECT ... FOR UPDATE SKIP LOCKED`;
    - `INDEX (locked_at) WHERE status = 'running'` — обнаружение зависших задач по таймауту.
- **`worker_heartbeats`**: `worker_id TEXT PK`, `hostname TEXT NULL`, `started_at TIMESTAMPTZ NOT NULL`, `last_heartbeat_at TIMESTAMPTZ NOT NULL`, `active_jobs_count INTEGER NOT NULL DEFAULT 0`, `status TEXT NOT NULL` (`healthy`, `draining`, `stopped`), `meta JSONB NULL`.

---

## Контур К. Файлы и изображения

### `media_files` (Этап 1)
Единый реестр файлов в объектном хранилище (`StorageAdapter`: local / S3) с дедупликацией по содержимому.
- `id UUID PK`, `sha256 CHAR(64) NOT NULL UNIQUE`, `storage_driver TEXT NOT NULL` (`local`, `s3`), `bucket TEXT NULL`, `object_key TEXT NOT NULL UNIQUE`, `public_url TEXT NULL`, `mime_type TEXT NOT NULL`, `size_bytes BIGINT NOT NULL CHECK (size_bytes > 0)`, `original_filename TEXT NULL`, `uploaded_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

### `product_images` (Этап 1)
Связь товаров с фото и контроль фонового зеркалирования из CloudShop в S3.
- `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `media_file_id UUID NULL FK -> media_files(id) ON DELETE RESTRICT`, `source TEXT NOT NULL` (`cloudshop`, `erp`), `source_url TEXT NULL`, `mirror_status TEXT NOT NULL DEFAULT 'pending'` (`pending`, `synced`, `failed`, `local_only`), `mirror_attempts SMALLINT NOT NULL DEFAULT 0`, `mirror_error TEXT NULL`, `last_checked_at TIMESTAMPTZ NULL`, `sort_order INTEGER NOT NULL DEFAULT 0`, `is_primary BOOLEAN NOT NULL DEFAULT FALSE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Ограничения и индексы:** `UNIQUE (product_id, source_url) WHERE source_url IS NOT NULL`; `INDEX (product_id, sort_order)`; `INDEX (mirror_status, last_checked_at) WHERE mirror_status IN ('pending', 'failed')` — очередь зеркалирования фото воркером.

### `document_attachments` (Этап 1 / 4)
Привязка накладных, актов, договоров и сканов к документам.
- `id UUID PK`, `entity_type TEXT NOT NULL` (`purchase_receipt`, `purchase_order`, `sale`, `return`, `stock_adjustment`, `payment`, `supplier`, `online_order`), `entity_id UUID NOT NULL`, `media_file_id UUID NOT NULL FK -> media_files(id) ON DELETE RESTRICT`, `attachment_kind TEXT NULL` (`invoice_scan`, `contract`, `photo`, `other`), `uploaded_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Индексы:** `INDEX (entity_type, entity_id)`, `INDEX (media_file_id)`.

---

## Контур Л. Аналитика и упущенный спрос

### `analytics_calc_runs` (Этап 1 / Stage 2B.4.1)
Обеспечивает версионирование расчётов, прослеживаемость параметров, атомарную публикацию, явную оценку достаточности истории и страницу «Методика и достоверность» (`03_FUNCTIONAL_MAP.md` п. 9.10).
- `id UUID PK`, `metric_family TEXT NOT NULL` (`daily_sales`, `abc_xyz`, `stock_forecast`, `seasonality`, `demand_dynamics`, `customer_metrics`, `product_relations`), `formula_version TEXT NOT NULL`, `period_start TIMESTAMPTZ NOT NULL`, `period_end TIMESTAMPTZ NOT NULL`, `window_start DATE NULL`, `window_end DATE NULL`, `store_timezone TEXT NOT NULL`, `source_tables JSONB NOT NULL`, `params_snapshot JSONB NOT NULL DEFAULT '{}'`, `exclusions_applied JSONB NOT NULL DEFAULT '[]'`, `requested_by_user_id UUID NULL FK -> users(id)`, `background_job_id UUID NULL FK -> background_jobs(id)`, `history_days_available INTEGER NOT NULL DEFAULT 0`, `completeness_pct NUMERIC(5, 2) NULL`, `reliability_status TEXT NOT NULL` (`reliable` | `partial_history` | `insufficient_data`), `missing_cost_rows_count INTEGER NOT NULL DEFAULT 0`, `open_discrepancies_count INTEGER NOT NULL DEFAULT 0`, `rows_product_metrics INTEGER NOT NULL DEFAULT 0`, `rows_sales_metrics INTEGER NOT NULL DEFAULT 0`, `limitations_note TEXT NULL`, `status TEXT NOT NULL` (`queued`, `running`, `completed`, `failed`), `is_published BOOLEAN NOT NULL DEFAULT false`, `published_at TIMESTAMPTZ NULL`, `request_seq BIGSERIAL NOT NULL`, `error_message TEXT NULL`, `queued_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `started_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `finished_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Ограничения и индексы:** частичный уникальный индекс `uq_analytics_calc_runs_published_family (metric_family) WHERE is_published = true` (атомарное переключение под `pg_advisory_xact_lock`, устаревший `request_seq` не перезаписывает более новый опубликованный прогон); индексы `(metric_family, request_seq DESC)`, `(status, queued_at DESC)`.

### `analytics_daily_product_metrics` (Этап 1 / Stage 2B.4.1)
Версионированная по `calc_run_id` дневная витрина товаров (день нарезается по `store_timezone = 'Europe/Samara'`, сохраняются все факты продаж включая услуги — Вариант А).
- `id UUID PK`, `calc_run_id UUID NOT NULL FK -> analytics_calc_runs(id)`, `metric_date DATE NOT NULL`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `product_id UUID NOT NULL FK -> products(id)`, `qty_sold NUMERIC(14, 3) NOT NULL DEFAULT 0`, `revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `discounts NUMERIC(14, 2) NOT NULL DEFAULT 0`, `cogs NUMERIC(14, 2) NULL`, `gross_profit NUMERIC(14, 2) NULL`, `qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0`, `returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `net_qty NUMERIC(14, 3) NOT NULL DEFAULT 0`, `net_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `known_cost_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `missing_cost_rows_count INTEGER NOT NULL DEFAULT 0`, `checks_count INTEGER NOT NULL DEFAULT 0`, `end_of_day_stock NUMERIC(14, 3) NULL`, `stock_confirmed BOOLEAN NOT NULL DEFAULT false`, `is_oos_day BOOLEAN NULL`, `is_excluded_from_assortment_analytics BOOLEAN NOT NULL DEFAULT false`, `cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0`.
- **Ограничения и индексы:** `UNIQUE (calc_run_id, metric_date, warehouse_id, product_id)`; индексы `(calc_run_id, warehouse_id, metric_date DESC)`, `(calc_run_id, product_id, metric_date DESC)`, `(calc_run_id, is_excluded_from_assortment_analytics, metric_date DESC)`.

### `analytics_daily_sales_metrics` (Stage 2B.4.1)
Версионированная по `calc_run_id` дневная витрина продаж по `(metric_date, warehouse_id, channel)`.
- `id UUID PK`, `calc_run_id UUID NOT NULL FK -> analytics_calc_runs(id)`, `metric_date DATE NOT NULL`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `channel TEXT NOT NULL`, `checks_count INTEGER NOT NULL DEFAULT 0`, `returns_count INTEGER NOT NULL DEFAULT 0`, `gross_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `returns_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `net_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `discounts NUMERIC(14, 2) NOT NULL DEFAULT 0`, `qty_sold NUMERIC(14, 3) NOT NULL DEFAULT 0`, `qty_returned NUMERIC(14, 3) NOT NULL DEFAULT 0`, `net_qty NUMERIC(14, 3) NOT NULL DEFAULT 0`, `avg_check NUMERIC(14, 2) NULL`, `known_cost_revenue NUMERIC(14, 2) NOT NULL DEFAULT 0`, `known_cogs NUMERIC(14, 2) NULL`, `cost_coverage_pct NUMERIC(5, 2) NOT NULL DEFAULT 0`, `missing_cost_rows_count INTEGER NOT NULL DEFAULT 0`, `excluded_documents_count INTEGER NOT NULL DEFAULT 0`.
- **Ограничения и индексы:** `UNIQUE (calc_run_id, metric_date, warehouse_id, channel)`; `INDEX (calc_run_id, warehouse_id, metric_date DESC)`.

### `analytics_excluded_documents` (Stage 2B.4.1)
Неразрушающий реестр исключений с мягким отзывом (`is_active`, `revoked_by_user_id`, `revoked_at`, `revoke_note`) и аудитом в `audit_logs` (отдельная таблица истории не создаётся).
- `id UUID PK`, `exclusion_level TEXT NOT NULL` (`stock_movement` | `document_item` | `document`), `stock_movement_id UUID NULL FK -> stock_movements(id)`, `document_item_id UUID NULL`, `document_id UUID NULL`, `entity_type TEXT NOT NULL`, `external_id TEXT NULL`, `exclusion_scope TEXT NOT NULL` (`stock_and_analytics` | `analytics_only`), `reason TEXT NOT NULL`, `note TEXT NULL`, `is_active BOOLEAN NOT NULL DEFAULT true`, `excluded_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `revoked_by_user_id UUID NULL FK -> users(id)`, `revoked_at TIMESTAMPTZ NULL`, `revoke_note TEXT NULL`.
- **Стартовый сид `0003`:** пара `23.07.2019` (`23f460cf-96be-41b3-bf50-cc7bb5204065`, `767ad304-45e8-4301-a4d8-22c3d5b03573`, `stock_and_analytics`) и тестовый заказ `#7274` (`15a93b1f-4034-4561-8fd6-1d50f379e48b`, `analytics_only`, `test_order_woocommerce`).

### `products.strategic_role` и `product_strategic_role_history` (Stage 2B.4.2)
- В `products` добавлена колонка `strategic_role TEXT NOT NULL DEFAULT 'standard'` с `CHECK` на 7 утверждённых ролей (`core`, `strategic`, `long_tail`, `complementary`, `seasonal`, `experimental`, `standard`) и частичным индексом `idx_products_strategic_role`.
- **`product_strategic_role_history`** — неизменяемый журнал ручных изменений роли (принцип «Эксперт + алгоритм»): `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `old_role TEXT NOT NULL`, `new_role TEXT NOT NULL`, `change_source TEXT NOT NULL` (`manual_expert` | `algorithm_suggestion_accepted`), `suggested_role TEXT NULL`, `reason_code TEXT NOT NULL`, `comment TEXT NULL`, `changed_by_user_id UUID NOT NULL FK -> users(id)`, `changed_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Индекс: `(product_id, changed_at DESC)`.

### `analytics_assortment_snapshots` (Stage 2B.4.2 + Stage 2B.4.3 + Stage 2B.4.4)
Версионированные по `calc_run_id` ассортиментные срезы ABC/XYZ, Syntetos–Boylan (`smooth` / `erratic` / `intermittent` / `lumpy` / `ultra_rare` / `no_sales`, сегменты `S0`–`S4`), OOS-отфильтрованного `cv_oos_adjusted`, участия в мульти-чеках, текущей и рекомендованной (`suggested_strategic_role`) роли товара (при Варианте А: услуги помечены `is_excluded_from_assortment_analytics = true` и не участвуют в ABC/XYZ), **полного контура управления запасами (`Stage 2B.4.3`)** и **двухконтурной маржинальности и GMROI (`Stage 2B.4.4`)**.
- **Ключевые поля Stage 2B.4.2 (45 колонок, миграция `0004`):** `id UUID PK`, `calc_run_id`, `snapshot_date`, `window_start`, `window_end`, `warehouse_id`, `product_id`, `is_active_at_snapshot`, `is_excluded_from_assortment_analytics`, выручка/кол-во/возвраты/доли, `known_cost_revenue`, `known_cogs`, `known_gross_profit`, `cost_coverage_pct`, `abc_revenue_class`, `abc_profit_class` (`NULL` при `cost_coverage_pct < 80%`), `xyz_class`, `xyz_reason` (`zero_sales_with_stock` никогда не даёт `'X'`), `cv_oos_adjusted`, `adi` (`>= 1.0`), `cv2`, `zero_rate`, `demand_pattern`, `demand_segment`, `valid_months_count`, `active_months_count`, `active_valid_months_count`, `in_stock_days_in_window`, `total_days_in_window`, `total_checks_count`, `multi_item_checks_count`, `multi_item_checks_share`, `total_checks_share_pct`, `strategic_role`, `is_protected_role`, `suggested_strategic_role`, `suggested_role_reason`, `reliability_status`, `metrics_breakdown JSONB`.
- **Ключевые поля Stage 2B.4.3 (+27 колонок, миграция `0005`):** `stock_health`, `health_reason_code`, `health_reason_details JSONB`, `is_new_arrival_protected`, `current_physical_qty`, `current_reserved_qty`, `current_available_qty`, `stock_sync_status`, `in_stock_days`, `oos_days`, `unknown_stock_days`, `in_stock_ratio`, `avg_daily_sales_oos`, `avg_confirmed_stock`, `days_of_stock_left`, `months_of_stock_coverage`, `turnover_days`, `last_sale_date`, `last_movement_date`, `last_inflow_date`, `days_without_sales`, `days_without_movements`, `days_since_last_inflow`, `sold_180d_qty`, `stock_value_purchase`, `stock_value_purchase_source`, `stock_value_retail`. В `system_settings` добавлены ключи `analytics.stock_health_thresholds` (Профиль A) и `analytics.stock_health_formula_version` (`"stage2b43_v1"`).
- **Ключевые поля Stage 2B.4.4 (+18 колонок, миграция `0006`, итого 90 колонок):** `known_cost_qty`, `qty_cost_coverage_pct`, `factual_margin_pct`, `factual_markup_pct`, `factual_margin_reliability` (`reliable`/`partial`/`insufficient_data`), `estimated_covered_revenue`, `estimated_covered_qty`, `estimated_cogs_by_purchase`, `estimated_returns_cogs`, `estimated_gross_profit_by_purchase`, `estimated_cost_coverage_pct`, `estimated_qty_cost_coverage_pct`, `estimated_margin_pct`, `estimated_markup_pct`, `estimated_margin_tag` (`estimated_not_accounting` или `NULL`), `estimated_margin_reliability` (`estimated`/`insufficient_data`), `gmroi_factual`, `gmroi_estimated`. В `system_settings` добавлены `analytics.margin_formula_version` (`"stage2b44_v1"`), `analytics.reliability_thresholds` (`{"reliableCoveragePct": 80, "displayMinCoveragePct": 1}`), `analytics.rfm_formula_version` (`"stage2b44_v1"`) и `analytics.rfm_thresholds` (Профиль A).
- **Ограничения и индексы:** `UNIQUE (calc_run_id, warehouse_id, product_id)`; `chk_analytics_assortment_stock_health` (строго 7 статусов BR-066), `chk_analytics_assortment_stock_val_source`, `chk_analytics_assortment_factual_margin_rel`, `chk_analytics_assortment_estimated_margin_tag`, `chk_analytics_assortment_estimated_margin_rel`; индексы `(calc_run_id, abc_revenue_class, xyz_class)`, `(calc_run_id, strategic_role)`, `(calc_run_id, demand_pattern)`, `(calc_run_id, product_id)`, `idx_analytics_assortment_run_stock_health`, `idx_analytics_assortment_run_health_reason`, `idx_analytics_assortment_run_factual_rel`, `idx_analytics_assortment_run_est_rel`. *(Сценарное поле `reorder_point_qty` реализовано в таблице `analytics_demand_forecasts`, Stage 2B.4.5 — см. ниже.)*

### `customer_metrics` (Stage 2B.4.4)
Версионированные по `calc_run_id` RFM-метрики исключительно достоверно идентифицированных необъединённых покупателей (`customers.merged_into_customer_id IS NULL`). Анонимные продажи и непривязанные возвраты не распределяются между клиентами (режим `partial_history`, D-06, Профиль A).
- **Ключевые поля:** `calc_run_id` (PK, FK → `analytics_calc_runs`), `customer_id` (PK, FK → `customers`), `first_purchase_at`, `last_purchase_at`, `recency_days`, `purchases_count`, `gross_spent`, `returns_count`, `returns_amount`, `net_spent`, `avg_check`, `r_score`, `f_score`, `m_score`, `rfm_segment`, `reliability_status`, `limitations_note`.
- **Ограничения и индексы:** `chk_customer_metrics_rfm_segment` (6 сегментов `valuable`/`loyal`/`new`/`one_time`/`inactive`/`lost` или `NULL`), `chk_customer_metrics_reliability`, `chk_customer_metrics_scores` (`1..5`), `chk_customer_metrics_f0_nulls` (при `purchases_count = 0` поля `rfm_segment`, `avg_check`, `r_score`, `f_score`, `m_score` строго `NULL`); индексы `idx_customer_metrics_run_segment`, `idx_customer_metrics_run_net_spent`, `idx_customer_metrics_run_recency`.

### `analytics_basket_pairs` (Stage 2B.4.2)
Версионированные по `calc_run_id` направленные пары совместных покупок `(anchor_product_id, companion_product_id)`. Строгое ограничение `CHECK (relation_nature = 'stat_bought_together')` — **НЕ** является технической совместимостью или взаимозаменяемостью.
- **Поля:** `id UUID PK`, `calc_run_id`, `window_start`, `window_end`, `anchor_product_id`, `companion_product_id`, `co_purchase_checks_count`, `anchor_checks_count`, `companion_checks_count`, `total_basket_checks_count`, `support`, `confidence`, `reverse_confidence`, `lift`, `companion_revenue_total`, `avg_companion_revenue_per_anchor`, `anchor_in_stock_now`, `companion_in_stock_now` (`NULL` при `unknown`), `companion_current_qty` (`NULL` при `unknown`), `relation_nature`, `low_support_flag`.
- **Ограничения и индексы:** `UNIQUE (calc_run_id, anchor_product_id, companion_product_id)`, `CHECK (anchor_product_id <> companion_product_id)`; индексы `(calc_run_id, anchor_product_id, co_purchase_checks_count DESC)`, `(calc_run_id, companion_product_id)`, `(calc_run_id, companion_in_stock_now, lift DESC)`.

### `analytics_demand_forecasts`, `analytics_forecast_model_overrides`, `analytics_recommendation_feedback` (Stage 2B.4.5, миграция `0007`)
- **`analytics_demand_forecasts` (версионирована по `calc_run_id`):** уровни `store` (`STORE_TOTAL`), `category`, `product`; горизонты `1`, `2`, `3` мес.; `model_recommended`, `model_used`, `model_overridden_by_expert`, `fallback_triggered`/`fallback_reason`, `point_forecast_qty`, `baseline_forecast_qty` (`naive`), квантили `q80_qty <= q90_qty <= q95_qty` (`markov_bootstrap_v1`, seed `20261218`), `backtest_wape`/`mase`/`bias`/`pinball` (без MAPE), `alternatives_comparison_json`, сценарный ROP (`rop_blocked`, `rop_block_reason`, `assumed_lead_time = true`, `service_level_target`/`quantile`, `safety_stock_qty`, `reorder_point_qty`, `recommended_reorder_qty`, `rop_scenarios_json` для `7/14/30` дн.), `recommendation_type`/`priority`/`recommendation_card_json`. CHECK-инварианты: `S0` → все прогнозные/квантильные/ROP поля `NULL`; `rop_blocked = true` → `safety_stock_qty`/`reorder_point_qty`/`recommended_reorder_qty` `NULL`; монотонность квантилей.
- **`analytics_forecast_model_overrides` (append-only):** неизменяемая история экспертных переопределений моделей (`entity_level`, `entity_id`, `horizon_months`, `previous_model`, `override_model`, `reason >= 3` симв., `overridden_by_user_id`, `is_active`, `revoked_at`). Уникальный частичный индекс по активному переопределению на `(entity_level, entity_id, horizon_months)`.
- **`analytics_recommendation_feedback` (append-only):** неизменяемый журнал решений эксперта по консультативным карточкам (`calc_run_id`, `forecast_id`, `product_id`, `rec_type`, `recommended_action_json`, `expert_decision` `accept`/`modify`/`reject`/`defer`, `expert_qty`, `reason_code`, `comment`, `decided_by_user_id`, `post_eval_json`).
- **Ключи `system_settings` (Stage 2B.4.5):** `analytics.forecast_formula_version` (`"stage2b45_v1"`), `analytics.forecast_params` (`bootstrapSeed`, `bootstrapIterations`, `backtestCutoffs`, пороги моделей, `s2FallbackBiasLimitPct`, `scenarioLeadTimeDays`), `analytics.service_level_matrix` (приоритет: категория → `strategic_role` → `ABC` → `default 0.80`).


### `unmet_demand_entries` (Stage 2B.4.6, миграция `0008`)
Быстрая фиксация неудовлетворённого спроса, отказов и исходов предложения аналогов по принципу **D-09: ноль обязательных ручных полей**.
- `id UUID PK`, `warehouse_id UUID NULL FK -> warehouses(id) ON DELETE SET NULL`, `product_id UUID NULL FK -> products(id) ON DELETE SET NULL`, `category_id UUID NULL FK -> categories(id) ON DELETE SET NULL`, `free_text_query TEXT NULL`, `requested_qty NUMERIC(14, 3) NULL` (`CHECK IS NULL OR > 0`), `reason_code TEXT NULL` (`out_of_stock` | `not_in_assortment` | `price_too_high` | `wrong_specs` | `waiting_delivery` | `other`), `analog_outcome TEXT NULL` (`accepted` | `rejected` | `not_offered` | `unknown`), `offered_product_id UUID NULL FK -> products(id) ON DELETE SET NULL`, `channel TEXT NULL` (`retail_store` | `phone` | `online_chat` | `site_search` | `site_notify` | `other`), `comment TEXT NULL`, `estimated_unit_price NUMERIC(14, 2) NULL` (`CHECK IS NULL OR > 0`), `created_by_user_id UUID NOT NULL FK -> users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Инвариант D-09:** отсутствуют `NOT NULL` и перекрёстный `CHECK (product_id IS NOT NULL OR free_text_query IS NOT NULL)` на любых пользовательских полях.
- **Индексы:** `(created_at DESC)`, `(product_id, created_at DESC)`, `(category_id, created_at DESC)`, `(warehouse_id, created_at DESC)`, `(reason_code)`, `(analog_outcome)`, `(channel)` и `GIN (free_text_query gin_trgm_ops) WHERE free_text_query IS NOT NULL`.

### `product_relations` (Этап 5)
Жёсткое разделение статистических связей и подтверждённой технической совместимости.
- `id UUID PK`, `product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `related_product_id UUID NOT NULL FK -> products(id) ON DELETE CASCADE`, `CHECK (product_id <> related_product_id)`, `relation_type TEXT NOT NULL` (`stat_bought_together`, `accessory`, `interchangeable`, `verified_compatibility`), `origin TEXT NOT NULL` (`sales_statistics`, `manual_expert`, `description_extracted`), `confidence_score NUMERIC(5, 4) NULL`, `co_occurrence_count INTEGER NULL`, `verified_by_user_id UUID NULL FK -> users(id)`, `verified_at TIMESTAMPTZ NULL`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Ограничения и индексы:** `UNIQUE (product_id, related_product_id, relation_type)`; `INDEX (product_id, relation_type, confidence_score DESC)`.

### `internal_notes` (Этап 1)
Внутренние аналитические заметки (не затрагивают CloudShop).
- `id UUID PK`, `entity_type TEXT NOT NULL`, `entity_id UUID NOT NULL`, `author_user_id UUID NOT NULL FK -> users(id)`, `body TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **Индексы:** `INDEX (entity_type, entity_id, created_at DESC)`.

---

## Контур М. Промышленный кассовый контур (Stage 4B) и Единый реестр документов (`VIEW`)

- **`cash_registers` (Stage 4B):** `id UUID PK`, `warehouse_id UUID NOT NULL FK -> warehouses(id)`, `code TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `default_cash_account_id UUID NULL`, `hardware_profile JSONB NULL`, `fiscal_device_meta JSONB NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `created_at TIMESTAMPTZ`.
- **`cash_shifts` (Stage 4B):** `id UUID PK`, `cash_register_id UUID NOT NULL FK -> cash_registers(id)`, `shift_number INTEGER NOT NULL`, `opened_by_user_id UUID NOT NULL FK -> users(id)`, `closed_by_user_id UUID NULL FK -> users(id)`, `opened_at TIMESTAMPTZ NOT NULL`, `closed_at TIMESTAMPTZ NULL`, `opening_cash NUMERIC(14, 2) NOT NULL DEFAULT 0`, `expected_cash NUMERIC(14, 2) NULL`, `actual_cash NUMERIC(14, 2) NULL`, `cash_diff NUMERIC(14, 2) NULL`, `status TEXT NOT NULL CHECK (status IN ('open', 'closed'))`, `closing_note TEXT NULL`. Частичный `UNIQUE (cash_register_id) WHERE status = 'open'` — на одной кассе не более одной открытой смены.
- **`cash_shift_operations` (Stage 4B):** `id UUID PK`, `cash_shift_id UUID NOT NULL FK -> cash_shifts(id)`, `operation_type TEXT NOT NULL CHECK (operation_type IN ('cash_in', 'cash_out'))`, `amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0)`, `reason TEXT NOT NULL`, `payment_id UUID NULL`, `actor_user_id UUID NOT NULL FK -> users(id)`, `idempotency_key TEXT NOT NULL UNIQUE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
- **`pos_payment_transactions` (Stage 4B):** разделяет факт продажи и факт оплаты (`id UUID PK`, `cash_shift_id UUID NOT NULL FK -> cash_shifts(id)`, `document_type TEXT NOT NULL CHECK (document_type IN ('sale', 'return'))`, `document_id UUID NOT NULL`, `payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'sbp'))`, `amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0)`, `status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed', 'refunded'))`, `terminal_provider TEXT NULL`, `external_tx_id TEXT NULL`, `idempotency_key TEXT NOT NULL UNIQUE`, `meta JSONB NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`).
- **`kkt_registrations` (Stage 4B, +1 новая сущность Контура М):** карточка регистрации конкретной ККТ в ФНС для жёсткой сверки `Pre-Fiscal Validation Gate` (`id UUID PK`, `cash_register_id UUID NOT NULL FK -> cash_registers(id)`, `rnm TEXT NOT NULL`, `fn_serial TEXT NOT NULL`, `ffd_version TEXT NOT NULL` (`1.05` \| `1.1` \| `1.2`), `firmware_version TEXT NULL`, **`registered_sno_mask_1062 SMALLINT NOT NULL`** *(битовая маска **всех** зарегистрированных СНО, тег `1062`, **НЕ** путать с одиночным битом чека `1055`!)*, `supports_vat_22 BOOLEAN NOT NULL DEFAULT FALSE`, `supports_ausn_bits BOOLEAN NOT NULL DEFAULT FALSE` *(запрещено `TRUE` до `01.03.2027` и подтверждённой прошивки/ФН)*, `supports_marking BOOLEAN NOT NULL DEFAULT FALSE`, `valid_from DATE NOT NULL`, `valid_to DATE NULL`, `status TEXT NOT NULL` (`active` \| `re_registration_required` \| `expired`), `verified_at TIMESTAMPTZ NULL`, `verified_by_user_id UUID NULL FK -> users(id)`).
- **`fiscal_receipts`, `fiscal_attempts` и `fiscal_jobs` (Stage 4B, +1 новая сущность `fiscal_attempts` Контура М):** модульная готовность к реальной фискализации (конкретная модель ККТ/ОФД не выдумывается заранее и подключается через `FiscalAdapter`; ERP выполняет **fail-closed** `Pre-Fiscal Validation Gate`, передаёт налоговые реквизиты из **Контура Н `Stage 4B.0`** и хранит результат без дублирования ОФД, `BR-107`, `BR-109`, `BR-111`; режим **НПД `422-ФЗ` сюда НЕ маршрутизируется**, `BR-110`):
  - `fiscal_receipts`: `id UUID PK`, `document_type TEXT NOT NULL` (`sale` \| `return`), `document_id UUID NOT NULL`, `cash_shift_id UUID NULL FK -> cash_shifts(id)`, `kkt_registration_id UUID NULL FK -> kkt_registrations(id)`, `receipt_kind TEXT NOT NULL` (`sell` \| `sell_refund` \| `non_fiscal_slip` \| `correction`), `fiscal_status TEXT NOT NULL` (`not_required` \| `blocked_validation` \| `pending` \| `dispatching` \| `unknown_outcome` \| `requires_reconciliation` \| `fiscalized` \| `failed_before_dispatch`), `fn_number TEXT NULL`, `fd_number TEXT NULL`, `fpd_code TEXT NULL`, `ofd_url TEXT NULL`, **`tax_snapshot_json JSONB NULL`** *(неизменяемый **16-элементный** снимок применённых правил: `1` `applied_tax_regime_code`, `2` `tax_regime_version_id`, `3` `tax_vat_profile_id`, `4` `tax_patent_id`, `5` `tax_activity_type_id`, `6` `sno_bit_index_1055` (**ровно 1 бит**), `7` `kkt_registered_sno_mask_1062` (маска ККТ), `8` `ffd_version_and_order_ref` (`ffd_reference_registry_id`), `9` `kkt_rnm_and_fn`, `10` `pre_fiscal_validation_log_id`, `11` `lines[].vat_tag_1199` + ставка, `12` `lines[].payment_subject_1212`, `13` `lines[].payment_method_1214` (вычислено из состояния оплаты/отгрузки, не из карточки товара), `14` `lines[].measure_unit_2108`, `15` `operation_payment_recognition_dates`, `16` `calculation_basis_and_rounding_notes`)*, `fiscalized_at TIMESTAMPTZ NULL`, `raw_response JSONB NULL`, `created_at TIMESTAMPTZ`.
  - **`fiscal_attempts` (transactional outbox и защита от дублей чеков, `BR-111`):** `id UUID PK`, `fiscal_receipt_id UUID NOT NULL FK -> fiscal_receipts(id)`, `attempt_no INTEGER NOT NULL`, `idempotency_key TEXT NOT NULL UNIQUE`, `request_sha256 TEXT NOT NULL`, `request_payload_json JSONB NOT NULL`, `dispatch_state TEXT NOT NULL` (`queued` \| `sent_awaiting_ack` \| `confirmed` \| `rejected_before_fd` \| `unknown_outcome` \| `requires_reconciliation`), `sent_at TIMESTAMPTZ NULL`, `ack_at TIMESTAMPTZ NULL`, `raw_response_json JSONB NULL`, `reconciled_by_user_id UUID NULL FK -> users(id)`, `reconciled_at TIMESTAMPTZ NULL`, `reconciliation_note TEXT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`. **Правило:** после перехода в `sent_awaiting_ack` / `unknown_outcome` слепой автоматический retry **запрещён** (нет ложного обещания `exactly-once`).
  - `fiscal_jobs`: `id UUID PK`, `fiscal_receipt_id UUID NOT NULL FK -> fiscal_receipts(id)`, `status TEXT NOT NULL` (`pending` \| `processing` \| `completed` \| `awaiting_reconciliation` \| `failed_before_dispatch`), `attempts SMALLINT NOT NULL DEFAULT 0`, `last_error TEXT NULL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`.
- **Системные флаги POS (`system_settings`, Stage 4B):** `pos_web_enabled` (`true`/`false`), `pos_windows_enabled` (`true`/`false`), `pos_fiscal_mode` (`disabled_dev` | `adapter_active`).
- **Представление `v_documents_registry`** (SQL `VIEW`): единая проекция `(doc_type, doc_id, doc_number, doc_date, status, warehouse_id, counterparty_type, counterparty_id, total_amount, source, created_by_user_id)` поверх профильных документных таблиц, расширяемая через `CREATE OR REPLACE VIEW` по этапам `00_MASTER_PLAN.md v2.12`:
  - **Этап 1 (развёрнуто в `0002`):** `purchase_receipts`, `sales`, `returns`, `stock_adjustments`;
  - **Stage 3C:** добавляются `stock_transfers`, `inventory_counts`;
  - **Stage 3D:** добавляется `purchase_orders`;
  - **Stage 4C:** добавляется `payments`;
  - **Stage 5:** добавляется `online_orders`.

---

## Контур Н. Налоговый контур ИП (РФ) (`Stage 4B.0` + `Stage 4D` — ПРОЕКТИРУЕМЫЕ СУЩНОСТИ, НЕ СОЗДАНЫ В БД)

> **Ограничение (`2026-12-23`):** ниже зафиксирована переработанная концептуальная логическая модель **Контура Н** из **`17` сущностей** (**`10`** для `Stage 4B.0` и **`7`** для `Stage 4D`), плюс **`2`** новые фискальные сущности в **Контуре М** (`Stage 4B`: `kkt_registrations`, `fiscal_attempts`) — итого **`19` новых проектируемых сущностей**. **Миграции и таблицы в PostgreSQL НЕ созданы.** В коде и схеме **запрещён хардкод** конкретного режима заказчика, ставок, лимитов и дат, а также любые молчаливые fallback (например, **`DEFAULT 1` для тега `1212` запрещён**). Вся настройка выполняется версионируемыми строками с `effective_from` / `effective_to`. Все денежные суммы — строго `NUMERIC(14, 2)` (без `FLOAT`/`DOUBLE`).

### Н.1. Конфигурационная база, нормативный реестр ФФД и gate для кассы/ККТ (`Stage 4B.0` — `10` сущностей)

| № | Сущность (таблица) | Ключевые поля, FK и ограничения | Индексы и инварианты неизменяемости |
|---|---|---|---|
| 1 | **`taxpayer_profiles`** | `id UUID PK`, `legal_form TEXT NOT NULL CHECK (legal_form = 'ip')`, `display_name TEXT NOT NULL`, `inn_masked_or_encrypted TEXT NULL` *(ПДн/реквизит без открытых секретов)*, `region_code TEXT NULL` *(субъект РФ для региональных ставок)*, `tax_accounting_start_date DATE NULL`, `employees_count_declared INTEGER NULL`, `fixed_assets_value NUMERIC(14, 2) NULL`, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `version INTEGER NOT NULL DEFAULT 1`, `created_at/updated_at TIMESTAMPTZ` | `UNIQUE (is_active) WHERE is_active = TRUE` (один активный профиль ИП в текущей инсталляции ERP; оптимистичная блокировка `version`) |
| 2 | **`tax_regimes`** | `id UUID PK`, `code TEXT NOT NULL UNIQUE` (`osno`, `usn_income`, `usn_income_expense`, `psn`, `eshn`, `ausn_income`, `ausn_income_expense`, `npd`), `name TEXT NOT NULL`, **`ffd_sno_bit_index SMALLINT NULL`** *(номер бита Табл. 6 ФФД: `0`–`5`, для АУСН `6`/`7` с `01.03.2027`)*, **`ffd_sno_bitmask SMALLINT NULL`** *(десятичное значение байта `2^bit`: `1`/`2`/`4`/`16`/`32`, для АУСН `64`/`128` с `01.03.2027`; **НЕ** путать с индексом бита!)*, **`ffd_sno_effective_from DATE NULL`** *(для `ausn_*` строго `2027-03-01` по `ЕД-1-20/658@`)*, **`uses_kkt BOOLEAN NOT NULL`** *(`npd` = `FALSE`, отдельный маршрут `BR-110`)*, **`experiment_ends_at DATE NULL`** *(для `ausn_*` = `2027-12-31` по `17-ФЗ`)*, `is_mono_regime BOOLEAN NOT NULL` (`ausn*`, `npd` = `TRUE`), `forbids_resale BOOLEAN NOT NULL` (`npd` = `TRUE`), `compatible_with_codes TEXT[] NOT NULL DEFAULT '{}'`, `is_active BOOLEAN NOT NULL DEFAULT TRUE` | Сидируется как нормативный справочник **без выбора режима заказчика**. Запрещено передавать `6`/`7` как байт `1055`/`1062` и применять коды АУСН до `2027-03-01`. Законность совмещения проверяется по `is_mono_regime` и `compatible_with_codes` (`BR-102`) |
| 3 | **`tax_regime_versions`** | `id UUID PK`, `tax_regime_id UUID NOT NULL FK -> tax_regimes(id)`, `region_code TEXT NULL` (`NULL` = федеральная норма), `effective_from DATE NOT NULL`, `effective_to DATE NULL`, `base_rate_pct NUMERIC(6, 3) NULL`, `min_tax_rate_pct NUMERIC(6, 3) NULL`, `progressive_brackets_json JSONB NULL` *(напр. 5-ступенчатая шкала НДФЛ)*, `limits_json JSONB NOT NULL` *(раздельные версионируемые пороги с собственным `legal_basis`: освобождение от НДС УСН по `ст. 145 НК РФ` / `228-ФЗ`; утрата права на ПСН по `п. 6 ст. 346.45 НК РФ` / `425-ФЗ`: `20/15/10 млн ₽` в `2026/2027/2028+`; численность/ОС/дефлятор — **без хардкода в коде**)*, `legal_basis TEXT NOT NULL`, `supersedes_version_id UUID NULL FK -> tax_regime_versions(id)`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ` | `CHECK (effective_to IS NULL OR effective_to >= effective_from)`; `INDEX (tax_regime_id, region_code, effective_from DESC)`. **Версии append-only** после использования в `fiscal_receipts`/`tax_events` (`BR-103`) |
| 4 | **`tax_vat_profiles`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `vat_mode TEXT NOT NULL` (`exempt`, `special_5`, `special_7`, `general`), `default_vat_rate_pct NUMERIC(6, 3) NULL`, `default_ffd_tag_1199 SMALLINT NOT NULL`, `allows_input_vat_deduction BOOLEAN NOT NULL DEFAULT FALSE`, `effective_from DATE NOT NULL`, `effective_to DATE NULL`, `legal_basis TEXT NULL`, `reason TEXT NULL`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ` | `EXCLUDE USING gist` или транзакционная проверка непересечения `[effective_from, effective_to]` на профиль; хранит переходы (в т.ч. `20% → 22%` по `425-ФЗ` и `ЕД-7-20/1050@` с `05.01.2026`, `exempt → special_5`) без переписывания истории; окно `01.01–04.01.2026` помечается для явного подтверждения бухгалтером |
| 5 | **`tax_activity_types`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `code TEXT NOT NULL`, `name TEXT NOT NULL`, `okved_code TEXT NULL`, `region_code TEXT NULL`, `municipality_code TEXT NULL`, `is_resale_trade BOOLEAN NOT NULL DEFAULT FALSE`, `is_psn_eligible BOOLEAN NOT NULL DEFAULT FALSE` *(проверка ограничений `п. 3 ст. 346.43 НК РФ`)*, `is_active BOOLEAN NOT NULL DEFAULT TRUE`, `UNIQUE (taxpayer_profile_id, code)` | Используется для раздельного учёта (`п. 8 ст. 346.18`), проверки запрета перепродажи при НПД и допустимости ПСН |
| 6 | **`tax_patents`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `activity_type_id UUID NOT NULL FK -> tax_activity_types(id)`, `warehouse_id UUID NULL FK -> warehouses(id)`, `patent_number TEXT NOT NULL`, `region_code TEXT NOT NULL`, `municipality_code TEXT NULL`, `object_address TEXT NULL`, `object_kind TEXT NULL`, `valid_from DATE NOT NULL`, `valid_to DATE NOT NULL`, `potential_income NUMERIC(14, 2) NOT NULL`, `patent_cost NUMERIC(14, 2) NOT NULL`, `status TEXT NOT NULL` (`active`, `expired`, `lost_right`, `cancelled`), `lost_right_at DATE NULL`, `note TEXT NULL`, `created_at/updated_at TIMESTAMPTZ` | `CHECK (valid_to >= valid_from)`; `INDEX (taxpayer_profile_id, status, valid_from, valid_to)`; отдельный статус `lost_right` не удаляет исходные события/чеки; при утрате права учитывается правовая неоднозначность `п. 6 ст. 346.45 НК РФ` (пересчёт на ОСНО vs УСН — требуется явное подтверждение бухгалтера) |
| 7 | **`tax_regime_assignments`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `tax_regime_id UUID NOT NULL FK -> tax_regimes(id)`, `tax_regime_version_id UUID NOT NULL FK -> tax_regime_versions(id)`, `activity_type_id UUID NULL FK -> tax_activity_types(id)`, `warehouse_id UUID NULL FK -> warehouses(id)`, `cash_register_id UUID NULL` *(FK на `cash_registers` в `4B`)*, `patent_id UUID NULL FK -> tax_patents(id)`, `is_primary BOOLEAN NOT NULL DEFAULT FALSE`, `priority SMALLINT NOT NULL DEFAULT 100`, `effective_from DATE NOT NULL`, `effective_to DATE NULL`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ` | `CHECK (effective_to IS NULL OR effective_to >= effective_from)`; индекс для быстрого резолва `(taxpayer_profile_id, warehouse_id, activity_type_id, effective_from)`. При сохранении валидируется законность совмещения всех одновременно активных режимов (`BR-102`) |
| 8 | **`product_tax_attributes`** | `id UUID PK`, `product_id UUID NULL FK -> products(id)`, `category_id UUID NULL FK -> categories(id)`, `tax_vat_rate_override_pct NUMERIC(6, 3) NULL`, `ffd_vat_tag_1199_override SMALLINT NULL`, **`ffd_payment_subject_1212 SMALLINT NULL`** *(**БЕЗ `DEFAULT 1`!** Неопределённость обязательна к блокировке в `Pre-Fiscal Validation Gate`)*, **`classification_status TEXT NOT NULL DEFAULT 'unclassified'`** (`unclassified` \| `confirmed` \| `needs_review`), `is_excisable BOOLEAN NULL`, `marking_category TEXT NULL`, `psn_restricted_category TEXT NULL` *(контроль `ст. 346.43 п. 3 НК РФ`)*, `measure_unit_ffd_2108 SMALLINT NULL`, `activity_type_id UUID NULL FK -> tax_activity_types(id)`, `effective_from DATE NOT NULL`, `effective_to DATE NULL`, `reason TEXT NULL`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ` | `CHECK ((product_id IS NOT NULL)::int + (category_id IS NOT NULL)::int = 1)`. **Поле `1214` (признак способа расчёта) здесь ЗАПРЕЩЕНО** — вычисляется только из состояния оплаты/отгрузки конкретного документа! **Любой `DEFAULT 1` для `1212` ЗАПРЕЩЁН** (`BR-109`) |
| 9 | **`ffd_reference_registry`** | `id UUID PK`, `registry_kind TEXT NOT NULL` (`sno_1055_1062` \| `vat_1199` \| `payment_subject_1212` \| `payment_method_1214` \| `measure_unit_2108`), `code TEXT NOT NULL`, `bit_index SMALLINT NULL`, `bitmask_value SMALLINT NULL`, `ffd_versions TEXT[] NOT NULL`, `label TEXT NOT NULL`, `legal_order_ref TEXT NOT NULL` *(напр. `ЕД-7-20/1038@`, `ЕД-7-20/236@`, `ЕД-7-20/1050@`, `ЕД-1-20/658@`)*, `minjust_ref TEXT NULL`, `effective_from DATE NOT NULL`, `effective_to DATE NULL`, `is_repealed BOOLEAN NOT NULL DEFAULT FALSE`, `created_at TIMESTAMPTZ` | `UNIQUE (registry_kind, code, effective_from)`. Единый версионируемый источник допустимых кодов ФФД и дат вступления в силу для `TaxRuleResolver` и `Pre-Fiscal Validation Gate`; изменения только через новые строки (`append-only`) |
| 10 | **`pre_fiscal_validation_logs`** | `id UUID PK`, `document_type TEXT NOT NULL` (`sale` \| `return` \| `prepayment`), `document_id UUID NOT NULL`, `cash_register_id UUID NULL`, `kkt_registration_id UUID NULL`, `decision TEXT NOT NULL` (`PASS` \| `BLOCKED` \| `NEEDS_REVIEW`), `checks_json JSONB NOT NULL` *(результаты всех **15** проверок `Pre-Fiscal Validation Gate`)*, `blocking_codes TEXT[] NOT NULL DEFAULT '{}'`, `resolved_snapshot_json JSONB NULL`, `actor_user_id UUID NULL FK -> users(id)`, `overridden_by_user_id UUID NULL` *(разрешено **только** для `NEEDS_REVIEW`, для `BLOCKED` всегда `NULL`)*, `override_reason TEXT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` | **Append-only (UPDATE/DELETE запрещены)**. `INDEX (document_type, document_id, created_at DESC)`; `CHECK (decision <> 'BLOCKED' OR overridden_by_user_id IS NULL)` — кассир/менеджер не может обойти `BLOCKED` (`BR-109`) |

### Н.2. Налоговый учёт, регистры, сверки и отдельный маршрут НПД (`Stage 4D` — `7` сущностей)

| № | Сущность (таблица) | Ключевые поля, FK и ограничения | Индексы и инварианты неизменяемости |
|---|---|---|---|
| 11 | **`tax_periods`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `period_type TEXT NOT NULL` (`month`, `quarter`, `half_year`, `nine_months`, `year`), `period_code TEXT NOT NULL`, `date_from DATE NOT NULL`, `date_to DATE NOT NULL`, `status TEXT NOT NULL` (`open`, `closed`, `locked`), `locked_by_user_id UUID NULL FK -> users(id)`, `locked_at TIMESTAMPTZ NULL`, `reopen_reason TEXT NULL`, `UNIQUE (taxpayer_profile_id, period_type, period_code)` | `locked` запрещает прямую перезапись регистров; разблокировка возможна только правом `tax.period.lock` с обязательным `reopen_reason` и `writeAuditLogStrict` (`BR-103`) |
| 12 | **`tax_events`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `event_type TEXT NOT NULL` (`income`, `income_reversal`, `prepayment_income`, `expense_goods_resale`, `expense_other`, `expense_acquiring_fee`, `expense_reversal`, `non_deductible_writeoff`, `patent_event`), `operation_date TIMESTAMPTZ NOT NULL`, `payment_date TIMESTAMPTZ NULL`, `recognition_date DATE NULL` *(3 раздельные даты, `BR-105`)*, `amount NUMERIC(14, 2) NOT NULL`, `vat_amount NUMERIC(14, 2) NULL`, `tax_regime_id UUID NOT NULL FK -> tax_regimes(id)`, `tax_regime_version_id UUID NOT NULL FK -> tax_regime_versions(id)`, `tax_vat_profile_id UUID NULL FK -> tax_vat_profiles(id)`, `patent_id UUID NULL FK -> tax_patents(id)`, `activity_type_id UUID NULL FK -> tax_activity_types(id)`, `source_document_type TEXT NOT NULL`, `source_document_id UUID NOT NULL`, `source_line_id UUID NULL`, `fiscal_receipt_id UUID NULL`, `npd_income_receipt_id UUID NULL` *(для операций НПД без ККТ)*, `rule_resolution_snapshot JSONB NOT NULL`, `is_reversal BOOLEAN NOT NULL DEFAULT FALSE`, `reversal_of_event_id UUID NULL FK -> tax_events(id)`, `idempotency_key TEXT NOT NULL UNIQUE`, `source_origin TEXT NOT NULL` (`erp` \| `manual_adjustment`), `created_at TIMESTAMPTZ` | **Append-only (UPDATE/DELETE запрещены)**. `INDEX (taxpayer_profile_id, recognition_date, tax_regime_id)`; `INDEX (source_document_type, source_document_id)`. Исторические операции `source = 'cloudshop'` автоматически в `tax_events` **не загружаются** |
| 13 | **`tax_calculation_runs`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `tax_period_id UUID NOT NULL FK -> tax_periods(id)`, `run_kind TEXT NOT NULL` (`regular`, `recalculation`, `correction`, `patent_loss_recalc`), `status TEXT NOT NULL` (`queued`, `running`, `completed`, `failed`), `is_current BOOLEAN NOT NULL DEFAULT FALSE`, `supersedes_run_id UUID NULL FK -> tax_calculation_runs(id)`, `input_watermark_at TIMESTAMPTZ NOT NULL`, `summary_json JSONB NULL` *(база, налог, миним. налог, авансы, лимиты, доли раздельного учёта)*, `reason TEXT NULL`, `triggered_by_user_id UUID NULL FK -> users(id)`, `started_at TIMESTAMPTZ`, `finished_at TIMESTAMPTZ NULL`, `error_message TEXT NULL` | Частичный `UNIQUE (tax_period_id) WHERE is_current = TRUE`; старые запуски не удаляются, формируется полная версионированная цепочка расчётов |
| 14 | **`tax_registers`** | `id UUID PK`, `tax_period_id UUID NOT NULL FK -> tax_periods(id)`, `calculation_run_id UUID NOT NULL FK -> tax_calculation_runs(id)`, `register_type TEXT NOT NULL` (`kudir_usn`, `kud_psn`, `separate_accounting`, `resale_pending_expenses`, `kudir_osno_v2`, `kudir_eshn_v2`, `vat_sales_book_v2`, `vat_purchases_book_v2`), `tax_regime_id UUID NULL FK -> tax_regimes(id)`, `totals_json JSONB NOT NULL`, `format_version TEXT NOT NULL` *(напр. `ea-7-3-816-2024`)*, `generated_at TIMESTAMPTZ NOT NULL` | `INDEX (tax_period_id, register_type, calculation_run_id)` — неизменяемый снимок заголовка регистра на конкретный расчётный запуск |
| 15 | **`tax_register_entries`** | `id UUID PK`, `tax_register_id UUID NOT NULL FK -> tax_registers(id) ON DELETE RESTRICT`, `tax_event_id UUID NULL FK -> tax_events(id)`, `entry_seq INTEGER NOT NULL`, `entry_date DATE NOT NULL`, `doc_basis_text TEXT NOT NULL`, `description TEXT NOT NULL`, `income_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `expense_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `pending_expense_amount NUMERIC(14, 2) NOT NULL DEFAULT 0`, `allocation_share_pct NUMERIC(7, 4) NULL` *(для раздельного учёта `п. 8 ст. 346.18`)*, `deductibility_status TEXT NOT NULL` (`deductible`, `non_deductible`, `pending`, `allocated`), `meta_json JSONB NULL`, `UNIQUE (tax_register_id, entry_seq)` | `INDEX (tax_register_id, entry_date)`; полная построчная трассируемость от строки КУДиР/КУД до исходного документа `source_document_type/id` |
| 16 | **`tax_reconciliations`** | `id UUID PK`, `tax_period_id UUID NOT NULL FK -> tax_periods(id)`, `reconciliation_type TEXT NOT NULL` (`erp_vs_kkt_ofd`, `erp_vs_bank`, `income_limits`, `patent_threshold`, `separate_accounting_shares`, `unknown_fiscal_outcomes`), `status TEXT NOT NULL` (`matched`, `warning`, `discrepancy`, `resolved`), `expected_amount NUMERIC(14, 2) NULL`, `actual_amount NUMERIC(14, 2) NULL`, `diff_amount NUMERIC(14, 2) NULL`, `details_json JSONB NULL`, `resolved_by_user_id UUID NULL FK -> users(id)`, `resolved_at TIMESTAMPTZ NULL`, `resolution_note TEXT NULL`, `created_at TIMESTAMPTZ` | `INDEX (tax_period_id, status, reconciliation_type)`; фиксирует расхождения без молчаливой перезаписи первичных данных |
| 17 | **`npd_income_receipts`** | `id UUID PK`, `taxpayer_profile_id UUID NOT NULL FK -> taxpayer_profiles(id)`, `source_document_type TEXT NOT NULL` (`sale` \| `return`), `source_document_id UUID NOT NULL`, `counterparty_type TEXT NOT NULL` (`individual` \| `legal_entity` \| `ip`), `operation_amount NUMERIC(14, 2) NOT NULL CHECK (operation_amount > 0)`, `payment_date DATE NOT NULL`, `applied_rate_pct NUMERIC(5, 2) NOT NULL` (`4.00` \| `6.00`), `status TEXT NOT NULL` (`pending_manual_registration` \| `registered_externally` \| `cancelled_externally` \| `blocked_resale`), `external_receipt_uuid TEXT NULL`, `registered_at TIMESTAMPTZ NULL`, `cancelled_reason TEXT NULL`, `note TEXT NULL`, `created_by_user_id UUID NULL FK -> users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` | **Отдельный не-ККТ маршрут НПД (`422-ФЗ`, `BR-110`).** Не создаёт записей в `fiscal_receipts`/`fiscal_attempts`, не вызывает `FiscalAdapter` и не утверждает наличие неподтверждённого официального API «Мой налог» |

---

# 5. Ключевые связи и кардинальности (проверка ацикличности)

| # | Связь | Кардинальность | Направление FK и правило |
|---|---|---|---|
| 1 | Онлайн-заказ → Позиции → Резерв → Оплата → Продажа | `online_orders` `1:N` `online_order_items` `1:1` `reservations`; `online_orders` `1:0..1` `sales`; `online_orders` `1:N` `financial_obligations` (`customer_prepayment`) `N:M` `payments` (через `payment_allocations`); `sales` `1:N` `reservations.fulfilled_sale_id` | `online_orders` не ссылается на `sales`/`reservations`. `sales.online_order_id -> online_orders.id`, `reservations.fulfilled_sale_id -> sales.id`. **Строгий DAG, циклов нет.** |
| 2 | Заказ поставщику → Поступление → Складское движение → Оплата поставщику | `purchase_orders` `1:N` `purchase_receipts` (опционально, частичные поставки); `purchase_receipts` `1:N` `stock_movements`; `purchase_receipts` `1:1` `financial_obligations` (`supplier_payable`) `N:M` `payments` | Факт прихода товара (`purchase_receipts` + `stock_movements`) и факт оплаты (`payments`) полностью развязаны по времени. |
| 3 | Продажа → Складское списание → Оплата → Финансовый результат | `sales` `1:N` `sale_items`; `sales` `1:N` `stock_movements` (`qty_delta < 0`); `sales` `1:1` `financial_obligations` `N:M` `payments`; `sales` `1:N` `financial_entries` (`revenue`, `cogs`, `acquiring_fee`) | Выручка и себестоимость фиксируются только на `sales` (`posted`), а не на `online_orders`. |
| 4 | Возврат → Исходная продажа / поступление → Обратное движение | `sales` `1:N` `returns` (`customer_return`); `purchase_receipts` `1:N` `returns` (`supplier_return`); `returns` `1:N` `stock_movements` (только для позиций с `restock_decision = 'restock'` или возврата поставщику) | Если товар вернулся бракованным (`damaged` + `write_off`), он не смешивается с годным остатком. |
| 5 | Товар → Внутренний каталог ↔ Витрина сайта | `products` `1:0..1` `product_storefront`; `products` `1:N` `product_images` `N:1` `media_files`; `products` `1:N` `product_external_links` | Воркер CloudShop обновляет только `products`/`product_images`, никогда не касаясь `product_storefront`. |
| 6 | Импортированные данные ↔ Сырой JSON CloudShop | `cloudshop_raw_records` `1:N` `cloudshop_import_results`; `products`/`sales`/`purchase_receipts`/`returns`/`stock_movements` `N:1` `cloudshop_raw_records` (через `raw_payload_id` / `last_raw_record_id`) | Хранит полную прослеживаемость до исходного ответа API без перезаписи прошлых снимков. |
| 7 | Остатки ↔ Начальный снимок ↔ Журнал движений | `warehouses × products` `1:1` `inventory_balances`; `sync_runs` `1:N` `stock_snapshots` `1:N` `stock_snapshot_warehouses` `1:N` `stock_snapshot_items`; `warehouses × products` `1:N` `stock_movements` | Вся БД имеет **не более одной** активной базовой точки (`stock_snapshots.is_active_baseline = TRUE`): в режиме `cloudshop_transition` это `initial_cloudshop`, в режиме `erp_master` — `transition_cutover`. `inventory_balances.ledger_qty` проверяется относительно этой единственной активной базы (`stock_snapshot_items`) `+ SUM(stock_movements.qty_delta)`; неполный снимок базой не становится; составной FK `(snapshot_id, warehouse_id)` гарантирует охват складов. |
| 8 | Документы ↔ Файлы ↔ Аудит | Любой документ `1:N` `document_attachments` `N:1` `media_files`; любой документ `1:N` `audit_logs` (через пару `(entity_type, entity_id)`) | Единая схема вложений и аудита без создания «супер-таблицы документов». |

---

# 6. Сценарии проведения основных операций

### 6.1. Импорт продажи и складских движений из CloudShop со сверкой (`worker.ts`, Этап 1)
1. Воркер забирает батч `GET /documents/sales?include_inventory_movements=1` (интервал ≤ 31 дня, `limit <= 100`; булевы параметры CloudShop API v4 передаются строго как `1`/`0`, значение `true` возвращает HTTP `422` — см. `08-cloudshop-api.md`).
2. Для каждого документа вычисляет `payload_hash` и делает `INSERT INTO cloudshop_raw_records ... ON CONFLICT DO NOTHING` (исходные сырые снимки не перезаписываются).
3. В **одной транзакции PostgreSQL** для каждого документа:
   - по `UNIQUE (source, external_id)` выполняет идемпотентный upsert в `sales` и `sale_items` (учитывая отрицательный знак `line_items[].quantity` в продажах CloudShop, маппинг системного `"Розничный покупатель"` в `sales.customer_id = NULL` и определение `payment_method_summary` из `orders[]`, с `unknown` + предупреждением при невозможности определить способ оплаты; `inventory_movements[]` присутствует лишь в части чеков и не содержит `product_id`, поэтому `unit_cost` и `cost_source = 'cloudshop_movement'` заполняются **только** при однозначном сопоставлении по `(qty, price)` и ненулевом `cost`, без назначения себестоимости наугад, с честным расчётом `cost_completeness`);
   - для каждой товарной позиции формирует детерминированный `external_id` с `external_key_kind = 'composite_fingerprint'` (`SHA-256("{doc_type}:{external_doc_id}:{line_index}:{external_product_id}:{qty_delta}")`, единый для всех 4 типов документов по `08-cloudshop-api.md` разд. 9.1) и выполняет `INSERT INTO stock_movements (...) ON CONFLICT (source, external_id) DO NOTHING RETURNING id, qty_delta`;
   - **строгое правило идемпотентности остатка:** обновление `inventory_balances.ledger_qty` выполняется **исключительно если `RETURNING` вернул новую вставленную строку**; если сработал `ON CONFLICT DO NOTHING`, движение уже было учтено ранее и повторное изменение `ledger_qty` запрещено;
   - **обработка движений, поступивших задним числом (`occurred_at` раньше последнего известного движения этого `(warehouse_id, product_id)`):** запись сохраняется с исходным `occurred_at` и текущим `received_at = now()`, уже сохранённые записи истории не изменяются; воркер пересчитывает контрольную хронологическую цепочку по `(product_id, warehouse_id)` в порядке `(occurred_at ASC, created_at ASC, id ASC)` и фиксирует выявленные разрывы в `inventory_discrepancies` (`stream = 'ledger_reconciliation'`, `probable_cause = 'late_backdated_movement'` или `'import_gap'`); если ранее открытое расхождение объяснилось пришедшим документом, оно помечается для разбора/закрытия без удаления истории;
   - **автосверка:** там, где `inventory_movements[]` однозначно сопоставлен и содержит `qty_before`/`qty_after`, сравнивает `external_qty_before` текущего движения с `external_qty_after` предыдущего хронологического движения этого товара; при расхождении регистрирует запись в `inventory_discrepancies` (`stream = 'ledger_reconciliation'`), **не изменяя историю**;
   - в той же транзакции записывает итог обработки в `cloudshop_import_results`.

### 6.2. Приём онлайн-заказа и атомарное резервирование (Этап 3)
1. Сайт отправляет `POST /api/v1/storefront/v1/orders` с `Idempotency-Key` и `external_order_id`.
2. **Предварительная агрегация повторяющихся товаров:** до блокировки и проверки доступности входящие строки заказа группируются по `product_id` с расчётом суммарного `total_requested_qty = SUM(item.qty)` для каждого уникального `product_id` (чтобы несколько строк одного и того же товара в одном заказе не проходили проверку остатка независимо).
3. В одной транзакции PostgreSQL (обёрнутой в retry до 3 раз при SQLSTATE `40P01` deadlock):
   - проверка идемпотентности по `online_orders(idempotency_key)` / `(source, external_order_id)` — при повторе возвращается ранее созданный заказ;
   - сортировка уникальных `product_id` по возрастанию (единый порядок блокировок);
   - `SELECT product_id, physical_qty, reserved_qty, pending_external_outflow_qty, external_synced_at, external_sync_status FROM inventory_balances WHERE warehouse_id = $1 AND product_id = ANY($2) ORDER BY product_id FOR UPDATE`;
   - **проверка отсутствующих строк:** если количество найденных строк меньше числа уникальных `product_id` в заказе → явный отказ (товар отсутствует на складе, частичный резерв запрещён);
   - **проверка валидности и свежести остатка** (в переходном режиме `cloudshop_transition`): если `external_sync_status <> 'ok'` или `now() - external_synced_at > stock_freshness_threshold_minutes` → применяется настроенное правило запрета/ограничения резервирования до получения подтверждённого остатка;
   - **проверка доступности по суммарному `total_requested_qty` каждого уникального `product_id`:**
     - в переходном режиме: `GREATEST(0, physical_qty - reserved_qty - pending_external_outflow_qty) >= total_requested_qty`;
     - в режиме `erp_master`: `GREATEST(0, physical_qty - reserved_qty) >= total_requested_qty`;
     - при нехватке хотя бы одной позиции — полный откат транзакции (без частичного резерва);
   - вставка `online_orders`, `online_order_items`, `online_order_status_history`;
   - вставка `reservations` для каждой строки заказа (`status = 'active'`, `expires_at = now() + reservation_ttl_minutes`), `reservation_status_history`;
   - инкремент `inventory_balances.reserved_qty = reserved_qty + total_requested_qty` (одно обновление на уникальный `product_id`);
   - постановка задачи уведомления сотрудника в `background_jobs`.

### 6.3. Обновление остатков CloudShop и выявление конфликтов резервов (Этап 1 / 3)
1. При обработке ответа `GET /product` по каждому `(warehouse_id, product_id)` воркер строго различает **4 случая**:
   - **Склад явно присутствует, остаток > 0:** обновляет `physical_qty`, `external_synced_at = now()`, `external_sync_status = 'ok'`.
   - **Склад явно присутствует, остаток = 0:** обновляет `physical_qty = 0`, `external_synced_at = now()`, `external_sync_status = 'ok'`.
   - **Склад отсутствует в объекте `stock` ответа:** отсутствие ключа **не обнуляет автоматически** ранее известный `physical_qty` (подтверждено в `08-cloudshop-api.md` и решении Б-1: при `"stock": []` выполняется точечный `GET /product/{id}`, а при отсутствии остатка и в нём фиксируется `stock_unknown` без подмены на `0`). Предыдущее значение `physical_qty` сохраняется, выставляется `external_sync_status = 'missing_in_payload'` (или `'unknown'` для подтверждённого `stock_unknown`), фиксируется предупреждение в `cloudshop_import_results` / `inventory_discrepancies`, и создание новых онлайн-резервов по этой позиции блокируется до подтверждения/синхронизации.
   - **Ответ неполный, повреждённый или с ошибкой схемы/HTTP:** `physical_qty` и `external_synced_at` не изменяются, выставляется `external_sync_status = 'invalid_payload'`, ошибка фиксируется в `sync_runs` и `cloudshop_import_results`, позиция исключается из резервирования.
2. После валидного обновления `physical_qty` воркер проверяет строки, где `(reserved_qty + pending_external_outflow_qty) > physical_qty`:
   - для затронутых активных/подтверждённых записей в `reservations` выставляет `has_conflict = TRUE` и `conflict_deficit_qty`, **не меняя `status` и не отменяя резерв молча**;
   - выставляет `online_orders.has_stock_conflict = TRUE`;
   - создаёт запись в `inventory_discrepancies` (`stream = 'reservation_conflict'`, `severity = 'critical'`) и ставит уведомление сотрудникам.

### 6.4. Реализация (отгрузка/выдача) онлайн-заказа и защита от повторной доступности / двойного вычитания (Этап 3 / 4)
1. В одной транзакции (`tx` передаётся между `OnlineStore`, `Sales`, `Inventory`, `Finance`):
   - блокировка `online_orders` и строк `inventory_balances` в отсортированном порядке уникальных `product_id`;
   - создание `sales` (`channel = 'online_store'`, `source = 'erp'`, `online_order_id`, `status = 'posted'`) и `sale_items`;
   - создание складских движений `stock_movements` (`movement_type = 'sale'`, `qty_delta < 0`) и уменьшение `inventory_balances.ledger_qty`;
   - перевод связанных `reservations` в `status = 'fulfilled'` (`fulfilled_sale_id = sale.id`) и уменьшение `inventory_balances.reserved_qty`;
   - **обработка доступности в зависимости от режима учёта (`system_settings.erp_accounting_mode`):**
     - **В переходном режиме (`cloudshop_transition`):** `physical_qty` управляется CloudShop и на момент отгрузки в ERP ещё может содержать старое значение (до пробития чека в CloudShop и обновления кэша `GET /product`). Поэтому в этой же транзакции `sales.external_reflection_status = 'pending_cloudshop'`, а `inventory_balances.pending_external_outflow_qty` увеличивается на реализованное количество. Суммарное вычитание `(reserved_qty + pending_external_outflow_qty)` остаётся неизменным — **отгруженный товар не возвращается ошибочно в доступность на сайте**.
     - **Подтверждение отражения в CloudShop (исключение двойного вычитания):** как только продажа отражена в CloudShop (сопоставление по импортированному чеку CloudShop или контролируемое подтверждение сотрудником) **и** получен свежий валидный `external_synced_at` остатка после момента отражения, в одной транзакции `sales.external_reflection_status` переводится в `'confirmed_in_cloudshop'`, проставляется `external_reflected_at = now()`, а `inventory_balances.pending_external_outflow_qty` уменьшается на то же количество (при условии строгого перехода `pending_cloudshop -> confirmed_in_cloudshop`, исключающего повторное списание). Одновременно сопоставленный чек CloudShop связывается с этой продажей без повторного списания в `ledger_qty`.
     - **После контролируемого cutover (`erp_master`):** `sales.external_reflection_status = 'not_applicable'`, `pending_external_outflow_qty` не используется (`0`), а `inventory_balances.physical_qty` уменьшается непосредственно в транзакции реализации вместе с `ledger_qty`.
   - зачёт ранее внесённой предоплаты (`financial_obligations` типа `customer_prepayment`) и создание управленческих записей `financial_entries` (`revenue`, `cogs`);
   - перевод `online_orders.order_status = 'completed'` + запись в `audit_logs`.

### 6.5. Проведение поступления товара (Этап 4)
1. В одной транзакции: проверка `purchase_receipts.status IN ('draft', 'pending_review')` → создание `stock_movements` (`purchase_receipt`, `qty_delta > 0`) → обновление `inventory_balances` → запись в `product_price_history` (`price_type = 'purchase'`) → обновление `purchase_order_items.qty_received` (если связан с заказом) → создание `financial_obligations` (`supplier_payable`) → перевод статуса в `posted` + `audit_logs`. Оплата поставщику оформляется отдельным документом `payments` + `payment_allocations`.

### 6.6. Оформление возврата покупателя (Этап 4)
1. В одной транзакции: создание/проведение `returns` (`customer_return`) → для строк с `restock_decision = 'restock'` создание `stock_movements` (`customer_return`, `qty_delta > 0`) → создание обратного финансового обязательства и (при выдаче денег) `payments` (`outflow`) → корректирующая запись в `financial_entries` (`refund_adjustment`) + `audit_logs`.

### 6.7. Формирование, выбор базовой точки и атомарный cutover снимков остатков (Этап 1 / Cutover)
1. **Начальный снимок CloudShop (`initial_cloudshop`, Этап 1):**
   - Перед запуском проверяется, существует ли уже завершённый полный снимок `snapshot_type = 'initial_cloudshop'` (`status = 'completed'`, `is_complete = TRUE`). Если такой снимок уже зафиксирован (в том числе после cutover, когда его `is_active_baseline = FALSE`), повторный запуск импорта **не создаёт дублей и не модифицирует его** (защищено также частичным `UNIQUE` и триггерами неизменяемости).
   - В начале первичной выгрузки в одной транзакции создаётся заголовок `stock_snapshots` (`status = 'in_progress'`, `sync_run_id`, `started_at = now()`, `expected_items_count = NULL`, так как `company/statistic.catalog` не равен числу активных товаров) и заполняется охват активных физических складов (по утверждённому allowlist) в `stock_snapshot_warehouses` (включая склады с нулевым числом товаров).
   - По каждой полученной позиции каталога в `stock_snapshot_items` записывается строка с `ON CONFLICT (snapshot_id, warehouse_id, product_id) DO NOTHING`:
     - при явном числовом значении остатка в `stock` CloudShop (включая `0` и фактические отрицательные значения с предупреждением) — `capture_status = 'ok'` и `qty = <значение>`;
     - если в массовом ответе `GET /product` пришло `"stock": []` или отсутствует ключ физического склада — воркер выполняет точечный `GET /product/{id}`; если в подробном ответе ключ физического склада есть — `capture_status = 'ok'` и `qty = <значение>`; если остаток отсутствует и в подробном ответе — фиксируется **`capture_status = 'stock_unknown'`** и **`qty = NULL`** (неизвестный остаток не подменяется нулём; в `inventory_balances.external_sync_status` устанавливается `'unknown'`, прежний подтверждённый `physical_qty` не обнуляется, а товар не допускается к онлайн-резервированию до получения достоверного остатка);
     - если товар или склад отсутствует в снимке — `capture_status = 'missing_product_in_payload'` / `'missing_warehouse_in_payload'` и `qty = NULL` (попадает в `missing_items_count`);
     - при ошибке схемы/парсинга — `capture_status = 'invalid_payload'` и `qty = NULL` (попадает в `error_items_count`).
     Составной FK `(snapshot_id, warehouse_id)` гарантирует, что позиция может относиться только к складу из `stock_snapshot_warehouses`.
   - По завершении (или остановке) обхода страниц каталога воркер агрегирует фактические счётчики из `stock_snapshot_items` (`processed_items_count`, `valid_items_count`, `unknown_stock_items_count`, `missing_items_count`, `error_items_count`) и передаёт их в том же `UPDATE`, которым закрывает заголовок:
     - если воркер подтверждает полное прохождение всех страниц/запросов без обрывов (`source_pagination_completed = TRUE`), `missing_items_count = 0`, `error_items_count = 0` и (при заданном `expected_items_count`) `processed_items_count = expected_items_count`, то в одной транзакции заголовок переводится в `status = 'completed'`, `is_complete = TRUE`, `is_active_baseline = TRUE`, `completed_at = now()` (триггер БД сверяет все 5 счётчиков со строками `stock_snapshot_items` и непустой охват в `stock_snapshot_warehouses`). Наличие `unknown_stock_items_count > 0` само по себе не блокирует завершение и активацию `initial_cloudshop`, при этом `is_complete = TRUE` означает завершённость процедуры формирования снимка без пропусков и ошибок обработки, а не известность физического остатка каждой позиции;
     - при любом обрыве пагинации (`source_pagination_completed = FALSE`), ошибке API, несовпадении с `expected_items_count` или наличии `missing_items_count > 0` либо `error_items_count > 0` снимок закрывается со статусом `completed_with_errors` (или `cancelled`), `is_complete = FALSE`, `is_active_baseline = FALSE`, `completed_at = now()` с обязательной фиксацией достоверных счётчиков фактически записанных строк (допустимы `0/0/0/0/0`, если снимок отменён до записи строк; триггер БД сверяет все 5 счётчиков с `stock_snapshot_items` и при любом закрытии). Такой снимок **не признаётся** базовой точкой учёта, остаётся неизменяемым в истории для диагностики, а после устранения проблемы выполняется новый чистый запуск с новым `snapshot_id`.
2. **Выбор действующей базовой точки в двух режимах учёта и связь со `stock_movements`:**
   - Глобальный частичный уникальный индекс `uq_stock_snapshots_single_active_baseline` гарантирует на уровне PostgreSQL, что в любой момент времени `is_active_baseline = TRUE` может стоять **строго у одной записи** `stock_snapshots` — одновременное использование двух базовых точек в расчёте `inventory_balances.ledger_qty` невозможно.
   - **Режим `erp_accounting_mode = 'cloudshop_transition'`:** единственной активной базовой точкой (`is_active_baseline = TRUE`) является завершённый полный снимок `snapshot_type = 'initial_cloudshop'`. Контрольный расчёт `ledger_qty` опирается на его строки с `capture_status = 'ok'` в `stock_snapshot_items` + `SUM(stock_movements.qty_delta)` после границы `completed_at` (для позиций со `stock_unknown` базовый физический остаток считается неподтверждённым до получения достоверного значения). Пока действующая базовая точка не зафиксирована, расхождения `physical_qty <> ledger_qty` помечаются как неподтверждённые базой.
   - **Режим `erp_accounting_mode = 'erp_master'` (после cutover):** единственной активной базовой точкой (`is_active_baseline = TRUE`) является завершённый полный снимок `snapshot_type = 'transition_cutover'` (с обязательным `unknown_stock_items_count = 0`); исходный `initial_cloudshop` при этом сохранён неизменяемым в истории с `is_active_baseline = FALSE`. Расчёт и сверка `ledger_qty` (и `physical_qty`) опираются исключительно на `transition_cutover` + `SUM(stock_movements.qty_delta)` после его `completed_at`.
   - Приложение при каждом расчёте/сверке дополнительно проверяет инвариант соответствия: активная базовая точка `is_active_baseline = TRUE` имеет `snapshot_type = 'initial_cloudshop'` при `cloudshop_transition` и `snapshot_type = 'transition_cutover'` при `erp_master`.
3. **Одноразовая процедура Дня X: пре-cutover очистка, инкрементальная догрузка и атомарное переключение (`transition_cutover`, `BR-018`/`BR-023`):**
   - **Шаг 0 (безопасная пре-cutover очистка тестовых ERP-данных):** если до Дня X в БД создавались тестовые ERP-документы/карточки, выполняется dry-run отбор строго по `source = 'erp'` + маркерам принадлежности (никогда только по дате), владелец проверяет список затронутых записей, затем в одной транзакции в порядке FK удаляются тестовые оплаты/FIFO-слои/движения/строки/документы/тестовые SKU (`source = 'erp'`). **Ни одна запись `source = 'cloudshop'` и `cloudshop_raw_records` не затрагивается; `audit_logs` не очищается и фиксирует факт очистки.**
   - **Шаг А (одноразовая строго `GET`-only инкрементальная догрузка `17.12.2026 → День X`):** догружаются обновления каталога/контрагентов по Матрице владения данными (без перезаписи `erp_managed_fields`, брендов, характеристик, вариантов, настроек и структуры БД) и недостающие документы за период `17.12.2026 → День X` с дедупликацией (`UNIQUE (source, external_id)` и `composite_fingerprint`).
   - **Шаг Б (фиксация снимка перехода `transition_cutover`):** формируется единый снимок `snapshot_type = 'transition_cutover'` по актуальным остаткам всех активных складов и товаров (`source_pagination_completed = TRUE`, **`unknown_stock_items_count = 0`**, `missing_items_count = 0`, `error_items_count = 0`), закрывается в `status = 'completed'`, `is_complete = TRUE`, `is_active_baseline = FALSE`.
   - **Шаг В (атомарная транзакция Дня X в PostgreSQL — ЗАПРЕТ ДВОЙНОГО УЧЁТА):**
     1. `BEGIN`; блокируется `system_settings` (`key = 'erp_accounting_mode'`) через `FOR UPDATE` (проверка `'cloudshop_transition'`), а также в порядке `ORDER BY id FOR UPDATE` строки активного `initial_cloudshop` и кандидата `transition_cutover`.
     2. Проверяются предусловия: `0` тестовых ERP-документов, `unknown_stock_items_count = 0`, `pending_external_outflow_qty = 0`, подтверждена полнота догрузки периода.
     3. Деактивируется прежняя база (`initial_cloudshop.is_active_baseline = FALSE`) и активируется новая (`transition_cutover.is_active_baseline = TRUE`) — разрешено триггером `trg_stock_snapshots_protect_finalized`.
     4. **Сброс стартовой точки без наката исторических движений (`BR-018`):** `inventory_balances.physical_qty` и `inventory_balances.ledger_qty` устанавливаются равными `transition_cutover.qty` (`pending_external_outflow_qty = 0`). Исторические `stock_movements` CloudShop (до `cutover_completed_at`) сохраняются для истории и аналитики, но **поверх снимка Дня X не применяются**.
     5. **Формирование стартовых слоёв FIFO (`inventory_cost_layers`, `layer_type = 'opening_cutover'`):** для каждой позиции с `qty > 0` создаётся стартовый слой с честным `cost_status` (`'actual'` / `'estimated_opening'` / `'unknown'` при `unit_base_cost = NULL`, без выдумывания цен).
     6. Обновляется `system_settings` (`erp_accounting_mode = 'erp_master'`, `cutover_completed_at`, `cutover_snapshot_id`, `cloudshop_sync_enabled = false`), сохраняется Отчёт о переходе Дня X и выполняется строгая запись в `audit_logs`.
     7. `COMMIT`. При любой ошибке — полный `ROLLBACK`.

---

# 7. Механизмы идемпотентности и транзакционной целостности

| Механизм | Реализация в PostgreSQL | Что защищает |
|---|---|---|
| Идемпотентность импорта CloudShop и движений | `UNIQUE (source, external_id)` на `categories`, `warehouses`, `suppliers`, `product_external_links`, `customer_external_links`, `purchase_receipts`, `sales`, `returns`, `stock_adjustments`, `stock_movements` (с поддержкой `native_movement_id` или `composite_fingerprint`); изменение `inventory_balances.ledger_qty` только при фактическом `RETURNING` новой строки `stock_movements` | Исключает дубли и повторное изменение остатка при повторных прогонах и перекрывающихся окнах синхронизации |
| Неизменяемость сырых снимков | `UNIQUE (source, entity_type, external_id, payload_hash)` на `cloudshop_raw_records` | Не перезаписывает историю JSON и не плодит копии неизменившихся объектов |
| Целостность и неизменяемость снимков остатков | `stock_snapshots` + `stock_snapshot_warehouses` + `stock_snapshot_items`: `CHECK` на неотрицательность и сумму пяти счётчиков (`processed = valid + unknown_stock + missing + error`), `CHECK` полноты (`is_complete` только при `completed`, `source_pagination_completed = TRUE`, `missing = 0`, `error = 0`, совпадении с `expected_items_count`, а для `transition_cutover` — также `unknown_stock = 0`), глобальный `UNIQUE ((1)) WHERE is_active_baseline = TRUE`, `UNIQUE` завершённого `initial_cloudshop`, составной `FK (snapshot_id, warehouse_id) -> stock_snapshot_warehouses`, `CHECK` на `qty IS NOT NULL` только при `capture_status = 'ok'` (`qty IS NULL` для `stock_unknown`/`missing_*`/`invalid_payload`), триггеры `trg_stock_snapshots_protect_finalized` / `trg_stock_snapshot_warehouses_protect_finalized` / `trg_stock_snapshot_items_protect_finalized` | На уровне PostgreSQL блокирует изменение/удаление зафиксированных снимков и их строк (разрешая лишь переключение `is_active_baseline` при cutover), гарантирует единственную базовую точку во всей БД, целостность охвата складов, разделение `stock_unknown` и `missing_*` и согласованность всех пяти счётчиков |
| Идемпотентность онлайн-заказов | `UNIQUE (source, external_order_id)` + `UNIQUE (idempotency_key)` на `online_orders`, `UNIQUE (online_order_item_id)` на `reservations` | Защищает от двойного создания заказа и двойного резерва при сетевых ретраях сайта |
| Защита от двойного проведения | `UNIQUE (document_type, document_id, document_item_id, movement_type)` на `stock_movements` + блокировка строки документа `FOR UPDATE` перед переводом в `posted` | Невозможно дважды списать или оприходовать один документ |
| Защита от гонок, дублей строк и deadlock в резервах | Предварительная агрегация позиций заказа по `product_id` + `SELECT ... FROM inventory_balances WHERE warehouse_id = $1 AND product_id = ANY($2) ORDER BY product_id FOR UPDATE` + учёт `pending_external_outflow_qty` и `external_sync_status = 'ok'` + ретрай (до 3 попыток) при `40P01` | Исключает оверселл, обход лимита повторяющимися строками, возврат отгруженного товара в продажу и deadlock |
| Очередь задач и защита воркера | `SELECT ... FROM background_jobs WHERE status = 'pending' AND run_after <= now() ORDER BY priority, run_after LIMIT 1 FOR UPDATE SKIP LOCKED` + частичный `UNIQUE (dedup_key)` + `pg_try_advisory_lock` для расписания синка | Безопасная работа при одновременном запуске нескольких копий воркера при редеплое |

---

# 8. История данных и правила удаления

| Категория данных | Политика удаления | Хранение истории |
|---|---|---|
| Проведённые документы (`sales`, `purchase_receipts`, `returns`, `stock_adjustments`, `inventory_counts`, `stock_transfers`, `payments`), `stock_movements`, `inventory_cost_layers`, `financial_entries`, `audit_logs`, `cloudshop_raw_records`, `product_price_history`, `stock_snapshots`, `stock_snapshot_warehouses`, `stock_snapshot_items` | **В боевой эксплуатации физическое удаление ЗАПРЕЩЕНО** (бизнес-логика, `ON DELETE RESTRICT` и триггеры снимков) | Полная неизменяемая история; исправления только через сторно (`is_reversal`) или корректирующие документы |
| Пре-cutover тестовые ERP-записи (`source = 'erp'` / `is_pre_cutover_test = TRUE`), созданные в dev/test до Дня X | **Одноразовая регламентная пре-cutover очистка** строго до `erp_master` (owner + dry-run preview + атомарное удаление в порядке FK) | **Никогда** не трогает `source = 'cloudshop'`, `cloudshop_raw_records` и `audit_logs`; сам факт очистки и список ID фиксируются в `audit_logs` |
| Черновики документов (`status = 'draft'`) без связанных движений | Допустимо физическое удаление по отдельному праву `documents.delete_draft` | Факт удаления фиксируется в `audit_logs` |
| Справочники (`products`, `brands`, `categories`, `suppliers`, `customers`, `warehouses`, `users`, `financial_accounts`) | **Только архивация** (`is_active = FALSE`, `archived_at`), при удалении товара в CloudShop — `is_deleted_externally = TRUE` | История продаж, закупок и цен ссылается на запись без нарушения ссылочной целостности |
| Витринные данные и связи (`product_tag_links`, `product_attribute_values`) | Допустимо обновление/удаление связей | Критические изменения логируются в `audit_logs` |
| Технические временные записи (`user_sessions` истёкшие, завершённые `background_jobs` старше N дней) | Допустима регламентная очистка воркером | Журналы `sync_runs` и `cloudshop_import_results` хранятся по политике ретеншна |

---

# 9. Разделение таблиц: ФАКТИЧЕСКИ РАЗВЁРНУТО В NEON (`0001`–`0017`) vs ПЛАН (`0018+`, синхронизировано с `00_MASTER_PLAN.md v2.16` и `Stage 4C.1`)

### А. Фактически развёрнуто в живой Neon PostgreSQL (`neondb`, `0001`–`0017` — `94` доменных/аналитических таблицы + `schema_migrations` = `95` базовых таблиц, `1` `VIEW`, `13` пользовательских триггеров, `42` права RBAC)
- **Этап 1 (`0001`–`0002`, 45 таблиц + `v_documents_registry` + 3 триггера):**
  - Доступ и настройки (8): `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions`, `audit_logs`, `system_settings`.
  - Каталог и файлы (10): `categories`, `product_tags`, `product_tag_links`, `products`, `product_barcodes`, `product_external_links`, `product_price_history`, `media_files`, `product_images`, `document_attachments`.
  - Склад и импортированные операции (18): `warehouses`, `inventory_balances`, `stock_snapshots`, `stock_snapshot_warehouses`, `stock_snapshot_items`, `stock_movements`, `stock_adjustments`, `stock_adjustment_items`, `inventory_discrepancies`, `suppliers`, `purchase_receipts`, `purchase_receipt_items`, `customers`, `customer_external_links`, `sales`, `sale_items`, `returns`, `return_items`.
  - Импорт CloudShop, воркер и базовая аналитика (9): `sync_runs`, `sync_cursors`, `cloudshop_raw_records`, `cloudshop_import_results`, `background_jobs`, `worker_heartbeats`, `analytics_calc_runs`, `analytics_daily_product_metrics`, `internal_notes` + `v_documents_registry` (`purchase_receipts`, `sales`, `returns`, `stock_adjustments`).
- **Stage 2B.4 (`0003`–`0008`, +10 аналитических таблиц + колонка `products.strategic_role`):**
  - `analytics_daily_sales_metrics`, `analytics_excluded_documents` (`0003`); `product_strategic_role_history`, `analytics_assortment_snapshots`, `analytics_basket_pairs` (`0004`, расширена в `0005`/`0006`); `customer_metrics` (`0006`); `analytics_demand_forecasts`, `analytics_forecast_model_overrides`, `analytics_recommendation_feedback` (`0007`); `unmet_demand_entries` (`0008`).
- **Stage 3A (`0009`–`0010`, +4 таблицы + 1 триггер `trg_stock_movements_protect_immutable`):**
  - `document_sequences`, `inventory_cost_layers`, `inventory_cost_allocations`, `inventory_negative_stock_queue`; расширение `stock_movements` (`is_reversal`, `reversal_of_movement_id`, обновление `uq_stock_movements_erp_doc_item`), унификация служебных полей документов (`posted_by_user_id`, `cancelled_at`, `cancelled_by_user_id`, `cancel_reason`, `copied_from_id`, `idempotency_key`, `version`, `updated_at`, `is_pre_cutover_test`), сидирование `25` прав RBAC.
- **Stage 3B (`0011`, +3 таблицы):**
  - `brands`, `product_attributes`, `product_attribute_values` + расширение `products` (`brand_id`, `product_kind`, `parent_product_id`, `variant_attributes`, `erp_managed_fields`).
- **Stage 3C (`0012`, +4 таблицы + расширение `v_documents_registry`):**
  - `stock_transfers`, `stock_transfer_items`, `inventory_counts`, `inventory_count_items`; nullable `unit_cost` и перенос происхождения слоёв (`source_cost_layer_id`, `source_allocation_id`) в `inventory_cost_layers`, nullable `unit_cost`/`total_cost` в `inventory_cost_allocations`, поля разбора в `inventory_discrepancies`, `warehouses.is_pre_cutover_test`, пересоздание `v_documents_registry` с `stock_transfer` и `inventory_count`.
- **Stage 3D (`0013`, +4 таблицы + расширение `v_documents_registry`):**
  - `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses`; расширение `suppliers`, `purchase_receipts` (FK `purchase_order_id`, `invoice_number`, `invoice_date`, `extra_cost_allocation_method`, `supplier_payable_amount`, `third_party_expenses_amount`, `over_delivery_confirmed`), `purchase_receipt_items` (`purchase_order_item_id`, `ordered_qty`, `base_unit_cost`, `extra_unit_cost`, `extra_cost_allocated`, `effective_unit_cost`, `is_extra_product`), `inventory_cost_layers` (`base_unit_cost`, `extra_unit_cost`), `product_price_history` (`supplier_id`, `extra_cost_per_unit`, `landed_unit_cost`), пересоздание `v_documents_registry` с `purchase_order`.
- **Stage 4A (`0014`, без новых таблиц, `28` прав RBAC):**
  - Аддитивное расширение `sales`, `sale_items` (`chk_sale_items_unit_price_nonneg` `NOT VALID`), `returns`, `return_items` (`original_sale_item_id` `ON DELETE RESTRICT`), `customers` (`is_pre_cutover_test`, `version`, `created_by_user_id`, `erp_managed_fields`), `inventory_cost_allocations` (`settled_queue_id` FK `-> inventory_negative_stock_queue`) + права `customers.write`, `sales.price_override`, `sales.return_without_sale`. Операционные модули `4A.2`–`4A.4` работают поверх схемы `0014` (`PASS WITH LIMITATIONS`: ожидают прогон live-PG `stage4a2`–`4a4` на Neon).
- **Stage 4B.0 (`0015_stage4b0_tax_config_ffd_prefiscal.sql` + `backend/src/db/schema/taxes.ts`, +10 таблиц Контура Н.1, +4 триггера, `33` права RBAC — ПРИМЕНЕНА В NEON):**
  - **Таблицы (`10`):** `taxpayer_profiles`, `tax_regimes` (`ffd_sno_bit_index`, `ffd_sno_bitmask`, `ffd_sno_effective_from`, `uses_kkt`, `experiment_ends_at`), `tax_regime_versions`, `tax_vat_profiles`, `tax_activity_types`, `tax_patents`, `tax_regime_assignments`, `product_tax_attributes` (**без `DEFAULT 1` для `1212` и без колонки `1214`**), `ffd_reference_registry`, `pre_fiscal_validation_logs`.
  - **Триггеры PostgreSQL в `0015` (`4`):** неизменяемость исторических `tax_regime_versions`, защита непересечения периодов `tax_vat_profiles` (`ERRCODE '23P01'`), неизменяемость `ffd_reference_registry`, строгий append-only режим `pre_fiscal_validation_logs`.
  - **Подтверждённые сиды в Neon:** `8` режимов РФ, `9` версий `tax_regime_versions`, `41` запись `ffd_reference_registry`, `5` прав `tax.*`; фиктивный `taxpayer_profiles` намеренно **не создан**.
- **Stage 4B (`0016_stage4b_pos_kkt_fiscalization.sql` + `backend/src/db/schema/pos.ts`, +8 таблиц Контура М, +2 триггера, `4` частичных уникальных индекса, `38` прав RBAC — ПРИМЕНЕНА В NEON):**
  - **Таблицы (`8`):** `cash_registers`, `kkt_registrations` (`registered_sno_mask_1062`, `secret_env_var_name` без хранения секретов в БД), `cash_shifts` (24ч лимит, ERP/ККТ сверка), `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts` (16-элементный неизменяемый `tax_snapshot_json`, `applied_sno_tag_1055`, ФД/ФПД/ФН), `fiscal_attempts` (transactional outbox, `unknown_outcome`/`requires_reconciliation`, `BR-111`), `fiscal_jobs`.
  - **Инварианты в Neon:** `4` частичных уникальных индекса (`uq_cash_shifts_single_open_per_register`, `uq_kkt_registrations_single_active_per_register`, `uq_fiscal_receipts_single_fiscalized_per_doc`, `uq_fiscal_attempts_single_unresolved`), `2` триггера (`trg_fiscal_receipts_protect_immutable`, `trg_fiscal_attempts_no_delete`), аддитивные FK (`sales.cash_shift_id`, `returns.cash_shift_id`, `tax_regime_assignments.cash_register_id`), `3` системных флага и `5` прав `pos.*`; фиктивные кассы/ККТ/смены **не созданы**.
- **Stage 4C (`0017_stage4c_financial_management.sql` + `backend/src/db/schema/finance.ts`, +6 таблиц Контура Ж, +3 триггера, расширение `v_documents_registry` на `'payment'`, `42` права RBAC — ПРИМЕНЕНА В NEON):**
  - **Таблицы (`6`):** `financial_accounts`, `financial_categories` (`14` системных статей), `financial_obligations`, `payments`, `payment_allocations`, `financial_entries` (строгий `CHECK (accounting_scope = 'management')`).
  - **Инварианты в Neon:** `3` триггера неизменяемости (`trg_payments_protect_immutable`, `trg_payment_allocations_no_delete`, `trg_financial_entries_immutable`), аддитивные FK к `cash_registers`/`cash_shift_operations`, частичные уникальные индексы (`uq_payments_pos_tx_active`, `uq_payment_allocations_active_pair`, `uq_financial_obligations_source_doc_type_active`, `uq_financial_entries_source_doc_type_non_reversal`), последовательности `document_sequences` (`payment` = `PM`, `financial_obligation` = `OB`) и `+4` права `finance.*` (`owner = 42/42`); фиктивных счетов/остатков/платежей **нет**.
  - **Примечание сверки `Stage 4C.1`:** все `24` таблицы миграций `0015`–`0017` имеют 100% соответствие в Drizzle-схемах (`taxes.ts`, `pos.ts`, `finance.ts`); `8` более ранних таблиц `Stage 3C`/`3D` (`stock_transfers*`, `inventory_counts*`, `product_suppliers`, `purchase_orders*`, `purchase_receipt_expenses`) работают через параметризованный SQL без дублирования в Drizzle-таблицах (`86` Drizzle-таблиц против `94` SQL-таблиц). Live-PG тесты `4A`–`4C` ещё ожидают прогона в среде с доступом к `NEON_DATABASE_URL`.

### Б. Целевые миграции операционной ERP (`0018+`, НЕ реализованы и НЕ созданы в БД на `2026-12-23`)
- **Stage 4D (Независимый налоговый контур ИП РФ `/taxes` — регистры/сверки и отдельный маршрут НПД — спроектирован, НЕ начат):** **`7` сущностей Контура Н.2** (`tax_periods`, `tax_events`, `tax_calculation_runs`, `tax_registers`, `tax_register_entries`, `tax_reconciliations`, **`npd_income_receipts`**).
- **Pre-Production Gate (`4B.0`–`4D` → День X):** 7 обязательных проверочных ворот перед боевым запуском (`00_MASTER_PLAN.md v2.16`).
- **Stage 5 (Расширенная аналитика и действующий сайт):** `product_relations`, `product_storefront`, `storefront_api_keys`, `online_orders`, `online_order_items`, `online_order_status_history`, `reservations`, `reservation_status_history` + расширение `v_documents_registry`.

---

# 10. Открытые вопросы, допущения и проверка противоречий с Документами 01–04

### 10.1. Результаты проверки реального аккаунта CloudShop до написания миграций Этапа 1 *(проверено — см. `docs/08-cloudshop-api.md`)*
1. **Глубина истории документов CloudShop API — [проверено, `08-cloudshop-api.md` разд. 6]:** `/documents/sales` доступны с **2019-07-28**, `/documents/purchases` — с **2019-10-22**, `/documents/return` и `/documents/changes` — на глубину ≥ 4+ лет.
2. **Способы оплаты в `/documents/sales` — [проверено, `08-cloudshop-api.md` разд. 3.4]:** данные оплаты находятся в массиве `orders[]` (`cash: true/false/null`, `_store`), а не в `payment_terms`.
3. **Структура `source`/`destination` в `/documents/purchases` — [проверено, `08-cloudshop-api.md` разд. 3.5]:** отдельного `GET /suppliers` нет; таблица `suppliers` наполнена (`26` поставщиков) из `purchases[].source` и `return_purchases[].destination`.
4. **Полнота `inventory_movements[].cost`, ID движений и привязка к `line_items` — [проверено, `08-cloudshop-api.md` разд. 3.4, 3.5, 9.1]:** универсальным ключом идемпотентности принят `composite_fingerprint`; неизвестная себестоимость не назначается наугад (`NULL`/`unknown`).
5. **Поведение `/product/updated`, `/product/deleted`, объекта `stock` и rate limits — [проверено, `08-cloudshop-api.md` разд. 3.3, 4, 8, 9.2]:** `60 req/min` (бюджет `≤ 45 req/min`); булевы `1`/`0`; у `41` товара `"stock": []` → `stock_unknown` (`qty = NULL`, решение Б-1), `8` отрицательных остатков сохранены как факт.
6. **Фактический итог исторической миграции и сверки живой PostgreSQL (`2026-12-20`, `00_MASTER_PLAN.md` разд. 1, 4):** загружено `34 480` raw-документов, нормализовано `33 686` документов (`0` `source = 'erp'`) и `72 490` движений (`0` `source = 'erp'`); `6 574` товаров (`3 886` активных + `2 688` архивных, `0` `source = 'erp'`); активный baseline `initial_cloudshop` (`3 886` позиций, `41` `stock_unknown`, `8` отрицательных, `sum_physical_qty = 13 345.000`, `sum_ledger_qty = 13 342.000`); `1 161` открытая запись в `inventory_discrepancies` (`1 158` строк `movement_chain_gap` по `506` уникальным SKU = `401` активному + `105` архивным, плюс `3` `physical_vs_ledger_mismatch`); `cloudshop_sync_enabled = false`.

### 10.2. Зафиксированные решения (`2026-12-20`) и оставшиеся прикладные решения
1. **Метод оценки себестоимости (`BR-028`) — ЗАФИКСИРОВАНО (`2026-12-20`):** партионный **FIFO** (`inventory_cost_layers` + `inventory_cost_layer_allocations` + `inventory_negative_cost_queue` + `inventory_cost_settlements`), реализуется в `Stage 3C`.
2. **Отрицательные остатки (`BR-022`) — ЗАФИКСИРОВАНО (`2026-12-20`):** предупреждать без блокировки, сохранять минус, писать в аудит, показывать в аналитике, закрывать приходом с явным урегулированием провизорной себестоимости.
3. **Варианты товаров и бренды (`BR-009`) — ЗАФИКСИРОВАНО (`2026-12-20`):** `products.product_kind` / `parent_product_id` / `variant_attributes` + `brands` в `Stage 3B`.
4. **Оставшиеся прикладные параметры (`Stage 3A`–`3D` полностью закрыты, включая `BR-029`; архитектура налогового контура `4B.0`/`4D` зафиксирована `2026-12-22`):** заполнение настроек налогового профиля конкретного заказчика (режим/совмещение, регион, патенты, НДС, дата старта — без хардкода в коде), выбор конкретной ККТ/ОФД (`POS-1` к `4B`), политика оценки `unknown` стартовых остатков в День X (`BR-023`/`BR-028`), контракт и правила действующего сайта (`Stage 5`).

### 10.3. Синхронизация ключевых архитектурных решений (`01–06`)
1. **Упрощённые закупки (`purchase_orders` опционально):** поступления можно оформлять как по заказу, так и напрямую (`BR-024`, `BR-025`).
2. **Неуникальность артикулов и штрихкодов (`BR-008`):** глобальный `UNIQUE` на `sku` и `barcode` намеренно не ставится; ключ импорта CloudShop — `product_external_links(source, external_id)`.
3. **Полная независимость от CloudShop и одноразовый День X (`BR-001`, `BR-018`, `BR-023`):** постоянный polling CloudShop отменён; до Дня X БД служит рабочей dev/test средой с обязательной безопасной очисткой `source = 'erp'` тестов перед Днём X; в День X выполняется одноразовая инкрементальная догрузка после `17.12.2026` и атомарная активация `transition_cutover` (`unknown_stock_items_count = 0`) как стартового остатка ERP **без повторного наката исторических движений**; после Дня X ERP работает полностью автономно в `erp_master`.

---

# Приложение А. Изменения относительно версии 0.1

1. **Идемпотентность импорта движений (`6.1`, `7`):** зафиксировано, что `inventory_balances.ledger_qty` обновляется строго при фактической вставке новой строки `stock_movements` (`RETURNING`), в одной транзакции с записью результата в `cloudshop_import_results`.
2. **Устойчивые идентификаторы движений CloudShop (`stock_movements`, `6.1`, `10.1`):** добавлено `external_key_kind` (`native_movement_id` | `composite_fingerprint`), исключающее предположение о гарантированном нативном ID во всех типах документов, с обязательной проверкой на реальном аккаунте.
3. **Доступность после реализации онлайн-заказа (`inventory_balances`, `sales`, `6.2`, `6.4`):** без добавления новых таблиц введены `inventory_balances.pending_external_outflow_qty` и `sales.external_reflection_status` / `external_reflected_at`; уточнена формула доступности в переходный период (`GREATEST(0, physical_qty - reserved_qty - pending_external_outflow_qty)`) и механизм подтверждения отражения в CloudShop без двойного вычитания и с чистым переходом на `erp_master`.
4. **Обработка отсутствующего склада в ответе CloudShop (`inventory_balances`, `6.2`, `6.3`, `10.1`):** убрано автоматическое обнуление при отсутствии склада в `stock`; добавлены `external_sync_status` / `external_sync_note` и явная обработка 4 состояний ответа с сохранением прежнего остатка и блокировкой рискованных резервов при неполных данных.
5. **Агрегация повторяющихся товаров в онлайн-заказе (`6.2`, `7`):** перед блокировкой строк и проверкой остатков позиции заказа суммируются по `product_id`, блокировка выполняется по отсортированным уникальным `product_id`.
6. **Движения, поступившие задним числом (`stock_movements`, `6.1`):** добавлен порядок хронологического индекса `(product_id, warehouse_id, occurred_at ASC, created_at ASC, id ASC)` и регламент пересчёта контрольной цепочки и регистрации расхождений без изменения ранее сохранённой истории.
7. **Контролируемый cutover CloudShop → ERP (`10.3`):** отвязан от номера этапа разработки; переключение оформляется отдельной процедурой после сверки остатков, журнала и расхождений.
8. **Достоверность аналитических показателей (`analytics_calc_runs`, `analytics_assortment_snapshots`, `10.2`):** без создания новой подсистемы добавлены `history_days_available` и `reliability_status` (`reliable` | `partial_history` | `insufficient_data`) с запретом выдачи уверенных рекомендаций при недостатке истории.

## Изменения в версии 0.3

1. **Целостность единого снимка остатков (`stock_snapshots` + `stock_snapshot_items`, `2.2`, `2.4`, `3`, `4В`, `5`, `6.7`, `7`, `8`, `9`, `10.3`):** плоская таблица строк снимка разделена на заголовок единого снимка `stock_snapshots` и позиции `stock_snapshot_items`. Введены ограничения БД, запрещающие признание неполного/неуспешного снимка базовой точкой учёта и исключающие автоматическое приравнивание отсутствующего товара/склада CloudShop к нулевому остатку (всего 74 таблицы + `v_documents_registry`, Этап 1 — 44 таблицы).

## Изменения в версии 0.4

1. **Техническая неизменяемость завершённого снимка на уровне PostgreSQL (`4В`, `7`, `8`):** добавлены триггеры `trg_stock_snapshots_protect_finalized`, `trg_stock_snapshot_warehouses_protect_finalized` и `trg_stock_snapshot_items_protect_finalized`. Физический `DELETE` запрещён; после выхода снимка из `in_progress` заблокированы любые `INSERT`/`UPDATE`/`DELETE` дочерних строк и изменение зафиксированных полей заголовка; для завершённого полного базового снимка (`completed`, `is_complete = TRUE`) разрешено исключительно контролируемое переключение `is_active_baseline` (+ `updated_at`) без изменения данных снимка.
2. **Единственная активная базовая точка и атомарный cutover (`4В`, `5`, `6.7`, `7`, `10.3`):** индекс по `(snapshot_type)` заменён на глобальный частичный уникальный индекс `uq_stock_snapshots_single_active_baseline` (`UNIQUE ((1)) WHERE is_active_baseline = TRUE`), исключающий одновременное действие двух базовых снимков в расчёте `ledger_qty`, плюс частичный `UNIQUE` завершённого `initial_cloudshop`; формализован выбор базовой точки в режимах `cloudshop_transition` и `erp_master` и пошаговая атомарная транзакция cutover.
3. **Согласованность полноты и счётчиков, разделение гарантий БД и приложения (`4В`, `6.7`, `7`):** добавлено поле `source_pagination_completed`, `CHECK`-ограничения неотрицательности и суммы счётчиков (`processed = valid + missing + error`), строгий инвариант `is_complete = TRUE` (включая `expected_items_count` и `source_pagination_completed`), обязательная сверка всех четырёх счётчиков со строками `stock_snapshot_items` в триггере при любом закрытии снимка (`completed`, `completed_with_errors`, `cancelled`), а также явное разделение гарантий PostgreSQL и процесса импорта.
4. **Охват складов через связующую таблицу `stock_snapshot_warehouses` (`2.2`, `3`, `4В`, `5`, `6.7`, `7`, `8`, `9`, `10.3`):** поле `warehouse_ids JSONB` заменено на таблицу `stock_snapshot_warehouses` (`PK (snapshot_id, warehouse_id)`, `FK -> warehouses(id) ON DELETE RESTRICT`) и составной `FK (snapshot_id, warehouse_id)` из `stock_snapshot_items`, гарантирующий ссылочную целостность, отсутствие дублей, сохранение пустых складов и строгое соблюдение охвата снимка (всего 75 таблиц + `v_documents_registry`, Этап 1 — 45 таблиц).
