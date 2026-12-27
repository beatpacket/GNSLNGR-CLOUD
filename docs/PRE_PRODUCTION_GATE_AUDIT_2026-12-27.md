# GNSL CLOUD — PRE-PRODUCTION GATE AUDIT REPORT (`2026-12-27`)

**Дата аудита:** `2026-12-27`  
**Объект проверки:** GNSL CLOUD / GUNSLINGER ERP (`frontend/`, `backend/`, `shared/`, `tests/`, `docs/`, PostgreSQL)  
**Назначение документа:** Независимый технический предпусковой аудит фактического состояния ERP для внешней проверки (ChatGPT) и определения точной очереди работ до боевого запуска (`Pre-Production Gate` → `День X`).  
**Режим выполнения аудита:** Строго **READ-ONLY** по коду, миграциям, окружению и БД (программный код, миграции, данные PostgreSQL, `.env`/секреты и GitHub **не изменялись**; реальные продажи, возвраты, платежи, фискальные чеки и запросы в CloudShop **не выполнялись**).

**Шкала статусов (единая для всего отчёта):** `DONE` | `PARTIAL` | `BLOCKED` | `UNVERIFIED` | `NOT_STARTED`  
**Шкала приоритетов блокеров:** `P0` (блокирует запуск) | `P1` (критично до/сразу после запуска) | `P2` (важно, но не блокирует запуск)

---

## 1. Executive Summary

- **Общий вердикт готовности к боевому запуску:** **`BLOCKED` (система НЕ готова к промышленному запуску и переходу «День X»)**.
- **Степень готовности кода в AI Studio:** Кодовая база операционной ERP и базового налогового контура (`Stage 1`–`Stage 4D.1`) в основном реализована: `19` SQL-миграций (`0001`–`0019`, `104` доменных/аналитических таблицы + `schema_migrations` = `105` базовых таблиц, `15` триггеров, `1` VIEW `v_documents_registry`), `288` HTTP API маршрутов, `22` активных экранных маршрута UI, `42` права RBAC (`6` ролей). Статическая проверка TypeScript (`npx tsc --noEmit`) проходит с кодом `0` (`0` ошибок); все `9` изолированных pure-unit наборов тестов прошли (`59 pass / 0 fail / 0 skipped`).
- **Критические (`P0`) блокеры, запрещающие запуск в текущем состоянии:**
  1. **Разрыв контуров AI Studio / GitHub / Neon PostgreSQL (`P0`):** В песочнице AI Studio переменные `NEON_DATABASE_URL`, `NEON_MIGRATION_URL`, `DATABASE_URL` не заданы, каталог `.git` отсутствует. Состояние **GitHub** и **Neon PostgreSQL** из AI Studio — **`UNVERIFIED`**. Локальная подключённая БД AI Studio (Cloud SQL `cloud_sql_production_database`, PG 18.7) содержит только миграции **`0001`–`0008`** (`56` базовых таблиц, `25` прав RBAC) — миграции **`0009`–`0019` (`11` миграций) в ней НЕ применены**.
  2. **Отсутствие реального драйвера ККТ/ОФД (`P0` для фискального запуска 54-ФЗ):** `backend/src/modules/pos/fiscal-adapter.ts:199-269` маршрутизирует все `adapterType` на честный fail-closed `UnconfiguredVendorFiscalAdapter` (`KKT_ADAPTER_NOT_CONFIGURED`). Реальная ККТ не подключена, тестовые чеки на ФН/ОФД не пробивались.
  3. **Неполнота процедуры пре-cutover очистки Дня X (`P0` для Дня X):** `backend/src/services/pre-cutover-cleanup.service.ts:80-155, 244-372` очищает таблицы только до Stage 4A (`0009`–`0014`) и **полностью игнорирует таблицы миграций `0015`–`0019`** (POS-смены, оплаты, чеки, финансовые обязательства/платежи/записи, налоговые события/регистры/НПД), многие из которых защищены триггерами запрета `DELETE` и связаны FK с `sales`/`returns`.
  4. **Непроведённая живая верификация `0014`–`0019` на изолированной PostgreSQL (`P0`):** `33` интеграционных тест-набора (`tests/stage4a*`–`stage4c*` и др.) и сквозной E2E-прогон бизнес-цикла на реальной БД `0019` не выполнены.
  5. **Незаполненный и не подтверждённый специалистом профиль ИП, режимы и классификация `1212` (`P0` для фискализации):** Требуется ввод реальных данных ИП, СНО, патентов/НДС и подтверждение номенклатуры `product_tax_attributes` (`classification_status = 'confirmed'`).
- **Ключевые `P1` дефекты, выявленные в коде при аудите:**
  - В модуле `Stage 4C` (`finance/reports.service.ts`, `obligations-entries.service.ts`, `payments-allocations.service.ts`) отсутствует фильтр `is_pre_cutover_test = FALSE` — тестовые ERP-документы попадают в управленческий P&L и финансовую синхронизацию.
  - Синхронизация финансов (`Stage 4C`) и налоговых событий (`Stage 4D.1`) выполняется **явными ручными/API вызовами**, а не автоматически; при этом `ingestTaxEventsFromErpService` (`tax-registers.service.ts:467-490`) подтягивает только `fiscal_receipts WHERE status = 'fiscalized'` (нефискальные продажи и закупки/расходы автоматически в `tax_events` не попадают).
  - В POS UI существует дублирующий неиспользуемый компонент `frontend/src/pages/pos/PosCashierTab.tsx` (1178 строк), тогда как реальный маршрут `/pos` рендерит `frontend/src/pages/PosTerminalPage.tsx` (2436 строк), где экран кассира скрыт за стартовым экраном открытия смены при `!activeShift`, а ручных скидок / `sales.price_override` в POS UI нет.
  - Битая ссылка навигации `/pos/fiscal` в `frontend/src/components/home/ControlAnalyticsWidgets.tsx:296` (такого маршрута в `App.tsx` нет).
  - Расхождение `SQL vs Drizzle`: `8` таблиц миграций `0012`–`0013` отсутствуют в `backend/src/db/schema/*.ts` (`96` Drizzle-таблиц против `104` SQL-таблиц).

---

## 2. Инвентаризация 3 контуров (AI Studio / GitHub / Neon)

> **Ключевой принцип аудита:** три контура рассматриваются строго раздельно; отсутствие доступа из песочницы AI Studio фиксируется честно как `UNVERIFIED`, без допущений о синхронизации.

### 2.A. Контур 1 — Google AI Studio (рабочее пространство `/app/applet`) — `DONE` (проверено)

| Параметр | Фактически подтверждено в AI Studio (`2026-12-27`) | Доказательство |
|---|---|---|
| Корень проекта | Единый монолит: `backend/`, `frontend/`, `shared/`, `tests/`, `docs/`, `server.ts`, `package.json` + сопутствующие каталоги `NIR/` (учебные/аналитические отчёты) и `prices/` (`15` Excel-прайсов поставщиков, без программной интеграции) | `list_dir /` |
| SQL-миграции | **`19` файлов**: `0001_foundation.sql` … `0019_stage4d1_tax_registers_reconciliations.sql` | `backend/src/db/migrations/` |
| Таблицы в SQL-миграциях | **`104` доменных/аналитических таблицы** (+ служебная `schema_migrations` = `105`), **`1` VIEW** (`v_documents_registry`), **`15` пользовательских триггеров** | Статический разбор `0001`–`0019` |
| Drizzle ORM схема | **`16` файлов** (`15` модулей + `index.ts`), **`96` таблиц** (`8` таблиц из `0012`–`0013` отсутствуют в Drizzle и работают через параметризованный SQL) | `backend/src/db/schema/*.ts` |
| Backend маршруты | **`288` HTTP-эндпоинтов**: `274` в `19` файлах `backend/src/api/routes/` + `14` в `backend/src/modules/{dashboard,events,notifications}/` | Статический подсчёт роутеров |
| Backend сервисы | `33` файла в `backend/src/services/` + `6` доменных пакетов в `backend/src/modules/` (`dashboard`, `events`, `finance`, `notifications`, `pos`, `taxes`) | `list_dir` |
| Frontend страницы | `23` корневых страницы в `frontend/src/pages/` + `10` подпапок; **`22` активных маршрута** в `frontend/src/app/App.tsx` | `frontend/src/app/App.tsx` |
| RBAC права в коде | **`42` права** (`PERMISSION_CODES`), `6` системных ролей (`owner`, `admin`, `manager`, `seller`, `warehouse`, `finance`) | `shared/rbac.ts` |
| Тестовые файлы | **`42` файла** в `tests/`: `9` pure-unit (`59 pass / 0 fail`), `33` требуют PG/env (не запускались против живой БД) | `tests/*.test.ts` |
| Окружение AI Studio (только имена переменных, без значений) | `NEON_DATABASE_URL`: **UNSET**; `NEON_MIGRATION_URL`: **UNSET**; `DATABASE_URL`: **UNSET**; `SQL_HOST`: **SET (unix-socket)**; `SQL_DB_NAME`: **SET (`cloud_sql_development_database`, переопределяется в `env.ts:172-177` на `cloud_sql_production_database` из-за `datconnlimit = 0`)**; `SQL_USER`: **SET**; `CLOUDSHOP_API_TOKEN`: **UNSET**; `DEEPSEEK_API_KEY`: **UNSET**; `STORAGE_DRIVER`: **UNSET (`local`)**; `RUN_EMBEDDED_WORKER`: **UNSET (`false`)**; `NODE_ENV`: `development` | `backend/src/infrastructure/config/env.ts` + безопасная проверка `process.env` |
| Встроенные доп. эндпоинты в `system.routes.ts` | Помимо ERP-эндпоинтов, в `backend/src/api/routes/system.routes.ts` присутствуют `GET /analytics-summary-export` и `GET /reports/:reportId` (экспорт аналитики и отчётов НИР) | `backend/src/api/routes/system.routes.ts` |

### 2.B. Контур 2 — GitHub — `UNVERIFIED`

| Параметр | Статус | Фактическая причина |
|---|---|---|
| Текущая ветка, последний commit SHA, незакоммиченные изменения | **`UNVERIFIED`** | В рабочем каталоге `/app/applet` отсутствует каталог `.git` (`git status` / `git log` / `git remote -v` возвращают `fatal: not a git repository`). CLI `gh` не установлен. |
| Последние опубликованные миграции и документация в GitHub | **`UNVERIFIED`** | Из документации `docs/00_MASTER_PLAN.md` v2.16 известно только историческое состояние на `2026-12-23` (ветка `main`, SHA `2aaa64daa1fc0a69cc3751ce95c6060a8c7b8623`, миграции `0001`–`0017`). Попали ли в GitHub миграции `0018`–`0019` и последующие правки (`PosTerminalPage.tsx`, `Stage 4C.2`, `Stage 4D.1`, `NIR/`) — **из AI Studio не проверяется**. |
| Сравнение AI Studio vs GitHub | **`UNVERIFIED`** | Требует ручной проверки владельцем в GitHub UI / локальном `git clone` (пуш и синхронизация в рамках аудита запрещены). |

### 2.C. Контур 3 — PostgreSQL (Neon PostgreSQL vs подключённая Cloud SQL в AI Studio)

| Объект БД | **Neon PostgreSQL (целевая)** | **Cloud SQL в AI Studio (`cloud_sql_production_database`, PG 18.7) — READ-ONLY проверка `2026-12-27`** |
|---|---|---|
| Статус проверки | **`UNVERIFIED`** (`NEON_DATABASE_URL` и `NEON_MIGRATION_URL` не заданы в AI Studio; данные из `docs/STAGE_4C1_RECONCILIATION_REPORT.md` на `2026-12-23` не переподтверждены в этом прогоне) | **`DONE`** (проверено в `BEGIN TRANSACTION READ ONLY` + `ROLLBACK`) |
| Применённые миграции (`schema_migrations`) | `UNVERIFIED` (на `2026-12-23` по отчёту 4C.1 было `0001`–`0017`; статус `0018`–`0019` неизвестен) | **Только `8` миграций (`0001`–`0008`, применены `2026-12-18..19`)** — **`0009`–`0019` НЕ ПРИМЕНЕНЫ** |
| Базовые таблицы (`public`) | `UNVERIFIED` | **`56`** (`55` доменных/аналитических + `schema_migrations`) |
| Представления (`VIEW`) | `UNVERIFIED` | **`1`** (`v_documents_registry`, версия Stage 1 — без `stock_transfer`, `inventory_count`, `purchase_order`, `payment`) |
| Пользовательские триггеры | `UNVERIFIED` | **`3`** (только защита `stock_snapshots*`; триггеры `0009`, `0015`, `0016`, `0017`, `0019` отсутствуют) |
| Индексы | `UNVERIFIED` | **`210`** |
| Права RBAC (`permissions`) | `UNVERIFIED` | **`25`** (`roles: 6`, `users: 2`) — на `17` прав меньше, чем в `shared/rbac.ts` (`42`) |
| Исторические данные CloudShop | `UNVERIFIED` | Сохранны: `products: 6 574`, `categories: 182`, `warehouses: 1`, `inventory_balances: 3 886`, `stock_movements: 72 490`, `inventory_discrepancies: 1 161`, `suppliers: 26`, `purchase_receipts: 2 349`, `sales: 26 697`, `returns: 451`, `customers: 824`, `audit_logs: 28`, `system_settings: 30`, `background_jobs: 130`, `worker_heartbeats: 1` |
| Системные флаги (`system_settings`) | `UNVERIFIED` | `erp_accounting_mode = "cloudshop_transition"`, `cloudshop_sync_enabled = false`, `store_timezone = "Europe/Samara"` |
| Критический факт | Необходим прямой read-only аудит живой Neon БД владельцем (или в среде с `NEON_DATABASE_URL`) | В AI Studio локальная БД отстаёт от кода на **`11` миграций (`0009`–`0019`)** — любые обращения приложения к Stage `3A`–`4D.1` в этой БД без миграций приведут к ошибкам отсутствующих таблиц/колонок (например, колонка `is_pre_cutover_test` в `sales` отсутствует). |

---

## 3. Полная таблица миграций `0001`–`0019`

| Миграция | Этап | Строк | Новые таблицы (кол-во и состав) | VIEW / Триггеры | Drizzle `schema/*.ts` | Cloud SQL (AI Studio) | Neon PG | GitHub |
|---|---|---:|---|---|---|---|---|---|
| `0001_foundation.sql` | Stage 1.1 | 136 | **10:** `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions`, `audit_logs`, `system_settings`, `background_jobs`, `worker_heartbeats` | — | Полное (`auth`, `system`, `jobs`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0002_stage1_catalog_inventory_sync.sql` | Stage 1.1 | 1286 | **35:** `sync_runs`, `sync_cursors`, `cloudshop_raw_records`, `cloudshop_import_results`, `warehouses`, `categories`, `product_tags`, `products`, `product_tag_links`, `product_barcodes`, `product_external_links`, `product_price_history`, `customers`, `customer_external_links`, `suppliers`, `purchase_receipts`, `purchase_receipt_items`, `sales`, `sale_items`, `returns`, `return_items`, `inventory_balances`, `stock_snapshots`, `stock_snapshot_warehouses`, `stock_snapshot_items`, `stock_movements`, `stock_adjustments`, `stock_adjustment_items`, `inventory_discrepancies`, `media_files`, `product_images`, `document_attachments`, `analytics_calc_runs`, `analytics_daily_product_metrics`, `internal_notes` | VIEW `v_documents_registry`; **3** триггера (`stock_snapshots*`) | Полное | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0003_stage2b41_analytics_foundation.sql` | Stage 2B.4.1 | 221 | **2:** `analytics_daily_sales_metrics`, `analytics_excluded_documents` | — | Полное (`analytics.ts`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0004_stage2b42_sales_assortment_basket.sql` | Stage 2B.4.2 | 205 | **3:** `product_strategic_role_history`, `analytics_assortment_snapshots`, `analytics_basket_pairs` | — | Полное (`analytics.ts`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0005_stage2b43_stock_health_turnover.sql` | Stage 2B.4.3 | 87 | **0** (ALTER `analytics_assortment_snapshots`) | — | Полное | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0006_stage2b44_margin_rfm.sql` | Stage 2B.4.4 | 138 | **1:** `customer_metrics` | — | Полное (`customers.ts`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0007_stage2b45_forecasts_rop.sql` | Stage 2B.4.5 | 245 | **3:** `analytics_demand_forecasts`, `analytics_forecast_model_overrides`, `analytics_recommendation_feedback` | — | Полное (`analytics.ts`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0008_stage2b46_unmet_demand.sql` | Stage 2B.4.6 | 86 | **1:** `unmet_demand_entries` | — | Полное (`analytics.ts`) | **`DONE`** | `UNVERIFIED` | `UNVERIFIED` |
| `0009_stage3a1_operational_core.sql` | Stage 3A.1 | 216 | **1:** `document_sequences` (+ `is_pre_cutover_test`, сторно `stock_movements`, 25 RBAC) | **1** триггер `trg_stock_movements_protect_immutable` | Полное | **`NOT_STARTED`** *(не применена)* | `UNVERIFIED` | `UNVERIFIED` |
| `0010_stage3a2_fifo_negative_stock_and_cleanup.sql` | Stage 3A.2 | 155 | **3:** `inventory_cost_layers`, `inventory_cost_allocations`, `inventory_negative_stock_queue` | — | Полное (`inventory.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0011_stage3b1_catalog_brands_attributes_variants.sql` | Stage 3B.1 | 188 | **3:** `brands`, `product_attributes`, `product_attribute_values` (+ ALTER `products`) | — | Полное (`catalog.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0012_stage3c1_warehouse_operations.sql` | Stage 3C.1 | 450 | **4:** `stock_transfers`, `stock_transfer_items`, `inventory_counts`, `inventory_count_items` | Обновление `v_documents_registry` | **`PARTIAL`** *(4 таблицы отсутствуют в Drizzle — SQL-only)* | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0013_stage3d1_purchasing_contour.sql` | Stage 3D.1 | 430 | **4:** `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses` | Обновление `v_documents_registry` | **`PARTIAL`** *(4 таблицы отсутствуют в Drizzle — SQL-only)* | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0014_stage4a_sales_returns_customers.sql` | Stage 4A.1 | 194 | **0** (ALTER `sales`/`sale_items`/`returns`/`return_items`/`customers`/`inventory_cost_allocations`, 28 RBAC) | — | Полное | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0015_stage4b0_tax_config_ffd_prefiscal.sql` | Stage 4B.0 | 1025 | **10:** `taxpayer_profiles`, `tax_regimes`, `tax_regime_versions`, `tax_vat_profiles`, `tax_activity_types`, `tax_patents`, `tax_regime_assignments`, `product_tax_attributes`, `ffd_reference_registry`, `pre_fiscal_validation_logs` (+ 33 RBAC) | **4** триггера (immutable + no-overlap + append-only) | Полное (`taxes.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0016_stage4b_pos_kkt_fiscalization.sql` | Stage 4B | 562 | **8:** `cash_registers`, `kkt_registrations`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_attempts`, `fiscal_jobs` (+ 38 RBAC) | **2** триггера (`trg_fiscal_receipts_protect_immutable`, `trg_fiscal_attempts_protect_immutable`) | Полное (`pos.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0017_stage4c_financial_management.sql` | Stage 4C | 704 | **6:** `financial_accounts`, `financial_categories`, `financial_obligations`, `payments`, `payment_allocations`, `financial_entries` (`accounting_scope = 'management'`, 42 RBAC) | Обновление `v_documents_registry` (`'payment'`); **3** триггера неизменяемости | Полное (`finance.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0018_stage4c2_dashboard_events_notifications.sql` | Stage 4C.2 | 52 | **3:** `user_dashboard_settings`, `notification_states`, `dashboard_event_overrides` | — | Полное (`dashboard.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| `0019_stage4d1_tax_registers_reconciliations.sql` | Stage 4D.1 | 309 | **7:** `tax_periods`, `npd_income_receipts`, `tax_events`, `tax_calculation_runs`, `tax_registers`, `tax_register_entries`, `tax_reconciliations` | **2** триггера (`trg_tax_events_immutable`, `trg_tax_register_entries_immutable`) | Полное (`taxes-stage4d.ts`) | **`NOT_STARTED`** | `UNVERIFIED` | `UNVERIFIED` |
| **ИТОГО** | **Stage 1–4D.1** | **6 499** | **`104` доменных/аналитических таблицы** (+ `schema_migrations` = `105`) | **`1` VIEW, `15` триггеров** | **`96` таблиц** (`-8` из `0012`–`0013`) | **`8 / 19`** (`0001`–`0008`) | **`UNVERIFIED`** | **`UNVERIFIED`** |

> **Замечание по согласованности схемы:** Наличие `8` SQL-only таблиц (`stock_transfers`, `stock_transfer_items`, `inventory_counts`, `inventory_count_items`, `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses`) не ломает runtime (сервисы `Stage 3C`/`3D` используют параметризованный `tx.execute(sql...)`), но нарушает правило `docs/10_DEVELOPMENT_RULES.md §4.1` («Единственный источник структуры БД — `backend/src/db/schema/*.ts`»). Приоритет: `P2`.

---

## 4. Матрица готовности модулей ERP

| № | Модуль / этап | Код и схема (AI Studio) | Тесты (в этом прогоне) | Статус готовности к запуску | Ключевые факты и ограничения |
|---|---|---|---|---|---|
| 1 | **Auth, Sessions & RBAC** (`Stage 1`) | `DONE` (`42` права в `shared/rbac.ts`, `6` ролей, `httpOnly` cookie-сессии) | `DONE` (`auth-security.test.ts` PASS) | **`PARTIAL`** | В локальной Cloud SQL только `25` прав (нет `0009`/`0014`–`0017`); статус Neon `UNVERIFIED`. |
| 2 | **CloudShop Read-Only Adapter & Historical Layer** (`Stage 1`) | `DONE` (`client.ts:482-675` строгий GET-only allowlist 16 маршрутов) | `DONE` (`cloudshop-client`, `cloudshop-outbound-guard` PASS) | **`DONE`** | Постоянный запрет Outbound (`BR-084`) доказан; `cloudshop_sync_enabled = false`. |
| 3 | **Catalog, Brands, Attributes, Variants, Prices** (`Stage 2A.2`, `3B`) | `DONE` (`0011`, `products.routes.ts` 16 маршрутов, `catalog-dictionaries.routes.ts` 12 маршрутов) | `UNVERIFIED` (DB-тесты не запускались) | **`PARTIAL`** | В коде готов, но `0011` не применена в Cloud SQL; live-PG прогон на Neon не переподтверждён. |
| 4 | **Inventory, Warehouse Ops, FIFO, BR-022** (`Stage 2A.3`, `3A`, `3C`) | `DONE` (`0009`–`0010`, `0012`, `inventory.routes.ts` 5, `warehouse.routes.ts` 22) | `PARTIAL` (`inventory.test.ts` PASS; `stage3a`/`3c` DB — не запускались) | **`PARTIAL`** | Партионный FIFO + очередь минуса `BR-022` реализованы в BigInt; `4` таблицы `0012` SQL-only. |
| 5 | **Purchasing, Suppliers, BR-029** (`Stage 3D`) | `DONE` (`0013`, `purchasing.routes.ts` 25, `suppliers.routes.ts` 3) | `PARTIAL` (`counterparties-integrations.test.ts` PASS; `stage3d` DB — не запускался) | **`PARTIAL`** | Полный контур PO → Приёмка → `BR-029` реализован; прайс-листы поставщиков (`/prices/*.xlsx`) в ERP ещё не интегрированы (Post-Launch). |
| 6 | **Documents Registry** (`Stage 2A.4` + `3C`/`3D`/`4C`) | `DONE` (`documents.routes.ts` 3 GET-only, `v_documents_registry`) | `DONE` (`documents.test.ts` PASS) | **`PARTIAL`** | Требует применённой `0017` для включения `'payment'` в `v_documents_registry`. |
| 7 | **Customers, Operational Sales & Returns** (`Stage 4A.1`–`4A.4`) | `DONE` (`0014`, `customers` 10, `sales` 13, `returns` 13, без `DELETE`) | `UNVERIFIED` (`stage4a1`–`4a4` — DB-интеграционные, не запускались) | **`PARTIAL`** | Код реализует BigInt, `E.1`–`E.5`, оптимистичную блокировку; требуется live-PG прогон на изолированной ветке Neon. |
| 8 | **Analytics & Missed Demand** (`Stage 2B.4.1`–`2B.4.7`) | `DONE` (`0003`–`0008`, `analytics.routes.ts` 27, `missed-demand.routes.ts` 3, `docs/07_ANALYTICS.md` заморожен) | `UNVERIFIED` (DB-тесты не запускались) | **`DONE`** | Методология и 11-вкладочный `/analytics` стабильны; после Дня X потребуется переключение на боевые данные (`Stage 5`). |
| 9 | **Tax Config, FFD Registry, Pre-Fiscal Gate** (`Stage 4B.0`) | `DONE` (`0015`, `taxes.routes.ts` часть 4B.0, 15-пунктовый Gate, `TaxRuleResolver`) | `UNVERIFIED` (`stage4b0-tax-config.test.ts` — содержит DB-код, не запускался) | **`BLOCKED`** | Реальный профиль ИП, режимы и классификация `1212` не заполнены и не подтверждены бухгалтером РФ (`P0`). |
| 10 | **POS Terminal & KKT Fiscalization** (`Stage 4B`) | `PARTIAL` (`0016`, `pos.routes.ts` 26, `PosTerminalPage.tsx`, `PosPage.tsx`, но `UnconfiguredVendorFiscalAdapter` + мёртвый `PosCashierTab.tsx`) | `UNVERIFIED` (`stage4b-pos-kkt.test.ts` — содержит DB-код, не запускался) | **`BLOCKED`** | Блокируется отсутствием драйвера реальной ККТ (`P0`) + UX/функциональные пробелы POS UI (`P1`). |
| 11 | **Financial Management** (`Stage 4C`) | `PARTIAL` (`0017`, `finance.routes.ts` 30 без `DELETE`, `accounting_scope = 'management'`) | `UNVERIFIED` (`stage4c-finance.test.ts` — содержит DB-код, не запускался) | **`PARTIAL`** | Отсутствует фильтр `is_pre_cutover_test = FALSE` в 3 сервисах (`P1`); синхронизация с `3D`/`4A`/`4B` только явная (`P1`). |
| 12 | **Dashboard, Events & Notifications** (`Stage 4C.2`) | `PARTIAL` (`0018`, `14` маршрутов, `HomePage`, `EventsPage`, `NotificationsPage`) | `DONE` (`iteration1-events-tasks.test.ts` PASS) | **`PARTIAL`** | Миграция `0018` не отражена в старых доках и не применена в Cloud SQL; битая ссылка `/pos/fiscal` в `ControlAnalyticsWidgets.tsx:296`. |
| 13 | **Tax Registers, Reconciliations & NPD** (`Stage 4D.1`) | `DONE` в коде (`0019`, `7` таблиц, `taxes.routes.ts` всего 43 маршрута, `tax-registers-engine.ts`) | `DONE` (pure unit: `stage4d1-tax-registers.test.ts` PASS) | **`PARTIAL`** | `ingestTaxEventsFromErpService` подтягивает только `fiscal_receipts` (`status = 'fiscalized'`), нефискальные продажи и расходы автоматически не инжестятся; live-PG прогон `0019` не выполнен. |
| 14 | **Day X / Pre-Cutover Cleanup** | **`PARTIAL`** (`pre-cutover-cleanup.service.ts` устарел на уровне Stage 4A) | `UNVERIFIED` | **`BLOCKED`** | **`P0` блокер:** очистка не покрывает таблицы `0015`–`0019` и не имеет встроенного шага бэкапа. |
| 15 | **Stage 4D.2+ (ОСНО/ЕСХН/НДС книги/декларации) & Stage 5 (Сайт/S3)** | `NOT_STARTED` | `NOT_STARTED` | **`NOT_STARTED`** | Осознанно вынесено в Deferred / Post-Launch; запуск основной ERP не блокирует. |

---

## 5. Глубокий аудит POS и ККТ (`Stage 4B`)

### 5.1. Архитектура POS UI: фактическое состояние экранов (`P1`)

- **Критическое уточнение по маршрутизации (`frontend/src/app/App.tsx:118-120, 262-265`):**
  - Маршрут `/pos` рендерит **`frontend/src/pages/PosTerminalPage.tsx`** (`2 436` строк) в режиме `terminalMode` (поддерживает `?standalone=1`).
  - Маршруты `/pos/settings` и `/pos/admin` рендерят **`frontend/src/pages/PosPage.tsx`** (`244` строки) — административную панель касс/ККТ/смен/операций.
  - Компонент **`frontend/src/pages/pos/PosCashierTab.tsx`** (`1 178` строк), в котором ранее правился блок `!selectedRegister` (строки `464–545`), **нигде не импортируется и не рендерится в `App.tsx`** (мёртвый/дублирующий код).
- **Поведение рабочего места кассира при отсутствии смены / кассы (`PosTerminalPage.tsx:951-1187`):**
  - При `!activeShift` (включая отсутствие настроенной кассы `!selectedRegister`) отображается **полноэкранная заглушка запуска терминала («Открыть смену»)**; двухколоночный экран кассира (поиск + каталог + чек) **скрыт** до открытия смены.
  - При первом запуске (если `canManageKkt` и есть склад) экран позволяет создать кассу и сразу открыть смену в один шаг, но **без открытой смены кассир не видит рабочее место** (если целевое требование — показывать рабочее место кассира всегда с компактным inline-баннером «Откройте смену / настройте кассу», это требует доработки в `PosTerminalPage.tsx`).
- **Работа POS при отсутствии ККТ (`pos-operations.service.ts:60-65, 289-313, 493-517`, `cash-shift.service.ts:136-140`):**
  - **Подтверждено:** `shouldRunPosFiscalizationOnCheckout` позволяет открывать смену (`kktShiftState = 'not_verified'`), проводить продажи (`POST /api/v1/pos/checkout/sale`) и возвраты (`POST /api/v1/pos/checkout/return`) в **нефискальном режиме без ККТ**, **НЕ создавая фальшивых фискальных чеков** (`fiscalized: false`, `fiscalStatus: 'not_started'`, `fiscalReceipt: null`, честное уведомление `fiscalNotice`).
  - **ВАЖНО (требует решения владельца):** в `PosTerminalPage.tsx:2138-2154` при `!hasActiveKkt` кнопка оплаты активна («Принять оплату · ...») и позволяет провести нефискальную ERP-продажу. Если целевое правило боевой эксплуатации — **запрещать/блокировать продажу без подключённой ККТ** (при активном флаге `pos_strict_fiscal_required`), необходимо проверить, что флаг `pos_strict_fiscal_required` действительно блокирует нефискальный чек на сервере и в UI (сейчас `shouldRunPosFiscalizationOnCheckout` проверяет только `hasActiveKkt && fiscalMode !== 'disabled_dev'`, не запрещая нефискальную продажу при `hasActiveKkt === false`!).
- **Функциональные пробелы в `PosTerminalPage.tsx` (`P1`):**
  - **Нет ручной скидки / переопределения цены (`sales.price_override`):** скидка в `PosTerminalPage.tsx` берётся исключительно из `selectedCustomer.personalDiscountPct` (строки `1612`, `1749`); ручное изменение цены строки или скидки на чек в POS-интерфейсе отсутствует (хотя на backend в `sales-operational.service.ts` право `sales.price_override` реализовано).
  - **Расчёт итогов корзины на фронтенде (`PosTerminalPage.tsx:1749`):** `line.qty * line.unitPrice * (1 - discountPct / 100)` выполняется в JS `number` (float) для предпросмотра; на сервере суммы пересчитываются в целочисленной BigInt-арифметике (`shared/sales-stage4a3.ts`), но возможны расхождения на `0.01 ₽` между UI-кнопкой и серверной проверкой `POS_PAYMENT_AMOUNT_MISMATCH` при процентных скидках и дробном кол-ве (`P1`).
  - **Возвраты из POS:** реализованы через slide-over drawer `F8` (`PosOperationsTab`), проксирующий в `posCheckoutReturnService` (использует `originalSaleId`, `tax_snapshot_json` исходной продажи и `Stage 4A.4` движок возвратов).

### 5.2. Состояние ККТ, фискализации и `unknown_outcome` (`P0`)

- **Адаптер ККТ (`backend/src/modules/pos/fiscal-adapter.ts:199-269`):** **`BLOCKED` (`P0`)**.
  - `defaultFiscalAdapterRegistry` для **любого** `adapterType` возвращает `UnconfiguredVendorFiscalAdapter`.
  - Поведение честное (fail-closed): не генерирует фейковые ФН/ФД/ФПД, возвращает `failed_before_dispatch` с кодом `KKT_ADAPTER_NOT_CONFIGURED`.
  - **Для боевой фискализации 54-ФЗ требуется:** выбор конкретной модели ККТ (АТОЛ / Штрих-М / Эвотор / облачная касса), реализация вендорного `FiscalAdapter` (и при необходимости `PaymentTerminalAdapter`), договор ОФД, регистрация ККТ в ФНС (`kkt_registrations`), прогон тестовых чеков на ФН.
- **Программный оркестратор фискализации (`fiscal-orchestrator.service.ts`, `pre-fiscal-validation.service.ts`):** **`DONE`** (на уровне архитектуры и кода; live-PG не переподтверждён):
  - 15-пунктовый fail-closed `Pre-Fiscal Validation Gate` (`PASS` / `BLOCKED` / `NEEDS_REVIEW`) с запретом обхода `BLOCKED` (триггер БД + проверка в сервисе).
  - Transactional outbox `fiscal_attempts` с частичным уникальным индексом `uq_fiscal_attempts_single_unresolved`.
  - **BR-111 (`fiscal-orchestrator.service.ts:77-129`):** при статусе `unknown_outcome` / `sent_awaiting_ack` слепой повторный запуск **жёстко запрещён** (`409 BLIND_RETRY_FORBIDDEN`), требуется явная сверка с ККТ/ОФД с правом `pos.fiscal.reconcile`.
  - **BR-110:** операции режима НПД (`422-ФЗ`) изолируются от ККТ и не уходят в `FiscalAdapter`.
  - **Смены (`cash-shift.service.ts`):** контроль 24-часового лимита 54-ФЗ (`isDurationExceeded`), `FOR UPDATE` на `cash_registers` + частичный `UNIQUE` одной открытой смены, учёт внесений/изъятий, сверка наличных (`expected_cash` vs `actual_cash`), `idempotency_key`, `writeAuditLogStrict`.

---

## 6. Аудит налогового контура (`Stage 4B.0` + `Stage 4D.1`)

### 6.1. Stage 4B.0 — Налоговая конфигурация, реестр ФФД и Pre-Fiscal Gate (`0015`)

- **Реализация в коде:** **`DONE`** (`backend/src/modules/taxes/{tax-normative.ts, tax-config.repository.ts, tax-config.service.ts, tax-rule-resolver.ts, pre-fiscal-validation.service.ts}`, `backend/src/db/schema/taxes.ts`, `10` таблиц, `4` триггера).
- **Подтверждённые архитектурные инварианты:**
  - Нет хардкода режима заказчика и нет фиктивного профиля ИП в миграции `0015`.
  - `tax_regimes` строго разделяет `ffd_sno_bit_index` и `ffd_sno_bitmask` (`1055` чека vs `1062` регистрации ККТ), хранит `ffd_sno_effective_from = 2027-03-01` и `experiment_ends_at = 2027-12-31` для АУСН.
  - `product_tax_attributes.ffd_payment_subject_1212` **nullable, БЕЗ `DEFAULT 1`**, колонка `1214` отсутствует (тег `1214` вычисляется строго из состояния расчёта в `tax-normative.ts`).
  - `TaxRuleResolver` (`tax-rule-resolver.ts`) работает детерминированно (каскад `A → G`, fail-closed, вычисление `inputHash`, независимые пороги УСН НДС `ст. 145` / `228-ФЗ` и ПСН `п. 6 ст. 346.45` / `425-ФЗ`).
  - `pre_fiscal_validation_logs` защищён append-only триггером (`0015`).
- **Что блокирует запуск (`P0`):**
  - В БД не заполнены и не подтверждены профильным бухгалтером реальный профиль ИП (`taxpayer_profiles`), активные режимы/назначения (`tax_regime_assignments`), патенты (`tax_patents`), НДС-профиль (`tax_vat_profiles`) и подтверждённая классификация товаров (`product_tax_attributes.classification_status = 'confirmed'`).

### 6.2. Stage 4D.1 — Налоговые регистры, КУДиР/КУД, сверки и НПД (`0019`)

- **Реализация в коде:** **`DONE`** (миграция `0019`, `7` таблиц, `2` триггера `trg_tax_events_immutable` и `trg_tax_register_entries_immutable`, `backend/src/modules/taxes/{tax-registers-engine.ts, tax-registers.service.ts}`, `43` маршрута в `taxes.routes.ts` без единого `DELETE`, UI в `TaxesPage.tsx`).
- **Проверено pure-unit тестами (`tests/stage4d1-tax-registers.test.ts` — `7/7 PASS`):**
  - BR-105: 3 раздельные даты (`operation_date`, `payment_date`, `recognition_date`) и тройное условие для расходов на перепродажу (`поступление + оплата + реализация`).
  - BR-106: пропорциональное распределение общих расходов (`п. 8 ст. 346.18 НК РФ`) в точных BigInt-копейках с методом наибольших остатков.
  - КУДиР УСН (`kudir_usn`), КУД ПСН (`kud_psn`), уменьшение дохода при возврате аванса (`ст. 346.17 НК РФ`), независимый контроль двойных лимитов.
  - BR-110: отдельный не-ККТ журнал НПД (`npd_income_receipts`, ставки `4%`/`6%`, блокировка перепродажи `422-ФЗ`), безопасный CSV-экспорт (UTF-8 BOM, `;`, защита от Excel formula injection) и JSON-экспорт.
- **Выявленные ограничения и риски (`P1`):**
  1. **Явная (не автоматическая) загрузка событий + ограничение только фискализированными чеками:** `ingestTaxEventsFromErpService` (`backend/src/modules/taxes/tax-registers.service.ts:437-526`) запускается вручную и читает **только `fiscal_receipts WHERE fr.status = 'fiscalized'`** (при этом корректно фильтрует `source = 'erp' AND is_pre_cutover_test = FALSE`). Нефискальные продажи, а также расходы по закупкам (`purchase_receipts`) и платежам (`payments`) автоматически в `tax_events` не попадают (требуют ручного ввода через `POST /api/taxes/events` или дальнейшей доработки автоинжеста).
  2. **Отсутствие live-PG верификации `0019`:** миграция `0019` не применена в локальной БД AI Studio, её статус в Neon `UNVERIFIED`, интеграционные PG-тесты `0019` не прогнаны.
- **Что оставлено на будущее (`Stage 4D.2+`, `NOT_STARTED`, не блокирует запуск):** КУДиР ОСНО (гл. 23, 5-ступенчатый НДФЛ), КУДиР ЕСХН, книги покупок/продаж НДС, декларационные черновики, автоимпорт банковских выписок, симулятор смены режима.

---

## 7. Аудит финансового контура (`Stage 4C`)

- **Реализация в коде:** **`PARTIAL`** (`0017`, `6` таблиц Контура Ж, `3` триггера неизменяемости, `v_documents_registry` + `'payment'`, `30` маршрутов `/api/finance/*` без `DELETE`, `7`-вкладочный UI `/finance`, точная BigInt-арифметика в `finance-math.ts`, часовой пояс магазина в `finance-timezone.ts`, строгий `CHECK (accounting_scope = 'management')`).
- **Подтверждённые достоинства:**
  - Полная изоляция управленческих финансов от налогового учёта (`BR-057`) и от аналитических оценок Stage 2B.
  - В `obligations-entries.service.ts:1282-1310` и `reports.service.ts` неизвестная FIFO-себестоимость (`total_cost IS NULL`) честно сохраняется как `NULL` / `incomplete_cost` (не превращается в `0`), а доступ к себестоимости/валовой прибыли маскируется через `canViewCostPrices()`.
  - Запрещено физическое удаление (`0` маршрутов `DELETE` + 3 триггера PG).
- **Выявленные дефекты и архитектурные ограничения (`P1`):**
  1. **Отсутствует фильтр `is_pre_cutover_test = FALSE` во всех трёх финансовых сервисах (`P1`):**
     - `backend/src/modules/finance/reports.service.ts:243-247, 280-285` (`getManagementProfitLossService`) суммирует все `sales`/`returns` со `status = 'posted'` без проверки `is_pre_cutover_test = FALSE`.
     - `backend/src/modules/finance/obligations-entries.service.ts:555-559, 628-633, 706-710, 780-784, 1234, 1314-1318` синхронизирует все `source = 'erp' AND status = 'posted'` документы без проверки `is_pre_cutover_test = FALSE`.
     - `backend/src/modules/finance/payments-allocations.service.ts` (`pos-bridge`) также не фильтрует `is_pre_cutover_test = FALSE`.
     - *Риск:* до Дня X любые тестовые ERP-документы искажают управленческий P&L и порождают тестовые `financial_obligations`/`financial_entries`, которые затем **не удаляются** текущим `pre-cutover-cleanup.service.ts`.
  2. **Явная (ручная) синхронизация вместо автоматических хуков (`P1`):**
     - Создание обязательств (`POST /api/finance/obligations/sync`), управленческих записей (`POST /api/finance/entries/sync`) и сверка POS-оплат (`GET/POST /api/finance/pos-bridge`) требуют явного вызова.
     - При отмене ранее синхронизированного документа `3D`/`4A` (например, `purchase_receipt` или `sale`) автоматического сторнирования ранее созданных `financial_obligations` / `financial_entries` нет.
  3. **Live-PG верификация:** `tests/stage4c-finance.test.ts` не запускался против живой PG `0017` в данном аудите (`UNVERIFIED`).

---

## 8. Аудит Dashboard, Events и Notifications (`Stage 4C.2`)

- **Реализация в коде:** **`PARTIAL`** (миграция `0018`, `3` таблицы `user_dashboard_settings`, `notification_states`, `dashboard_event_overrides`, `backend/src/modules/{dashboard,events,notifications}/` — `14` HTTP-маршрутов, страницы `HomePage.tsx`, `DashboardSettingsPage.tsx`, `EventsPage.tsx`, `NotificationsPage.tsx`).
- **Что подтверждено позитивно:**
  - `dashboard.service.ts` и `events.service.ts` **корректно фильтруют `is_pre_cutover_test = FALSE`** (с опциональным явным флагом `includePreCutoverTests`), проверяют `canUserViewDashboardCost(actor.permissions)`, сохраняют `NULL` неизвестной себестоимости и разделяют `fifoValuation` от оценки по последней закупочной цене.
  - Pure-unit тесты `tests/iteration1-events-tasks.test.ts` прошли полностью (`PASS`), подтвердив безопасную группировку расхождений, потерю без искажения `NUMERIC`-строк (`formatQtyRu`) и неразрушающее откладывание уведомлений (`dashboard_event_overrides` не мутирует `due_date` первичных документов).
- **Выявленные дефекты:**
  1. **`P1` — Битая ссылка навигации `/pos/fiscal`:** `frontend/src/components/home/ControlAnalyticsWidgets.tsx:296` ведёт на `/pos/fiscal` при наличии ошибок ККТ, но в `frontend/src/app/App.tsx` такого маршрута нет (поддерживаются только `/pos`, `/pos/settings`, `/pos/admin`; переход по `/pos/fiscal` упадёт на fallback-экран).
  2. **`P1` — Недокументированный дрейф:** Stage 4C.2 и миграция `0018` полностью отсутствовали в `docs/00_MASTER_PLAN.md` (v2.16), `docs/05-database.md` (v0.15) и `docs/09_MODULES.md` (v2.15) — исправляется в рамках настоящего обновления документации.
  3. **`P0` (часть общего разрыва БД):** `0018` не применена в Cloud SQL AI Studio; её статус в Neon `UNVERIFIED`.

---

## 9. Аудит Дня X и `pre-cutover-cleanup.service.ts`

- **Статус готовности Дня X:** **`BLOCKED` (`P0`)**.
- **Что проверено в `backend/src/services/pre-cutover-cleanup.service.ts` (406 строк):**
  - **Хорошие механизмы защиты (подтверждены):**
    - Строгий RBAC `settings.manage`; блокировка выполнения при `erp_accounting_mode === 'erp_master'` (`409`);
    - Обязательная точная фраза подтверждения `CLEANUP_PRE_CUTOVER_TEST_DATA`;
    - Режим `dry-run` предпросмотра;
    - Строгая изоляция `source = 'erp' AND is_pre_cutover_test = TRUE` (история `source = 'cloudshop'`, `cloudshop_raw_records` и `audit_logs` не затрагиваются);
    - Строго транзакционный `writeAuditLogStrict`.
  - **Критический (`P0`) пробел покрытия таблиц (`pre-cutover-cleanup.service.ts:80-155, 244-372`):**
    - Сервис написан на уровне `Stage 3A`/`Stage 4A.1` и **НЕ включает ни одной таблицы из миграций `0015`–`0019`**, а именно:
      - `0015`: `pre_fiscal_validation_logs` (append-only триггер!);
      - `0016`: `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_attempts`, `fiscal_jobs` (триггеры запрета `DELETE` + FK на `sales`/`returns`!);
      - `0017`: `financial_obligations`, `payments`, `payment_allocations`, `financial_entries` (3 триггера запрета `DELETE`!);
      - `0018`: `notification_states`, `dashboard_event_overrides` (могут ссылаться на удаляемые тестовые документы);
      - `0019`: `tax_events`, `tax_calculation_runs`, `tax_registers`, `tax_register_entries`, `tax_reconciliations`, `npd_income_receipts` (2 триггера запрета `DELETE`!).
    - **Последствие:** Если в БД до Дня X будут проведены любые тестовые операции в POS, Финансах или Налогах, текущая процедура `pre-cutover-cleanup` либо **упадёт с ошибкой нарушения FK / триггера**, либо **оставит «сиротские» тестовые финансовые, фискальные и налоговые записи** в боевой БД!
  - **Отсутствует автоматический/проверяемый этап резервного копирования:** перед очисткой и Днём X обязателен внешний snapshot/ветка Neon PostgreSQL (в коде не автоматизировано и не проверяется).
  - **Отсутствует единый программный оркестратор Дня X:** инкрементальная догрузка `17.12.2026 → День X`, генератор стартового `transition_cutover` (`unknown_stock_items_count = 0`), генератор стартовых FIFO-слоёв `opening_cutover` и генератор неизменяемого «Отчёта о переходе Дня X» — требуют финальной проверки/сборки до боевого переключения.

### Безопасная 9-шаговая последовательность Дня X (актуализированная с учётом `0001`–`0019`)

1. **Snapshot / Backup Neon PostgreSQL** (неизменяемая точка восстановления до любых действий) + закрытие всех `P0` блокеров `Pre-Production Gate`.
2. **Доработанная пре-cutover очистка (`0001`–`0019`):** `dry-run` → подтверждение `owner` → транзакционная очистка тестовых `source = 'erp'` / `is_pre_cutover_test = TRUE` записей (при наличии тестовых записей в `0015`–`0019` — контролируемая регламентная процедура в строго изолированном режиме до `erp_master`, с сохранением `audit_logs` и `source = 'cloudshop'`).
3. **Одноразовая `GET`-only инкрементальная догрузка каталога и контрагентов CloudShop** (`17.12.2026 → День X`) строго по Матрице владения данными (не затрагивая `erp_managed_fields`, `brands`, варианты и настройки ERP).
4. **Одноразовая `GET`-only инкрементальная догрузка документов CloudShop** (`17.12.2026 → День X`) с идемпотентной дедупликацией (`UNIQUE (source, external_id)`, `composite_fingerprint`) — `0` дублей.
5. **Фиксация финального снимка остатков `transition_cutover`:** полный `GET /product` + точечный `GET /product/{id}`, доведение `unknown_stock_items_count = 0` (явное подтверждение/инвентаризация спорных SKU).
6. **Активация нового базового снимка без двойного учёта:** `is_active_baseline = TRUE` на `transition_cutover`; `physical_qty = ledger_qty = opening_balance_qty`; исторические движения CloudShop остаются в архиве и **никогда не накатываются повторно поверх снимка Дня X**.
7. **Формирование стартовых FIFO-слоёв (`opening_cutover`)** по утверждённой владельцем политике для SKU без известной закупочной цены (`NULL`/`unknown` vs `estimated_opening`, без выдумывания) и фиксация входящих налоговых параметров/остатков (`taxpayer_profiles`, `tax_periods`).
8. **Итоговая сверка и неизменяемый Отчёт перехода Дня X:** `0` тестовых ERP-записей, `0` дублей, `unknown_stock_items_count = 0`, `sum(physical_qty) == sum(ledger_qty)`, проверка ККТ/ФН/ОФД.
9. **Переключение режима:** `erp_accounting_mode: 'cloudshop_transition' → 'erp_master'`, фиксация `cutover_completed_at`, окончательное отключение CloudShop (`cloudshop_sync_enabled = false` навсегда).

---

## 10. Результаты статических проверок и тестирования

> **Режим безопасности:** интеграционные тесты против живой БД (`33` файла) **намеренно НЕ запускались**, т.к. `SQL_HOST` указывает на рабочую локальную БД Cloud SQL, а мутация БД в рамках аудита строго запрещена. Команда `npm run build` также не запускалась, чтобы не перезаписывать артефакты сборки в каталоге.

| Проверка | Команда / объём | Результат | Комментарий |
|---|---|---|---|
| **TypeScript Static Check** | `npx tsc --noEmit` | **`DONE` (`PASS`, exit `0`)** | `0` ошибок типизации по всему монолиту (`frontend/`, `backend/`, `shared/`, `tests/`). |
| **Pure-Unit тесты (9 наборов, без БД)** | `npx tsx --test tests/{auth-security,cloudshop-client,cloudshop-outbound-guard,counterparties-integrations,documents,inventory,iteration1-events-tasks,stage4d1-tax-registers,system-overview}.test.ts` | **`DONE` (`59 pass / 0 fail / 0 skipped`, 10.5s)** | Подтверждены: RBAC/безопасность, GET-only страж `BR-084`, `NUMERIC`-форматирование, маскирование себестоимости, Stage 4C.2 события/уведомления, Stage 4D.1 расчёт КУДиР/КУД/BR-105/BR-106/НПД/безопасный CSV. |
| **DB-интеграционные тесты (33 набора)** | `tests/stage1*`, `analytics*`, `cloudshop*`, `stage3a1`–`3d`, `stage4a1`–`4a4`, `stage4b0`, `stage4b`, `stage4c`, `config-and-ssl`, `storage-adapter`, `catalog-products` | **`UNVERIFIED` (`SKIPPED` по правилам аудита)** | Все 33 файла импортируют DB pool / env / `pg`; их прогон требует **изолированной ветки/БД Neon с миграциями `0001`–`0019`**. |
| **Сквозной E2E-прогон (Закупка → Поступление → Склад → POS → Возврат → Финансы → Налоговый регистр)** | Изолированная ветка Neon PG `0019` | **`NOT_STARTED` / `UNVERIFIED`** | Рекомендуемый обязательный шаг следующего этапа до `Pre-Production Gate` (сценарий приведён ниже). |
| **Аппаратные тесты ККТ / ФН / ОФД** | Реальная ККТ / тестовый ФН | **`BLOCKED`** | Нет подключённого вендорного драйвера ККТ (`UnconfiguredVendorFiscalAdapter`). |

### Синтетический E2E-сценарий проверки на изолированной ветке Neon (`0001`–`0019`)

Перед закрытием `Pre-Production Gate` на **отдельной временной ветке Neon** (никогда не на боевой БД!) необходимо прогнать единый сквозной сценарий:
1. **Закупка (`Stage 3D`):** создать тестового поставщика, заказ поставщику (`purchase_orders`), провести поступление (`purchase_receipts`) с доп. расходом доставки (`BR-029`, `by_value`, сторонний перевозчик) → проверить создание `stock_movements`, `inventory_cost_layers` (`base_unit_cost` + `extra_unit_cost`) и разделение `supplier_payable_amount` / `third_party_expenses_amount`.
2. **Склад (`Stage 3C`):** проверить `inventory_balances`, выполнить тестовое списание/перемещение, проверить FIFO-аллокацию и `BR-022` при уходе в минус.
3. **Продажа через POS (`Stage 4B` + `4A.3` + `4B.0`):** открыть смену (`cash_shifts`), провести продажу (`posCheckoutSaleService`) со смешанной оплатой (`cash` + `card`) → проверить `sales` (`posted`), `stock_movements`, `inventory_cost_allocations`, `pos_payment_transactions`, 15-пунктовый `Pre-Fiscal Validation Gate` (`pre_fiscal_validation_logs`), `fiscal_receipts` / `fiscal_attempts` (с mock/test-адаптером ККТ и проверкой `unknown_outcome` → `409 BLIND_RETRY_FORBIDDEN`).
4. **Возврат через POS (`Stage 4B` + `4A.4`):** оформить частичный возврат с `restock` → проверить восстановление FIFO-слоя, `409 RETURN_QTY_EXCEEDED` при попытке вернуть сверх купленного, неизменяемость `tax_snapshot_json`.
5. **Финансы (`Stage 4C`):** выполнить синхронизацию обязательств и записей, создать счёт/кассу, провести платёж и разнесение (`payment_allocations`), проверить ДДС и управленческий P&L (в т.ч. `is_pre_cutover_test = FALSE` и сохранение `NULL` неизвестной себестоимости).
6. **Налоговые регистры (`Stage 4D.1`):** создать `tax_periods`, выполнить `ingestTaxEventsFromErpService`, запустить `runTaxCalculationService`, проверить КУДиР УСН / КУД ПСН / сверку `tax_reconciliations` / экспорт CSV и блокировку периода (`locked`).
7. **Пре-cutover очистка:** выполнить доработанный `pre-cutover-cleanup` (`dry-run` → `execute`) и убедиться, что в БД осталось **`0` тестовых ERP-строк**, `audit_logs` сохранён, а исторический слой `source = 'cloudshop'` не затронут.

---

## 11. Аудит ключевых бизнес-правил и инвариантов (`BR-*`)

| Правило / инвариант | Статус | Доказательство (файл : строки / миграция / тест) |
|---|---|---|
| **BR-084** (постоянный запрет Outbound в CloudShop) | **`DONE`** | `backend/src/integrations/cloudshop/client.ts:482-675` (strict GET-only + allowlist 16 маршрутов); `tests/cloudshop-outbound-guard.test.ts` + `cloudshop-client.test.ts` **PASS**. |
| **BR-022** (неблокирующие отрицательные остатки + аудит + очередь) | **`DONE`** *(в коде)* | `0010` (`inventory_negative_stock_queue`), `backend/src/services/fifo-cost.service.ts`, `sales-operational.service.ts`, `PosTerminalPage.tsx:2119-2129` (`confirmNegativeStock`). Live-PG прогон `0014`+ — `UNVERIFIED`. |
| **BR-028 / BR-029** (партионный FIFO + точная BigInt-аллокация доп. расходов) | **`DONE`** *(в коде)* | `0010`, `0013` (`base_unit_cost`/`extra_unit_cost`, `purchase_receipt_expenses`), `fifo-cost.service.ts`, `purchase-expense-allocator.ts`. Live-PG перепроверка на текущей БД — `UNVERIFIED`. |
| **BR-033 / BR-071** (`NULL` неизвестной себестоимости и остатков, никогда `0`) | **`DONE`** | `inventory.test.ts` PASS; `dashboard.service.ts` (`unit_cost IS NOT NULL AND cost_source <> 'unknown'`); `obligations-entries.service.ts:1282-1310` (пропуск COGS при `total_cost === null`). |
| **BR-057** (строгое разделение управленческих финансов и налогов) | **`DONE`** | `0017` (`CHECK (accounting_scope = 'management')`), отдельные таблицы `0015`/`0019` (`tax_*`), `tax-registers.service.ts` не мутирует `finance`/`inventory`/`sales`. |
| **BR-064** (единый часовой пояс магазина `Europe/Samara`) | **`DONE`** | `system_settings.store_timezone = "Europe/Samara"` (подтверждено в БД), `finance-timezone.ts`, `tax-normative.ts` (`DEFAULT_STORE_TIMEZONE`). |
| **BR-073 / BR-074 / BR-076 / BR-077** (нет физического DELETE проведённых доков, строгий `writeAuditLogStrict`) | **`DONE`** | `0` маршрутов `DELETE` в `sales`/`returns`/`pos`/`finance`/`taxes`; триггеры защиты в `0002`, `0009`, `0015`, `0016`, `0017`, `0019`; `writeAuditLogStrict` в операционных сервисах. |
| **Денежная арифметика без float-ошибок** | **`PARTIAL`** | Backend (`finance-math.ts`, `tax-normative.ts`, `fifo-cost.service.ts`, `shared/sales-stage4a3.ts`, `tax-registers-engine.ts`) — строго **BigInt копейки**. На frontend в `PosTerminalPage.tsx:1749` предпросмотр корзины считается через JS `number` (`P1`). |
| **BR-102 / BR-103 / BR-104** (версионируемые налоговые правила, fail-closed `TaxRuleResolver`) | **`DONE`** *(в коде)* | `0015`, `tax-rule-resolver.ts`, `4` триггера неизменяемости/непересечения в `0015`. |
| **BR-105 / BR-106** (3 даты, тройное условие перепродажи, раздельный учёт `п. 8 ст. 346.18`) | **`DONE`** | `tax-registers-engine.ts:78-232`, подтверждено `tests/stage4d1-tax-registers.test.ts` **PASS**. |
| **BR-107 / BR-109** (15-пунктовый `Pre-Fiscal Validation Gate`, без `DEFAULT 1` для `1212`, без `1214` в карточке) | **`DONE`** *(в коде)* | `0015` (`product_tax_attributes`), `pre-fiscal-validation.service.ts`, `pre_fiscal_validation_logs` append-only + `CHECK (decision <> 'BLOCKED' OR overridden_by_user_id IS NULL)`. |
| **BR-110** (отдельный не-ККТ маршрут НПД `422-ФЗ`) | **`DONE`** | `0015` (`uses_kkt = FALSE`), `0019` (`npd_income_receipts`, `chk_tax_events_fiscal_or_npd_exclusive`), `tax-registers-engine.ts:238-250`, `stage4d1-tax-registers.test.ts` **PASS**. |
| **BR-111** (запрет слепого retry после `unknown_outcome`) | **`DONE`** *(в коде)* | `0016` (`fiscal_attempts`, `uq_fiscal_attempts_single_unresolved`), `fiscal-orchestrator.service.ts:77-129` (`409 BLIND_RETRY_FORBIDDEN`). |
| **Изоляция `is_pre_cutover_test = FALSE`** | **`PARTIAL`** | Соблюдается в `dashboard.service.ts`, `events.service.ts`, `tax-registers.service.ts`, аналитике `Stage 2B`. **НАРУШЕНО (`P1`)** в `finance/reports.service.ts`, `finance/obligations-entries.service.ts`, `finance/payments-allocations.service.ts`. |
| **RBAC и защита ПДн** | **`DONE`** *(в коде)* | `42` права в `shared/rbac.ts`, серверная проверка в роутах и сервисах, `canViewCostPrices()`, `canViewCustomerContacts()`, `auth-security.test.ts` **PASS**. |

---

## 12. Реестр блокеров `P0` (блокируют боевой запуск и День X)

| ID | Блокер (`P0`) | Контур | Фактическое доказательство | Что требуется для закрытия |
|---|---|---|---|---|
| **P0-01** | **Непроверенное состояние GitHub и Neon PostgreSQL + разрыв миграций в AI Studio (`0009`–`0019` не применены в Cloud SQL)** | Инфраструктура / БД / Git | В AI Studio `NEON_DATABASE_URL` не задан, `.git` отсутствует (`GitHub` и `Neon` = `UNVERIFIED`); в подключённой `cloud_sql_production_database` применены только `0001`–`0008` (`56` таблиц, `25` прав RBAC). | Сверить `AI Studio ↔ GitHub ↔ Neon`, применить недостающие миграции (`0018`–`0019` на Neon и синхронизировать dev-окружение), подтвердить `104` таблицы / `15` триггеров / `42` права RBAC в Neon. |
| **P0-02** | **Отсутствует сертифицированный драйвер реальной ККТ/ОФД (`UnconfiguredVendorFiscalAdapter`)** | Stage 4B / POS / ККТ | `backend/src/modules/pos/fiscal-adapter.ts:199-269` — любой `adapterType` возвращает `KKT_ADAPTER_NOT_CONFIGURED`. | Выбрать модель ККТ/ФН/ОФД, реализовать вендорный `FiscalAdapter` (+ при необходимости `PaymentTerminalAdapter`), заполнить `kkt_registrations`, пробить тестовые чеки на ФН/ОФД. *(Если владелец примет решение о временном пилотном запуске без ККТ — это должно быть оформлено отдельным управленческим решением с жёстким разделением от 54-ФЗ.)* |
| **P0-03** | **`pre-cutover-cleanup.service.ts` не покрывает миграции `0015`–`0019` (блокер Дня X)** | День X / БД | `backend/src/services/pre-cutover-cleanup.service.ts:80-155, 244-372` очищает таблицы только до `0014`; таблицы `0015`–`0019` имеют FK к `sales`/`returns` и триггеры запрета `DELETE`. | Расширить пре-cutover очистку (или регламент чистого старта на Neon) с учётом `0015`–`0019` до `erp_master`, не затрагивая `source = 'cloudshop'` и `audit_logs`, плюс обязательный внешний snapshot Neon до очистки. |
| **P0-04** | **Не пройдены live-PG интеграционные тесты (`0014`–`0019`) и сквозной E2E-прогон на изолированной ветке Neon** | QA / Верификация | `33` DB-теста (вкл. `stage4a1`–`4a4`, `stage4b0`, `stage4b`, `stage4c`) не прогонялись на `0019`; сквозной E2E не выполнялся. | Поднять временную ветку Neon с `0001`–`0019`, прогнать все `33` интеграционных тест-набора (`0 fail`) и сквозной E2E-сценарий (разд. 10). |
| **P0-05** | **Не заполнен и не подтверждён специалистом профиль ИП, режимы и классификация `1212`** | Stage 4B.0 / Налоги | `taxpayer_profiles` и `product_tax_attributes` не содержат реальных подтверждённых данных ИП; `Pre-Fiscal Validation Gate` заблокирует фискализацию (`BLOCKED`). | Ввести реальный профиль ИП, режимы/патенты/НДС, подтвердить спорные правовые развилки с бухгалтером РФ, проклассифицировать активную номенклатуру (`1212`, `classification_status = 'confirmed'`). |

---

## 13. Реестр проблем `P1` (критично до запуска или в первом окне стабилизации)

| ID | Проблема (`P1`) | Файл : строки | Риск / эффект | Рекомендация |
|---|---|---|---|---|
| **P1-01** | **Отсутствует фильтр `is_pre_cutover_test = FALSE` в `Stage 4C` (Финансы)** | `backend/src/modules/finance/reports.service.ts:243-247, 280-285`; `obligations-entries.service.ts:555-784, 1234-1318`; `payments-allocations.service.ts` | Тестовые пре-cutover продажи/приёмки/возвраты искажают управленческий P&L и попадают в `financial_obligations`/`financial_entries`. | Добавить явный фильтр `is_pre_cutover_test = FALSE` (по аналогии с `dashboard.service.ts` и `tax-registers.service.ts`). |
| **P1-02** | **Поведение POS при `!hasActiveKkt` и `pos_strict_fiscal_required` + скрытие экрана кассира при `!activeShift`** | `backend/src/modules/pos/pos-operations.service.ts:60-65, 294`; `frontend/src/pages/PosTerminalPage.tsx:951-1187, 2138-2154` | Неоднозначность между нефискальным режимом и строгим запретом продажи без ККТ; при закрытой смене рабочее место кассира полностью скрыто. | Согласовать с владельцем политику `pos_strict_fiscal_required` (жёсткий блок без ККТ vs нефискальный режим) и при необходимости перевести стартовый экран в inline-баннер. |
| **P1-03** | **В `PosTerminalPage.tsx` нет ручной скидки / `sales.price_override` и есть float-предпросмотр корзины** | `frontend/src/pages/PosTerminalPage.tsx:1749` | Кассир/менеджер с правом `sales.price_override` не может дать ручную скидку в POS; при процентной скидке возможна разница `0.01 ₽` между UI и BigInt-проверкой сервера (`POS_PAYMENT_AMOUNT_MISMATCH`). | Перевести расчёт корзины POS на копейки (`Math.round`/BigInt) по той же формуле `shared/sales-stage4a3.ts`; добавить ручную скидку/цену под RBAC `sales.price_override`. |
| **P1-04** | **Явная (ручная) синхронизация `Stage 4C` и отсутствие авто-сторнирования при отмене первички** | `backend/src/modules/finance/obligations-entries.service.ts:532, 1200` | Пользователь может забыть нажать «Синхронизировать», а отмена документа `3D`/`4A` после синхронизации оставит актуальное обязательство/запись в `4C`. | Либо внедрить автоматический транзакционный/воркерный sync + обработку отмены, либо зафиксировать строгий регламент закрытия смены/дня с контрольным уведомлением. |
| **P1-05** | **`ingestTaxEventsFromErpService` подтягивает только `fiscal_receipts` (`status = 'fiscalized'`)** | `backend/src/modules/taxes/tax-registers.service.ts:467-490` | При работе без ККТ или при учёте расходов УСН «Доходы-Расходы» (поступления + оплаты поставщикам) события не подтягиваются автоматически. | Определить, нужен ли до запуска автоинжест оплаченных расходов/поступлений (для УСН 15%) или достаточно ручного/полуавтоматического ввода на старте. |
| **P1-06** | **Битая ссылка `/pos/fiscal` в виджете дашборда** | `frontend/src/components/home/ControlAnalyticsWidgets.tsx:296` vs `frontend/src/app/App.tsx` | Клик по предупреждению об ошибках ККТ на главной странице уводит на несуществующий маршрут. | Исправить маршрут на `/pos/admin` (или `/pos/settings` с вкладкой ККТ/сверки). |
| **P1-07** | **Отсутствует единый автоматизированный оркестратор Дня X (догрузка `17.12 → День X` + `transition_cutover` + `opening_cutover`)** | `backend/src/integrations/cloudshop/*`, `fifo-cost.service.ts` | Повышенный риск ручных ошибок при однократном финальном переходе с CloudShop. | Подготовить и отрепетировать сценарий/скрипт Дня X на тестовой ветке Neon до боевого переключения. |

---

## 14. Реестр замечаний `P2` (не блокируют запуск)

| ID | Замечание (`P2`) | Файл / область | Рекомендация |
|---|---|---|---|
| **P2-01** | **Мёртвый дублирующий компонент `PosCashierTab.tsx` (1178 строк)** | `frontend/src/pages/pos/PosCashierTab.tsx` | Не используется в `App.tsx`, вводит в заблуждение при аудите и доработках POS. Удалить или явно заархивировать после стабилизации `PosTerminalPage.tsx`. |
| **P2-02** | **Расхождение SQL-миграций и Drizzle ORM на 8 таблиц (`0012`–`0013`)** | `backend/src/db/schema/` (`96` таблиц vs `104` в SQL) | Описать `stock_transfers*`, `inventory_counts*`, `product_suppliers`, `purchase_orders*`, `purchase_receipt_expenses` в Drizzle для соблюдения `docs/10_DEVELOPMENT_RULES.md §4.1`. |
| **P2-03** | **Учебные/НИР-маршруты и не-ERP каталоги в корне монолита** | `backend/src/api/routes/system.routes.ts` (`/analytics-summary-export`, `/reports/:reportId`), `/NIR/`, `/prices/` | Убедиться, что при production-деплое эти эндпоинты либо защищены нужными правами (`owner`/`admin`), либо изолированы от операционного контура; папку `/prices/` не коммитить в продакшн-образ без необходимости. |
| **P2-04** | **Подгрузка прайс-листов поставщиков (Excel) и почтовый обмен заказами/счетами** | `/prices/` (`15` файлов) | Новая функциональная фича (запросы пользователя до аудита) — вынести в отдельный Post-Launch backlog, не смешивать с `Pre-Production Gate`. |

---

## 15. Внешние зависимости (вне кода ERP)

1. **Оборудование ККТ и ОФД:** выбор и покупка/подключение конкретной модели ККТ, фискального накопителя (ФН), договор с ОФД, регистрация в ФНС (получение РНМ и маски СНО `1062`), проверка прошивки под актуальный ФФД (`1.05`/`1.2`) и ставки НДС.
2. **Эквайринг и СБП:** модель банковского терминала, условия банка/комиссии эквайринга, порядок сверки терминальных транзакций с `pos_payment_transactions`.
3. **Бухгалтерская / юридическая верификация ИП (РФ):** подтверждение реального профиля ИП, СНО/совмещения, патентов, ставок НДС (в т.ч. реформы 2026 г.), классификации товаров по тегу ФФД `1212`, перечня маркируемых/подакцизных товаров и спорных правовых развилок (`п. 6 ст. 346.45` НК РФ при утрате ПСН, деление смешанной корзины).
4. **Инфраструктура и секреты:** подтверждённый production-инстанс **Neon PostgreSQL** (с учётом требований локализации ПДн в РФ для боевого контура), политика резервного копирования/PITR, S3-совместимое хранилище (для `Stage 5` и вложений), управляемый PaaS-хостинг, актуальный `CLOUDSHOP_API_TOKEN` для одноразовой `GET`-only догрузки в День X.
5. **Синхронизация репозитория:** ручная сверка и публикация актуального кода/миграций из AI Studio в GitHub `main` владельцем.

---

## 16. Обязательный список ДО запуска (`Pre-Launch Must-Have`)

1. Сверить состояние трёх контуров (**AI Studio ↔ GitHub ↔ Neon PostgreSQL**) и применить все актуальные миграции (`0001`–`0019`) в целевой БД.
2. Исправить `P1-01` (добавить `is_pre_cutover_test = FALSE` в `Stage 4C`), `P1-06` (ссылка `/pos/fiscal`) и `P1-03` (копеечная математика корзины в `PosTerminalPage.tsx`).
3. Исправить `P0-03` (`pre-cutover-cleanup.service.ts` с полным покрытием `0015`–`0019` или утверждённый регламент чистого старта).
4. Прогнать все `33` DB-интеграционных теста + сквозной E2E-сценарий (разд. 10) на **изолированной ветке Neon `0019`** (`0 fail`).
5. Заполнить и подтвердить с бухгалтером профиль ИП, режимы, патенты/НДС и классификацию `1212` (`P0-05`).
6. Подключить реальный вендорный драйвер ККТ/ОФД и выполнить тестовые чеки на реальном/тестовом ФН (`P0-02`) — *либо явно утвердить ограниченный нефискальный пилот без 54-ФЗ*.
7. Отрепетировать и выполнить 9-шаговую процедуру **Дня X** (с обязательным snapshot Neon до старта), подписать Отчёт перехода и переключить `erp_accounting_mode = 'erp_master'`.

---

## 17. Список после запуска (`Post-Launch / Stabilization`)

1. Решить вопрос автоматизации синхронизации и сторнирования `Stage 4C` (автоматический sync/откат при проведении/отмене документов `3D`/`4A`/`4B`, `P1-04`).
2. Добавить ручные скидки / `sales.price_override` в UI `PosTerminalPage.tsx` (`P1-03`) и при необходимости переделать стартовый экран смены на inline-баннер (`P1-02`).
3. Расширить автоинжест `tax_events` (`Stage 4D.1`) на расходы/поступления при необходимости (УСН «Доходы-Расходы`, `P1-05`).
4. Очистить технический долг `P2`: удалить мёртвый `PosCashierTab.tsx` (`P2-01`), дописать `8` таблиц `0012`–`0013` в Drizzle-схему (`P2-02`), отделить учебные отчёты (`P2-03`).
5. Перевести аналитику Stage 2B на боевые операционные данные ERP (фактические Lead Time/MOQ, фактическая FIFO COGS).

---

## 18. Список осознанно отложенных задач (`Deferred` — НЕ блокеры запуска)

> Данные пункты **не являются блокерами запуска основной операционной ERP** и строго удерживаются за рамками `Pre-Production Gate`:

1. **`Stage 4D.2+` (бухгалтерские и налоговые расширения v2):** КУДиР ОСНО (гл. 23, 5-ступенчатый НДФЛ), КУДиР ЕСХН (гл. 26.1), книги покупок/продаж и расчёт НДС, декларационные черновики, автоимпорт банковских выписок, симулятор смены налогового режима, углублённые сверки АУСН.
2. **`Stage 5` (интеграция действующего сайта и расширенная аналитика):** `/api/v1/storefront/*`, `product_storefront`, `storefront_api_keys`, `online_orders`, `reservations`, S3-зеркалирование `3 908` фото (`product_images` → `media_files`), 6-типовой граф техсовместимости `product_relations`.
3. **Windows POS клиент:** отдельное десктопное приложение поверх существующего `/api/v1/pos/*` (на старте достаточно Web POS).
4. **Загрузка и хранение прайс-листов поставщиков (Excel) и почтовый обмен заказами/счетами:** отдельный продуктовый эпик после запуска ядра ERP.
5. **Документ `docs/ZZ_DEFERRED_CRITICAL_WORK_AFTER_LAUNCH.md`:** сохранён без изменений, все отложенные пункты остаются в силе.

---

## 19. Расхождения между документацией и кодом (обнаруженные до обновления)

| № | Документ (до обновления) | Что утверждалось в документе | Фактическое состояние на `2026-12-27` |
|---|---|---|---|
| 1 | `docs/00_MASTER_PLAN.md` (v2.16) | `17` миграций (`0001`–`0017`), `94` таблицы, `13` триггеров; `Stage 4D` «НЕ начат»; `Stage 4C.2` не упомянут; в разд. 7 указаны старые версии (`09_MODULES v2.3`, `10 v1.1`). | В коде AI Studio **`19` миграций (`0001`–`0019`)**, **`104` таблицы**, **`15` триггеров**; `Stage 4C.2` (`0018`) и `Stage 4D.1` (`0019`) реализованы в коде; при этом статус Neon и GitHub из AI Studio `UNVERIFIED`, а локальная Cloud SQL имеет только `0001`–`0008`. |
| 2 | `docs/05-database.md` (v0.15) | В шапке указано `0001`–`0017` (`94` таблицы), но в **Разделе 3** осталось устаревшее заявление `0001`–`0014` (`70` таблиц, `28` прав RBAC); в Контуре Н написано «НЕ созданы в БД»; миграции `0018` и `0019` отсутствуют. | Внутреннее противоречие внутри самого `05-database.md` (шапка vs Раздел 3 vs Контур Н) + не учтены `0018` (`3` таблицы) и `0019` (`7` таблиц, `2` триггера). |
| 3 | `docs/09_MODULES.md` (v2.15) | `18` модулей до `0017`; для POS указан `PosCashierTab.tsx` и `PosPage.tsx` на `/pos` (`25` маршрутов); `Taxes` — `26` маршрутов; `Stage 4C.2` и `Stage 4D.1` отсутствуют; «заглушек `ModulePlaceholderPage` нет». | Фактически `20` модулей (добавлены `Dashboard/Events/Notifications` `0018` и `Tax Registers/NPD` `0019`); `/pos` рендерит `PosTerminalPage.tsx` (`PosCashierTab.tsx` — мёртвый код), `pos.routes.ts` = `26` маршрутов, `taxes.routes.ts` = `43` маршрута; `ModulePlaceholderPage` остаётся fallback-ом в `App.tsx:296` для неактивных путей (`/orders`, `/services`). |
| 4 | `docs/00_MASTER_PLAN.md` §9.2.Б | Пре-cutover очистка описывалась как покрывающая смены, оплаты и все пре-cutover записи. | Фактический `pre-cutover-cleanup.service.ts` покрывает только таблицы до `0014` и не затрагивает `0015`–`0019` (`P0-03`). |

---

## 20. Список изменённой и созданной документации

В рамках данной задачи изменены **исключительно** разрешённые нормативные документы (программный код, миграции, БД, `docs/07_ANALYTICS.md` и `docs/ZZ_DEFERRED_CRITICAL_WORK_AFTER_LAUNCH.md` **не трогались**):

1. **Создан:** `docs/PRE_PRODUCTION_GATE_AUDIT_2026-12-27.md` — настоящий полный предпусковой технический аудит (24 раздела).
2. **Обновлён:** `docs/00_MASTER_PLAN.md` (v2.16 → **v2.17**) — актуализированы 5 уровней состояния с разграничением AI Studio / GitHub (`UNVERIFIED`) / Neon (`UNVERIFIED`) / локальной Cloud SQL (`0001`–`0008`), добавлены фактические статусы `Stage 4C.2` (`0018`) и `Stage 4D.1` (`0019`), зафиксированы блокеры `P0-01`..`P0-05` и пробел `pre-cutover-cleanup` на `0015`–`0019`, исправлена устаревшая таблица версий в §7.
3. **Обновлён:** `docs/05-database.md` (v0.15 → **v0.16**) — устранено внутреннее противоречие шапки vs §3 vs Контура Н, задокументированы миграции `0018` (`3` таблицы Dashboard/Events/Notifications) и `0019` (`7` таблиц Контура Н.2 + `2` триггера), зафиксированы точные счётчики кода (`104` SQL-таблицы / `96` Drizzle-таблиц / `15` триггеров / `1` VIEW) с честным разграничением статуса Neon (`UNVERIFIED`) и Cloud SQL AI Studio (`0001`–`0008`).
4. **Обновлён:** `docs/09_MODULES.md` (v2.15 → **v2.16**) — добавлены модули `Stage 4C.2` (`Dashboard, Events & Notifications`, `14` маршрутов) и `Stage 4D.1` (`Tax Registers, Reconciliations & NPD`, `taxes.routes.ts` расширен до `43` маршрутов), уточнён состав POS (`PosTerminalPage.tsx` на `/pos`, `PosPage.tsx` на `/pos/settings` и `/pos/admin`, `PosCashierTab.tsx` помечен как неиспользуемый, `pos.routes.ts` = `26` маршрутов), отражены фактические ограничения `Stage 4C`/`4D.1` и актуализирована граница нереализованного (§7: `Stage 4D.2+` и `Stage 5`).
5. **Оставлен без изменений:** `docs/10_DEVELOPMENT_RULES.md` (v1.7) — действующие инженерные правила, запреты и формат отчётов полностью актуальны и не противоречат результатам аудита.

---

## 21. План ближайших шагов до запуска (рекомендуемая последовательность)

1. **Этап G1 — Синхронизация контуров и БД (`P0-01`):**
   - Проверить состояние ветки `main` в GitHub и живой Neon PostgreSQL (`SELECT filename FROM schema_migrations ORDER BY filename`).
   - Опубликовать проверенный код и миграции `0018`–`0019` из AI Studio в GitHub и применить недостающие миграции в Neon (после бэкапа).
2. **Этап G2 — Исправление `P0`/`P1` дефектов кода (`P0-03`, `P1-01`, `P1-03`, `P1-06`):**
   - Доработать `pre-cutover-cleanup.service.ts` под таблицы `0015`–`0019` (с учётом триггеров и FK до `erp_master`).
   - Добавить `is_pre_cutover_test = FALSE` в `Stage 4C` (`reports.service.ts`, `obligations-entries.service.ts`, `payments-allocations.service.ts`).
   - Исправить ссылку `/pos/fiscal` в `ControlAnalyticsWidgets.tsx:296`, перевести предпросмотр корзины `PosTerminalPage.tsx` на точную копеечную арифметику и закрепить политику `pos_strict_fiscal_required`.
3. **Этап G3 — Изолированный live-PG и E2E-прогон (`P0-04`):**
   - Создать временную ветку Neon PostgreSQL (`0001`–`0019`).
   - Прогнать все `33` интеграционных тест-набора (`0 fail`) + сквозной E2E-сценарий (Закупка → Поступление → Склад → POS → Возврат → Финансы → Налоговый регистр → Пре-cutover очистка).
4. **Этап G4 — Налоговая настройка и подключение ККТ/ОФД (`P0-02`, `P0-05`):**
   - Ввести и утвердить с бухгалтером реальный профиль ИП, режимы/патенты/НДС и классификацию `1212`.
   - Подключить сертифицированный вендорный `FiscalAdapter` конкретной модели ККТ, пробить тестовые чеки на ФН/ОФД, отработать регламент `unknown_outcome`.
5. **Этап G5 — `Pre-Production Gate` → `День X`:**
   - Закрыть все 7 пунктов `Pre-Production Gate` (`docs/00_MASTER_PLAN.md §9.5`), выполнить 9-шаговый `День X` и переключить `erp_accounting_mode = 'erp_master'`.

---

## 22. Вопросы и решения, требуемые от владельца

1. **Синхронизация GitHub и Neon:** Какие именно миграции сейчас реально применены в боевой/рабочей Neon PostgreSQL (`0017`, `0018` или `0019`), и какой последний коммит опубликован в GitHub `main`?
2. **Режим запуска POS (ККТ на старте):** Планируется ли боевой запуск строго с подключённой ККТ (54-ФЗ), или допускается ограниченный внутренний/нефискальный пилот до подключения ККТ? Какую конкретно модель ККТ, ФН, драйвер и ОФД утверждаем?
3. **UX POS без открытой смены и скидки в кассе:** Нужно ли (а) оставить текущий отдельный экран открытия смены или показывать рабочее место кассира сразу с баннером; (б) добавить ручную скидку / переопределение цены (`sales.price_override`) в `PosTerminalPage.tsx` до запуска?
4. **Финансовая синхронизация (`Stage 4C`):** Приемлем ли на старте текущий режим явных кнопок/эндпоинтов синхронизации (`obligations/sync`, `entries/sync`) с регламентом закрытия дня, или нужно перевести `Stage 4C` на автоматический sync + авто-сторнирование до запуска?
5. **Налоговые данные ИП (`Stage 4B.0` / `4D.1`):** Когда будут готовы подтверждённые бухгалтером параметры ИП (СНО/совмещение, регион, патенты, НДС, классификация `1212`)? Нужен ли на старте автоинжест расходов на перепродажу (актуально для УСН «Доходы-Расходы»)?
6. **Стартовая себестоимость Дня X (`BR-023`/`BR-028`):** Для позиций без известной закупочной цены в День X оставляем строго `NULL` / `unknown` (рекомендуется для честности) или допускаем ручной ввод `estimated_opening` перед стартом?

---

## 23. Чек-лист подтверждения ограничений аудита

- [x] Программный код (`.ts`, `.tsx`, `package.json`, конфиги) **НЕ изменялся**.
- [x] Новые миграции **НЕ создавались** и **НЕ применялись**.
- [x] Данные PostgreSQL **НЕ изменялись** (все SQL-проверки выполнены строго внутри `BEGIN TRANSACTION READ ONLY` + `ROLLBACK`).
- [x] Очистка, сброс, удаление и пересоздание данных **НЕ выполнялись**.
- [x] Реальные продажи, возвраты, платежи и фискальные чеки **НЕ создавались**.
- [x] Запросы к CloudShop **НЕ выполнялись**.
- [x] Интеграционные тесты против рабочей БД (`33` файла) **НЕ запускались**.
- [x] Изменения в GitHub **НЕ публиковались**, синхронизация AI Studio ↔ GitHub **НЕ выполнялась**.
- [x] Переменные окружения и секреты **НЕ изменялись** и **НЕ выводились в открытом виде**.
- [x] Реализация `Stage 4D.2+` **НЕ начиналась**.
- [x] Замороженные файлы `docs/07_ANALYTICS.md` и `docs/ZZ_DEFERRED_CRITICAL_WORK_AFTER_LAUNCH.md` **НЕ изменялись**.

---

## 24. Итоговый вердикт для внешней проверки (ChatGPT)

- **Статус готовности к боевому запуску:** **`BLOCKED`** (`5` блокеров `P0`: `P0-01`..`P0-05`).
- **Оценка инженерного фундамента:** Ядро операционной ERP (`Stage 1`–`Stage 4D.1`) в коде AI Studio построено архитектурно чисто (`tsc --noEmit` = `0`, `59/59` pure-unit tests PASS, строгий BigInt на сервере, строгий fail-closed `Pre-Fiscal Validation Gate`, `BR-084` GET-only CloudShop, разделение `management` vs `tax`, честный `UnconfiguredVendorFiscalAdapter` без подделки чеков).
- **Главный фокус до запуска:** **НЕ** добавлять новый скоуп (`Stage 4D.2+`, `Stage 5`, Excel-прайсы), а последовательно закрыть `G1 → G2 → G3 → G4 → G5`: синхронизировать AI Studio/GitHub/Neon (`0001`–`0019`), починить `pre-cutover-cleanup` (`0015`–`0019`) и фильтр `is_pre_cutover_test` в `Stage 4C`, прогнать `33` интеграционных теста + сквозной E2E на изолированной ветке Neon, ввести реальные налоговые данные ИП, подключить вендорный драйвер ККТ/ОФД и выполнить контролируемый **День X**.
