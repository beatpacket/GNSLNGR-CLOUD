# 09_MODULES.md — Модульная структура и границы ответственности GUNSLINGER ERP

**Проект:** GUNSLINGER CLOUD ERP  
**Версия:** 1.9 (актуализировано `2026-12-20` по факту живой сверки PostgreSQL и согласования архитектуры Stage 3+, `docs/00_MASTER_PLAN.md v2.1`)  
**Дата создания:** 2026-12-18 (актуализировано `2026-12-20`)  
**Роль документа:** технический и доменный справочник **фактически реализованных** модулей монолита (ответственность, границы, владение таблицами PostgreSQL, публичные HTTP/сервисные контракты, правила RBAC/маскирования, зависимости и асинхронные задачи).  
**Не дублирует:** функциональную карту экранов и пользовательских сценариев (`docs/03-functional-map.md`) и общую архитектуру PaaS (`docs/04-architecture.md`).

---

## 1. Принципы модульной декомпозиции

1. **Модульный монолит без микросервисов:** backend (`backend/src`), frontend (`frontend/src`) и общие типы/контракты (`shared/`) живут в одном репозитории и собираются единым `package.json`.
2. **Слоистость внутри каждого backend-модуля:**
   - `api/routes/*.routes.ts` — HTTP-маршрутизация, валидация query/body через Zod (`shared/contracts.ts`), аутентификация (`requireAuth`) и проверка разрешений (`requirePermission`).
   - `services/*.service.ts` — бизнес-правила, серверное маскирование чувствительных полей по RBAC, обработка ошибок (`AppError`), инъекция зависимостей для unit-тестирования.
   - `repositories/*.repository.ts` — параметризованные SQL-запросы к PostgreSQL (Drizzle ORM + `pg` Pool), без бизнес-логики и без доверия к невалидированному вводу.
3. **Запрет циклических зависимостей и прямолинейный поток данных:** маршруты вызывают только сервисы; сервисы могут переиспользовать чистые хелперы смежных модулей (`canViewCostPrices`, `resolveCloudShopOverviewMeta`, `resolveWorkerOverviewMode`, `AppError`), но не модифицируют таблицы чужих доменов.
4. **Строгий READ-ONLY барьер для Stage 2A:** все операционные модули Stage 2A (`products`, `inventory`, `documents`, `customers`, `suppliers`, `integrations`) предоставляют исключительно `HTTP GET` маршруты и SQL `SELECT`, не изменяют БД и не выполняют HTTP-запросов к CloudShop.

---

## 2. Реестр фактически реализованных модулей

| № | Модуль | Статус | Backend-реализация | Frontend-реализация | Базовое право (`shared/rbac.ts`) |
|---|---|---|---|---|---|
| 1 | **Auth & RBAC** | Активен (Stage 1) | `auth.routes.ts`, `auth.middleware.ts`, `auth.service.ts`, `auth.repository.ts`, `security/*` | `AuthContext.tsx`, `AuthPage.tsx` | Публичный login/bootstrap + `requireAuth` |
| 2 | **System, Settings & Audit** | Активен (Stage 1 + 2A.1) | `health.routes.ts`, `system.routes.ts`, `system.service.ts`, `system.repository.ts`, `audit.repository.ts` | `HomePage.tsx`, `SettingsPage.tsx`, `EmployeesPage.tsx` | `requireAuth`, `settings.read`/`write`, `employees.read`, `audit.read` |
| 3 | **Catalog (Products)** | Активен, READ-ONLY (Stage 2A.2) | `products.routes.ts`, `products.service.ts`, `products.repository.ts` | `ProductsPage.tsx` (`/products`) | `products.read` |
| 4 | **Inventory & Stock Operations** | Активен, READ-ONLY (Stage 2A.3) | `inventory.routes.ts`, `inventory.service.ts`, `inventory.repository.ts` | `InventoryPage.tsx` (`/inventory`) | `inventory.read` |
| 5 | **Documents Registry & Operations** | Активен, READ-ONLY (Stage 2A.4) | `documents.routes.ts`, `documents.service.ts`, `documents.repository.ts` | `DocumentsPage.tsx` (`/documents`, `/sales`, `/purchases`) | `documents.read` + по-типовые `sales.read` / `purchases.read` / `inventory.read` |
| 6 | **Counterparties (Customers & Suppliers)** | Активен, READ-ONLY (Stage 2A.5) | `customers.routes.ts`, `customers.service.ts`, `customers.repository.ts`, `suppliers.routes.ts`, `suppliers.service.ts`, `suppliers.repository.ts` | `CustomersPage.tsx` (`/customers`), `SuppliersPage.tsx` (`/suppliers`) | `customers.read` (покупатели), `purchases.read` (поставщики) |
| 7 | **Integrations & Data Quality** | Активен, READ-ONLY (Stage 2A.5) | `integrations.routes.ts`, `integrations.service.ts`, `integrations.repository.ts` | `IntegrationsPage.tsx` (`/integrations`) | `settings.read` |
| 8 | **CloudShop Read-Only Adapter & Normalizers** | Реализован (Stage 1, polling выключен) | `integrations/cloudshop/*` (`client.ts`, `ingest.service.ts`, `catalog-normalizer.service.ts`, `stock-normalizer.service.ts`, `document-normalizer.service.ts`) | Мониторинг через `/integrations` и `/` | Серверный фоновый контур (`cloudshop_sync_enabled = false`) |
| 9 | **Worker, Queue & Storage Infrastructure** | Реализован (Stage 1) | `worker.ts`, `infrastructure/queue/job-queue.ts`, `infrastructure/storage/*`, `infrastructure/database/*` | Мониторинг через `/integrations`, `/settings`, `/health/worker` | Серверный контур (`RUN_EMBEDDED_WORKER = false` в dev) |
| 10 | **Analytics Foundation & Stage 2B.4.1–2B.4.5, 2B.4.7** | Активен (backend/worker + единый UI `/analytics`) | `analytics.routes.ts`, `analytics.service.ts`, `analytics.repository.ts`, `analytics-stage2b42.service.ts`, `analytics-stage2b47.service.ts`, `analytics-stage2b42–2b47.repository.ts`, `demand-forecast-engine.ts`, `analytics-worker-jobs.ts`, `shared/analytics*.ts` | `AnalyticsPage.tsx` (`/analytics`, 11 вкладок + `ProductBreakdownDrawer`) | Чтение: `analytics.read` (`products.read` для истории роли); мутации: строго `owner` / `admin`; drill-down ссылки и `purchaseDocuments` фильтруются по RBAC |
| 11 | **Missed Demand (Stage 2B.4.6)** | Активен (backend + UI `/missed-demand`) | `missed-demand.routes.ts`, `missed-demand.service.ts`, `missed-demand.repository.ts`, `missed-demand-calculator.ts`, `shared/analytics-stage2b46.ts` | `MissedDemandPage.tsx` (`/missed-demand`), быстрая ссылка из `ProductsPage.tsx` | Чтение: `sales.read` или `analytics.read`; запись (D-09): `seller`, `manager`, `admin`, `owner` |

---

## 3. Владение таблицами PostgreSQL и доступ к данным

В живой БД PostgreSQL по факту применённых миграций **`0001`–`0008`** развёрнуты **`55` доменных и аналитических таблиц** (`45` Stage 1 + `10` Stage 2B.4) + служебная `schema_migrations` = **`56` базовых таблиц**, **`1` представление (`v_documents_registry`)** и **`3` пользовательских триггера защиты снимков** (`trg_stock_snapshots_protect_finalized`, `trg_stock_snapshot_warehouses_protect_finalized`, `trg_stock_snapshot_items_protect_finalized`; в `information_schema.triggers` они представлены `9` строками по событиям `UPDATE`/`DELETE`/`TRUNCATE`). Ниже указано фактическое распределение владения и чтения:

| Модуль | Таблицы во владении (Read/Write по домену) | Таблицы только на чтение (Read-Only JOIN / агрегаты) |
|---|---|---|
| **Auth & RBAC** | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions` | — |
| **System, Settings & Audit** | `system_settings`, `audit_logs` | Агрегатные `COUNT`/`SUM` по каталогу, складу, документам, `sync_runs`, `sync_cursors`, `cloudshop_*`, `product_images`, `media_files`, `background_jobs`, `worker_heartbeats` |
| **Catalog (Products)** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `CatalogNormalizer`; операционный write-контур в `Stage 3B`)* | `products`, `categories`, `product_tags`, `product_tag_links`, `product_barcodes`, `product_external_links`, `product_images`, `product_price_history` |
| **Inventory** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `StockNormalizer` и `reconcileLedgerAndMovements`; операционный write-контур в `Stage 3A`/`3C`)* | `warehouses`, `inventory_balances`, `stock_movements`, `stock_snapshots`, `stock_snapshot_warehouses`, `stock_snapshot_items`, `inventory_discrepancies`, `products`, `v_documents_registry` |
| **Documents Registry** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `DocumentNormalizer`; операционный write-контур в `Stage 3A`/`3C`/`3D`/`4A`)* | `v_documents_registry`, `sales`, `sale_items`, `purchase_receipts`, `purchase_receipt_items`, `returns`, `return_items`, `stock_adjustments`, `stock_adjustment_items`, `stock_movements`, `inventory_discrepancies`, `warehouses`, `customers`, `suppliers`, `products` |
| **Counterparties (Customers)** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `CatalogNormalizer`; операционный write-контур в `Stage 3B`)* | `customers`, `customer_external_links`, `sales`, `sale_items`, `returns`, `return_items`, `warehouses`, `products` |
| **Counterparties (Suppliers)** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `DocumentNormalizer`; операционный write-контур в `Stage 3B`/`3D`)* | `suppliers`, `purchase_receipts`, `purchase_receipt_items`, `returns`, `return_items`, `warehouses` |
| **Integrations & Data Quality** | *(Строго чтение)* | `sync_runs`, `sync_cursors`, `cloudshop_raw_records`, `cloudshop_import_results`, `background_jobs`, `worker_heartbeats`, `product_images`, `media_files`, `system_settings`, `inventory_discrepancies`, `sales`, `purchase_receipts`, `suppliers` |
| **Worker & Queue** | `background_jobs`, `worker_heartbeats` | `system_settings` |
| **Analytics (2B.4.1–2B.4.5)** | `analytics_calc_runs`, `analytics_daily_product_metrics`, `analytics_daily_sales_metrics`, `analytics_excluded_documents`, `analytics_assortment_snapshots`, `analytics_basket_pairs`, `customer_metrics`, `analytics_demand_forecasts`, `analytics_forecast_model_overrides`, `analytics_recommendation_feedback`, `product_strategic_role_history`, `products.strategic_role` | `sales`, `sale_items`, `returns`, `return_items`, `stock_movements`, `inventory_balances`, `inventory_discrepancies`, `stock_snapshots`, `products`, `categories`, `product_tag_links`, `customers`, `system_settings`, `warehouses`, `users` |
| **Missed Demand (2B.4.6)** | `unmet_demand_entries`, `audit_logs` | `products`, `categories`, `warehouses`, `users`, `inventory_balances` |

> **Фактический статус таблиц в миграциях `0001`–`0008` (проверено в живой PostgreSQL `2026-12-20`):**
> - Таблица `media_files` создана в миграциях, но имеет `0` строк (`cloudshop_mirror_images_enabled = false`, `3 908` ссылок в `product_images` со статусом `'pending'`).
> - Таблицы целевых операционных контуров (`document_sequences`, `inventory_cost_layers`, `inventory_cost_layer_allocations`, `inventory_negative_cost_queue`, `inventory_cost_settlements`, `brands`, `product_attributes`, `product_attribute_values`, `stock_transfers*`, `inventory_counts*`, `purchase_orders*`, `cash_registers`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_jobs`, `financial_accounts`, `financial_transactions`, `counterparty_settlements`, `online_orders`, `reservations`, `product_storefront`) **ЕЩЁ НЕ СОЗДАНЫ в миграциях** и будут добавляться поэтапно миграциями `0009+` (см. `docs/05-database.md` разд. 9).

---

## 4. Публичные HTTP API контракты и правила RBAC / маскирования

Все защищённые API-маршруты требуют действительной сессии (`requireAuth`). Ошибки возвращаются в едином конверте `ApiErrorEnvelope` (`{ error: { code, message, details?, requestId? } }`).

### 4.1. Auth & Health
- `GET /health/live`, `GET /health/ready`, `GET /health/worker` — пробы жизнеспособности и состояния очереди/БД (без авторизации, без раскрытия секретов).
- `GET /api/auth/bootstrap-status`, `POST /api/auth/bootstrap-admin`, `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/sessions/revoke-all`, `GET /api/auth/me`.

### 4.2. System, Settings & Audit (`/api/system`)
- `GET /api/system/overview` (`requireAuth`) — живая сводка состояния БД, воркера, CloudShop и счётчиков разделов; секции `catalog`, `inventory`, `documents`, `customersCount`, `suppliersCount` фильтруются на сервере по `req.authUser.permissions` (недоступные секции возвращаются как `null`).
- `GET /api/system/settings` (`settings.read`), `PATCH /api/system/settings/:key` (`settings.write`, аудит в `audit_logs`).
- `GET /api/system/employees` (`employees.read`), `GET /api/system/audit` (`audit.read`), `GET /api/system/jobs` (`settings.read`), `POST /api/system/jobs/test` (`settings.write`).

### 4.3. Catalog (`/api/products` — строго GET-only)
- **Доступ:** `requireAuth` + `requirePermission('products.read')`.
- **Маршруты:** `GET /api/products/filters`, `GET /api/products`, `GET /api/products/:id`.
- **Ограничения и маскирование:** серверная пагинация `pageSize <= 100`; для ролей без `purchases.read`/`finance.read` (например `seller`) `canViewCostPrices()` маскирует `lastPurchasePrice`, `lastCost` и скрывает записи `purchase`/`cost` в `priceHistory`.

### 4.4. Inventory (`/api/inventory` — строго GET-only)
- **Доступ:** `requireAuth` + `requirePermission('inventory.read')`.
- **Маршруты:** `GET /api/inventory/summary`, `GET /api/inventory/balances`, `GET /api/inventory/balances/:id`, `GET /api/inventory/movements`, `GET /api/inventory/discrepancies`.
- **Ограничения и маскирование:** `stock_unknown` (`41` позиция) передаётся как `null`, никогда не `0`; `physical_qty` и `ledger_qty` разделены; `unitCost`/`costSource` маскируются через `canViewCostPrices()`.

### 4.5. Documents Registry (`/api/documents` — строго GET-only)
- **Доступ:** `requireAuth` + `requirePermission('documents.read')` + по-типовая серверная фильтрация (`sale` → `sales.read`, `purchase_receipt` → `purchases.read`, `return` → `sales.read`/`purchases.read` по `return_type`, `stock_adjustment` → `inventory.read`).
- **Маршруты:** `GET /api/documents/summary?scope=all|sales|purchases`, `GET /api/documents`, `GET /api/documents/:docType/:id`.
- **Маскирование:** `totalCost`, `grossMargin`, `unitCost`, `costCompleteness` скрыты при `!canViewCostPrices()`; телефон/email покупателя скрыты без `customers.read`; складские движения/расхождения скрыты без `inventory.read`.

### 4.6. Counterparties (`/api/customers` и `/api/suppliers` — строго GET-only)
- **Покупатели (`/api/customers`):**
  - Доступ: `requireAuth` + `requirePermission('customers.read')`.
  - Маршруты: `GET /api/customers/summary`, `GET /api/customers`, `GET /api/customers/:id`.
  - Правила: обезличенные продажи (`customer_id IS NULL`) учитываются только в сводной метрике `anonymousSalesCount`, фиктивные карточки не создаются, объединение дублей не выполняется; `phone`/`email` защищены `canViewCustomerContacts()`, история продаж — `sales.read`, себестоимость не отдаётся.
- **Поставщики (`/api/suppliers`):**
  - Доступ: `requireAuth` + `requirePermission('purchases.read')`.
  - Маршруты: `GET /api/suppliers/summary`, `GET /api/suppliers`, `GET /api/suppliers/:id`.
  - Правила: обобщённый поставщик CloudShop (`external_id = '5d29ab510bd70c0fae06f8ec'` / имя «Поставщик») явно помечается флагом `isGenericSourceSupplier: true` и честным пояснением в `limitations`; суммы закупок и сортировка по `receipts_total` контролируются через `canViewCostPrices()`.

### 4.7. Integrations & Data Quality (`/api/integrations` — строго GET-only)
- **Доступ:** `requireAuth` + `requirePermission('settings.read')` (закрыт для `seller`, `warehouse`, `finance`).
- **Маршруты:** `GET /api/integrations/overview`, `GET /api/integrations/sync-runs`, `GET /api/integrations/import-results`, `GET /api/integrations/jobs`.
- **Правила:** токен `CLOUDSHOP_API_TOKEN` никогда не возвращается (`tokenConfigured: boolean`); чётко разделены статус подключения (`historical_readonly` vs `sync_enabled`), историческая загрузка, нормализация (`processed`/`warning`/`skipped_unchanged`/`failed`), воркер (`external_idle` при `RUN_EMBEDDED_WORKER=false` не является ошибкой), зеркалирование фото (`3 908 pending`, `media_files = 0`) и складские расхождения (`inventory_discrepancies = 1 161`).

### 4.8. Analytics Foundation (`/api/analytics` — Stage 2B.4.1)
- **Чтение (`requireAuth` + `analytics.read`):** `GET /api/analytics/runs`, `GET /api/analytics/exclusions`.
- **Мутации (`requireAuth` + явная проверка роли `owner`/`admin`, CSRF для cookie-запросов, запись в `audit_logs`):**
  - `POST /api/analytics/recalculate` → HTTP `202` (создание `queued` версии `analytics_calc_runs` + идемпотентная постановка `analytics.rebuild_daily` в `background_jobs` по `dedup_key`);
  - `POST /api/analytics/exclusions` → HTTP `201` (неразрушающее исключение `stock_movement` / `document_item` / `document` с проверкой существования цели);
  - `PATCH /api/analytics/exclusions/:id/revoke` → HTTP `200` (мягкий отзыв `is_active = false`, `revoked_at`, `revoked_by_user_id`).

### 4.9. Sales, Assortment & Basket Analytics (Stage 2B.4.2)
- **Чтение (`requireAuth` + `analytics.read`):**
  - `GET /api/analytics/sales/summary` (`from`, `to`, `warehouseId`, `channel`, `comparePrevious`) — общие итоги включая услуги (Вариант А) + раздельная расшифровка `assortmentEligibleNetRevenue` / `excludedAssortmentNetRevenue`;
  - `GET /api/analytics/sales/timeseries` (`bucket: day|week|month|year`);
  - `GET /api/analytics/assortment` (`abc`, `xyz`, `demandPattern`, `demandSegment`, `strategicRole`, `categoryId`, `search`, `includeExcluded`, `includeArchived`, пагинация `<= 100`) — матрица ABC×XYZ, распределение Syntetos–Boylan, вклад длинного хвоста и `suggested_strategic_role`;
  - `GET /api/analytics/basket/summary`, `GET /api/analytics/basket/pairs` (`anchorProductId`, `anchorCategoryId`, `preset=jager`, `minCoChecks`, `minLift`, `companionOos: true|false|unknown`, `hideLowSupport`) — строго `stat_bought_together` с явным дисклеймером о несовпадении с технической совместимостью.
- **История ролей (`requireAuth` + `products.read`):** `GET /api/products/:id/strategic-role/history`.
- **Мутации (`requireAuth` + `owner`/`admin`, CSRF, `audit_logs`):**
  - `POST /api/analytics/assortment/recalculate` → HTTP `202` (`analytics.rebuild_assortment`, `metric_family = 'abc_xyz'`);
  - `POST /api/analytics/basket/recalculate` → HTTP `202` (`analytics.rebuild_basket`, `metric_family = 'product_relations'`);
  - `PATCH /api/products/:id/strategic-role` → HTTP `200` (обновление `products.strategic_role` + запись в `product_strategic_role_history` + `audit_logs` + синхронизация в опубликованный снимок).

---

## 5. Межмодульные зависимости и сквозная навигация

### 5.1. Зависимости backend-сервисов
- `system.service.ts` ← экспортирует чистые резолверы (`resolveCloudShopOverviewMeta`, `resolveWorkerOverviewMode`, `parseBooleanSetting`, `parseStringSetting`), переиспользуемые в `integrations.service.ts`.
- `products.service.ts` ← экспортирует `canViewCostPrices(permissions)`, переиспользуемый в `inventory.service.ts`, `documents.service.ts` и `suppliers.service.ts`.
- `auth.service.ts` ← экспортирует `AppError`, используемый всеми сервисами и централизованно преобразуемый в `error-handler.ts`.
- `integrations/cloudshop/*` ← вызывается только из `worker.ts` / CLI-скриптов (ни один HTTP-маршрут Stage 2A не импортирует CloudShop-клиент).

### 5.2. Сквозные переходы UI (все учитывают RBAC)
- `/` (`HomePage`) → все доступные разделы (`/products`, `/inventory`, `/documents`, `/sales`, `/purchases`, `/customers`, `/suppliers`, `/analytics`, `/missed-demand`, `/integrations`, `/employees`, `/settings`).
- `/analytics` → 11 вкладок с сохранением `?tab=`, общая карточка-шторка `ProductBreakdownDrawer` и сквозной drill-down в `/products?product=<id>`, `/inventory?productId=<id>`, `/documents?productId=<id>` (плюс учёт прав `customers.read`, `purchases.read`/`finance.read`, `settings.read`).
- `/inventory` → `/products?product=<id>` (карточка товара), фильтр `?productId=<id>` и `/documents?type=<docType>&id=<docId>` (документ-основание движения/расхождения).
- `/documents` (`/sales`, `/purchases`) → `/products?product=<id>`, фильтр `?productId=<id>`, `/inventory` (баланс/движения), `/customers?customer=<id>` (при наличии `customers.read`), `/suppliers?supplier=<id>` (при наличии `purchases.read`), связанные возвраты/продажи.
- `/customers` → `/documents?type=sale|return&id=<id>` и `/products?product=<id>`.
- `/suppliers` → `/documents?type=purchase_receipt|return&id=<id>`.
- `/integrations` → `/inventory` (переход к складским расхождениям без смешивания их с ошибками импорта).

---

## 6. Асинхронные задачи (`background_jobs`) и контур воркера

Обработка задач выполняется отдельным процессом `backend/src/worker.ts` (или встроенно при `RUN_EMBEDDED_WORKER=true`) с использованием `FOR UPDATE SKIP LOCKED`, дедупликацией по `dedup_key`, политикой повторов и heartbeat в `worker_heartbeats`.

| Тип задачи (`job_type`) | Модуль-исполнитель | Назначение | Фактический статус (Stage 1) |
|---|---|---|---|
| `cloudshop.ingest.initial_catalog` | `cloudshop/ingest.service.ts` | Первичная READ-ONLY загрузка складов, категорий, тегов и активных товаров | Выполнена (`1`) |
| `cloudshop.ingest.customers` | `cloudshop/ingest.service.ts` | Первичная READ-ONLY загрузка покупателей | Выполнена (`1`) |
| `cloudshop.ingest.documents_backfill_step` | `cloudshop/ingest.service.ts` | Пошаговая загрузка 5 потоков исторических документов (окна ≤ 31 дня) | Выполнены (`78`) |
| `cloudshop.normalize.master_data` | `cloudshop/catalog-normalizer.service.ts` | Нормализация складов, категорий, тегов, товаров и покупателей | Выполнены (`21`) |
| `cloudshop.normalize.stock_snapshot` | `cloudshop/stock-normalizer.service.ts` | Фиксация базового снимка `initial_cloudshop` | Выполнена (`1`) |
| `cloudshop.normalize.stock_incremental` | `cloudshop/stock-normalizer.service.ts` | Инкрементальное обновление остатков и движений | Выполнены (`20`) |
| `cloudshop.normalize.reconcile_ledger` | `cloudshop/document-normalizer.service.ts` | Транзакционная сверка цепочек движений и балансов под advisory lock `'reconcile_ledger'` | Выполнена (`1`, Gate 1A) |
| `system.noop` | `worker.ts` | Диагностическая проверка прохождения очереди | Доступна по `POST /api/system/jobs/test` |
| `analytics.rebuild_daily` | `services/analytics-worker-jobs.ts` | Транзакционная пересборка версионированных дневных витрин (`calc_run_id`, `Europe/Samara`, исключения, атомарная публикация) | Активна (Stage 2B.4.1, `2` полных прогона `PASS`) |
| `analytics.rebuild_assortment` | `services/analytics-worker-jobs.ts` | Пересборка снимков ABC/XYZ/Syntetos–Boylan (Stage 2B.4.2), полного контура `stock_health`/OOS/`ADS_oos`/`DOC`/`MOS`/`turnover_days`/оценки склада (Stage 2B.4.3) и двухконтурной маржи/GMROI (Stage 2B.4.4) (`metric_family = 'abc_xyz'`, 90 колонок) | Активна (Stage 2B.4.2–2B.4.4, `4 008` SKU / `3 886` активных, `PASS`) |
| `analytics.rebuild_basket` | `services/analytics-worker-jobs.ts` | Расчёт направленных пар совместных покупок `stat_bought_together` без `#7274` и услуг (`metric_family = 'product_relations'`) | Активна (Stage 2B.4.2, `11 754` пар, `PASS`) |
| `analytics.rebuild_rfm` | `services/analytics-worker-jobs.ts` | Версионированный расчёт RFM-метрик по идентифицированным необъединённым покупателям (`customer_metrics`, Профиль A, D-06, режим `partial_history`) | Активна (Stage 2B.4.4, `824` профиля, `PASS`) |
| `analytics.rebuild_forecasts` | `services/analytics-worker-jobs.ts` | Версионированное прогнозирование спроса (`store`/`category`/`product`, `AddHW`/`SBA`/`TSB`/`MA3`/`s1_policy`/`Naive`, `Markov Bootstrap`), сценарный ROP `7/14/30` дн. и 7-пунктовые рекомендации (`metric_family = 'stock_forecast'`) | Активна (Stage 2B.4.5, `12 150` строк, `PASS`) |

### Контур Stage 2B.4.3 (`stock_health`, OOS, оборачиваемость)
- **Файлы:** `shared/analytics-stage2b43.ts`, `backend/src/services/stock-health-classifier.ts` (чистые функции без БД: `aggregateMultiWarehouseBalances`, `computeOosAndCoverageMetrics`, `classifyStockHealth` по каноническому 8-шаговому порядку и 7 статусам BR-066), `backend/src/repositories/analytics-stage2b43.repository.ts` (`loadStockHealthConfig`, `reconstructDailyStockMetrics`, `sanitizeHealthReasonDetails`, `queryInventoryHealthOverviewAndList`).
- **HTTP API:** `GET /api/analytics/inventory-health` (`requireAuth`, `requirePermission('analytics.read')`).
- **Строгое маскирование закупочных цен:** `canViewInventoryCostPrices(permissions)` требует `purchases.read` или `finance.read` (одного `analytics.read` недостаточно). При отсутствии права скрываются `stockValuePurchase`, `stockValuePurchaseSource`, `totalKnownPurchaseValue`, значения закупки по статусам и `unitPurchasePrice` внутри `healthReasonDetails`; сортировка по `stockValuePurchase` переключается на `stockValueRetail`.

### Контур Stage 2B.4.4 (двухконтурная маржа, экономика запасов/GMROI, RFM)
- **Файлы:** `shared/analytics-stage2b44.ts`, `backend/src/services/margin-rfm-calculator.ts` (чистые функции `computeDualContourMargin` и `classifyRfmCustomer`), `backend/src/repositories/analytics-stage2b44.repository.ts` (`loadMarginConfig`, `loadRfmConfig`, `loadDualMarginInputsForWindow`, `rebuildRfmMetricsForRun`, `queryMarginReport`, `queryInventoryEconomicsReport`, `queryRfmSummaryFromRun`, `queryRfmCustomersList`), `backend/src/services/analytics-stage2b42.service.ts` (`getAnalyticsMargin`, `getAnalyticsInventoryEconomics`, `getAnalyticsRfmSummary`, `getAnalyticsRfmCustomers`, `requestRfmRecalculation`).
- **HTTP API (5 маршрутов):** `GET /api/analytics/margin` (`analytics.read`), `GET /api/analytics/inventory-economics` (`analytics.read`), `GET /api/analytics/rfm/summary` (`analytics.read`, без ПДн), `GET /api/analytics/rfm/customers` (`analytics.read` **+** `customers.read`), `POST /api/analytics/rfm/recalculate` (`owner`/`admin`, CSRF, `audit_logs`, worker `analytics.rebuild_rfm`).
- **RBAC и ограничения:** все поля себестоимости, COGS, валовой прибыли, маржи, наценки, GMROI, `overlapValidation` и закупочной оценки склада строго маскируются при отсутствии `purchases.read` или `finance.read`. Оба контура маржи (`factual` и `estimated_not_accounting`) строго разделены и содержат явный дисклеймер; RFM всегда отдаёт баннер `partial_history` с фактической долей идентифицированной выручки (`4,20%` gross / `4,31%` net) и сверкой `diffGrossRub = 0,00 ₽`.

### Контур Stage 2B.4.5 (прогнозирование спроса, сценарный ROP, рекомендации)
- **Файлы:** `shared/analytics-stage2b45.ts`, `backend/src/services/demand-forecast-engine.ts` (чистый детерминированный движок без БД: `AddHW`, `SBA`, `TSB`, `MA3`, `s1_policy`, `Naive`, `mulberry32` + `markov_bootstrap_v1`, rolling-origin backtesting `WAPE`/`MASE`/`Bias%`/`Pinball` без `MAPE`, сценарный ROP `7/14/30` дн. с приоритетом блокировок целостности данных и 7-пунктовая карточка рекомендаций), `backend/src/repositories/analytics-stage2b45.repository.ts`, расширение `analytics-worker-jobs.ts` (`analytics.rebuild_forecasts`) и `analytics-stage2b42.service.ts`.
- **HTTP API (6 маршрутов):** `GET /api/analytics/forecasts` (`analytics.read`), `PATCH /api/analytics/forecasts/model-override` (`owner`/`admin`, CSRF, append-only + `audit_logs`), `POST /api/analytics/forecasts/recalculate` (`owner`/`admin`, CSRF, `audit_logs`), `GET /api/analytics/recommendations` (`analytics.read`, маскирование закупочной стоимости и маржи без `purchases.read`/`finance.read`), `GET /api/analytics/recommendations/feedback` (`analytics.read`), `POST /api/analytics/recommendations/:id/feedback` (`owner`/`admin`, CSRF, append-only + `audit_logs`).
- **Ограничения:** все сроки поставки `7/14/30` дн. помечены `assumed_lead_time = true` (`OnOrder = 0`, `moq = null`, `packMultiple = null`); `S0` не получает выдуманного прогноза (`NULL`); `protect_long_tail` защищает стратегические роли от автовывода; автоматические закупки и списания отсутствуют.

### Контур Stage 2B.4.6 (Упущенный спрос, принцип D-09)
- **Файлы:** `shared/analytics-stage2b46.ts`, `shared/rbac.ts` (секция `missed-demand` под `sales.read`), `backend/src/services/missed-demand-calculator.ts` (`computeUnmetDemandMetrics`, `buildStockContext`, `computeLineEstimatedLostRevenue`), `backend/src/repositories/missed-demand.repository.ts`, `backend/src/services/missed-demand.service.ts`, `backend/src/api/routes/missed-demand.routes.ts`, `frontend/src/pages/MissedDemandPage.tsx` и кнопка быстрого перехода в `frontend/src/pages/ProductsPage.tsx`.
- **HTTP API (3 маршрута):**
  - `POST /api/missed-demand` (`requireAuth` + `seller`/`manager`/`admin`/`owner`, CSRF, `audit_logs` `missed_demand.entry_created`) — принимает даже пустое тело `{}` (`0` обязательных ручных полей по D-09), автозаполняет `created_by_user_id`, `created_at`, активный `warehouse_id`, `channel = 'retail_store'` и `category_id` по товару;
  - `GET /api/missed-demand` (`requireAuth` + `sales.read` | `analytics.read`) — фильтруемый журнал с живыми остатками из `inventory_balances` (`unknown` остаётся `NULL`);
  - `GET /api/missed-demand/summary` (`requireAuth` + `sales.read` | `analytics.read`) — `UnmetRequestsCount`, `AnalogAcceptanceRate` (в знаменателе только `accepted` + `rejected`), `EstimatedLostRevenue` (исключает `accepted`, не подменяет неизвестную цену нулём, отмечен как оценка отдельно от `NetRevenue` и P&L) и топ-позиции с текущим остатком.

### Контур Stage 2B.4.7 (Единый аналитический интерфейс `/analytics`, «Методика и достоверность» и сквозной drill-down)
- **Backend-файлы:** `shared/analytics-stage2b47.ts`, `backend/src/repositories/analytics-stage2b47.repository.ts`, `backend/src/services/analytics-stage2b47.service.ts`, маршруты в `backend/src/api/routes/analytics.routes.ts`, а также поддержка фильтра `productId` в `inventory.repository.ts`/`inventory.service.ts` и `documents.repository.ts`/`documents.service.ts`.
- **Frontend-файлы:** `frontend/src/pages/AnalyticsPage.tsx` и модульные вкладки `frontend/src/pages/analytics/*` (`OverviewTab.tsx`, `SalesTab.tsx`, `AssortmentTab.tsx`, `DemandBasketTab.tsx`, `InventoryHealthTab.tsx`, `MarginTab.tsx`, `EconomicsRfmTab.tsx`, `ForecastsTab.tsx`, `RecommendationsTab.tsx`, `MissedDemandAnalyticsTab.tsx`, `MethodologyTab.tsx`, `ProductBreakdownDrawer.tsx`, `analyticsFormatters.ts`), а также обработка URL-параметров drill-down в `InventoryPage.tsx`, `DocumentsPage.tsx` и `ProductsPage.tsx`.
- **HTTP API (3 новых аналитических маршрута + 2 фильтра Stage 2A):**
  - `GET /api/analytics/reconciliation?includeExcluded=true|false` (`requireAuth` + `analytics.read`) — 6 живых сверок CloudShop ↔ ERP (`doc_coverage`, `sales_header_vs_lines`, `daily_metrics_vs_primary`, `inventory_physical_vs_ledger`, `customers_identified_vs_total`, `anomaly_2019_07_23`) с полями `expectedValue`, `actualValue`, `delta`, `lastCheckedAt`, статусом `not_checked` и аудит-переключателем, плюс **8 обязательных аналитических инвариантов (§13.2)** (`inv_revenue_exact`, `inv_timezone_samara`, `inv_no_null_to_zero`, `inv_anomaly_2019_07_23`, `inv_customers_partition`, `inv_zero_denominator_and_s0`, `inv_reproducibility`, `inv_rbac_masking`);
  - `GET /api/analytics/methodology-status` (`requireAuth` + `analytics.read`) — 5 уровней достоверности UI, покомпонентная матрица полноты НСИ (`M-15` без интегрального балла), именованные исключения ассортимента (Вариант А, «Ремонт»), 5 опубликованных прогонов `analytics_calc_runs`, сводка бэктеста без MAPE и 10 ограничений истории;
  - `GET /api/analytics/products/:id/breakdown` (`requireAuth` + `analytics.read`) — полная 360°-раскладка по SKU для шторки `ProductBreakdownDrawer` с серверным RBAC-маскированием закупки/маржи (`costVisible`) и RBAC-управляемыми ссылками drill-down в `/products`, `/inventory`, `/sales`, `/purchases`, `/documents`, `/missed-demand` (`purchaseDocuments = null` без права просмотра закупок);
  - `GET /api/documents?productId=<uuid>` и `GET /api/inventory/balances?productId=<uuid>` — сквозная фильтрация первичных документов и складских остатков по SKU;
  - **Вкладки `/analytics`:** компактный график динамики чистой выручки за 18 мес. (`OverviewTab`, вычисление конца периода через `getBucketEndDate`), диагностический баннер `BR-067` (`AssortmentTab`), разделённые подписи «Факт / Расчёт / Сценарий» (`RecommendationsTab`) и RBAC-кнопки перехода в первичку (`OverviewTab`, `SalesTab`, `MarginTab`, `RecommendationsTab`, `ProductBreakdownDrawer`).
  - **Финальная ремедиация и стабилизация (`2026-12-19`):** согласован единый периметр строк `sale_items.line_total` между проверкой №5 (`customers_identified_vs_total`), инвариантом №5 (`inv_customers_partition`) и RFM (`303 152 310,52 ₽` без `#7274` / `303 153 075,52 ₽` в аудите; дельта `#20095 = +0,08 ₽` выводится явно); закрыты RBAC-проверки drill-down и явный вывод ошибок API; в инфраструктуре БД/сессий (`pool.ts`, `auth.service.ts`, `error-handler.ts`, `logger.ts`, `api.ts`) добавлены дедупликация параллельной валидации сессии (single-flight), устойчивые таймауты/retry при пробуждении Cloud SQL, редактирование параметров в логах Drizzle, безопасный `503 DATABASE_UNAVAILABLE` (`Retry-After: 2`) и 1 автоматический retry идемпотентных `GET`-запросов на клиенте.

---

## 7. Что ещё НЕ реализовано (граница текущего состояния, синхронизировано с `docs/00_MASTER_PLAN.md v2.1`)

По состоянию на `2026-12-20` в UI на заглушке `ModulePlaceholderPage` остаётся **только раздел `/finance`**; все остальные разделы Stage 2A–2B.4 работают в read-only режиме (кроме аналитических мутаций и фиксации упущенного спроса). Регулярный polling CloudShop **отменён** (`cloudshop_sync_enabled = false`).

Операционные модули, запланированные к последовательной реализации (миграции `0009+`):

1. **Stage 3A — Операционное ядро:** единый жизненный цикл и нумерация документов (`document_sequences`), строго транзакционный `writeAuditLogStrict`, сторно-фикс `stock_movements` (`is_reversal`/`reversal_of_movement_id`), движок партионного FIFO (`inventory_cost_layers*`, `BR-028`), предупредительная политика отрицательных остатков (`BR-022`), механизм безопасной предпереходной очистки тестовых ERP-данных, CI/ESLint-контроль запрета Outbound CloudShop (`BR-084`).
2. **Stage 3B — Операционный каталог, цены и контрагенты:** CRUD/копирование/архив товаров, `brands`, типизированные характеристики, родительские карточки и модификации (`product_kind`/`parent_product_id`), управление розничными ценами и `product_price_history`, защита `erp_managed_fields`, CRUD поставщиков и покупателей.
3. **Stage 3C — Операционный склад:** собственные документы поступлений, перемещений, списаний, корректировок и инвентаризаций; стартовые FIFO-слои; аналитика отрицательных остатков.
4. **Stage 3D — Закупки и поставщики:** заказы поставщикам (`purchase_orders*`), частичные поставки, распределение доп. затрат на FIFO-слои (`BR-029`), возвраты поставщикам.
5. **Stage 4A — Продажи, возвраты и производственная касса POS-1:** собственные продажи и возвраты, единый `/api/v1/pos/*` (Web POS + готовность Windows POS), `cash_registers`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_jobs`, `PaymentTerminalAdapter` и `FiscalAdapter`.
6. **Stage 4B — Операционные финансы (`/finance`):** денежные счета, платежи, ДДС, взаиморасчёты с контрагентами, управленческий P&L, налоговые параметры.
7. **Stage 4C + День X — RBAC/Администрирование и однократный финальный переход:** управление ролями и правами, предпереходная очистка тестовых ERP-данных с `dry-run`, однократная инкрементальная догрузка CloudShop `17.12.2026 → День X`, финальный снимок `transition_cutover` (без повторного наложения исторических движений), отчёт сверки, переключение в `erp_accounting_mode = 'erp_master'` и отключение CloudShop.
8. **Stage 5 — Интернет-магазин (`/api/v1/storefront/*`) и расширенная аналитика:** витринный слой `product_storefront`, онлайн-заказы (`online_orders`), атомарные онлайн-резервы (`reservations`), обработчик зеркалирования фото (`product_images` → `media_files`), расширенная аналитика и прогнозирование.
