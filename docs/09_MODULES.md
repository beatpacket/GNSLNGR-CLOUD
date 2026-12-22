# 09_MODULES.md — Модульная структура и границы ответственности GUNSLINGER ERP

**Проект:** GUNSLINGER CLOUD ERP  
**Версия:** 2.4 (актуализировано `2026-12-22` по факту полного закрытия `Stage 3D (3D.1–3D.6)` на живой Neon PostgreSQL 18.7: применена миграция `0013`, `71` базовая таблица, операционный закупочный контур `/api/purchases/*`, `/purchases`, `/suppliers`, `62/62 PASS`)  
**Дата создания:** 2026-12-18 (актуализировано `2026-12-22`)  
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
| 3 | **Catalog (Products & Dictionaries)** | Активен: Read-Only (`2A.2`) + Операционный CRUD (`Stage 3B.1–3B.3`, миграция `0011` применена) | `products.routes.ts`, `products.service.ts`, `products.repository.ts`, `products-operational.service.ts`, `catalog-dictionaries.routes.ts`, `catalog-dictionaries.service.ts`, `shared/catalog-stage3b.ts`, `shared/catalog-products-stage3b2.ts` | `ProductsPage.tsx` (`/products`: 4 вкладки), `catalog/CatalogDictionariesPanel.tsx`, `catalog/ProductCreateModal.tsx`, `catalog/ProductOperationalSections.tsx` | Чтение: `products.read`; запись/мутации: `products.write` (маскирование закупки/себестоимости без `purchases.read`/`finance.read`) |
| 4 | **Inventory & Warehouse Operations** | Активен: Read-Only (`2A.3`, `/api/inventory/*`) + Операционный склад (`Stage 3C`, `/api/warehouse/*`, миграция `0012`) | `inventory.routes.ts`, `inventory.service.ts`, `inventory.repository.ts`, `warehouse.routes.ts`, `warehouse-operations.service.ts`, `warehouse-operations.repository.ts`, `shared/warehouse-stage3c.ts` | `InventoryPage.tsx` (`/inventory`: 4 вкладки), `inventory/WarehouseDocumentsTab.tsx`, `inventory/WarehouseDocumentEditorModal.tsx`, `inventory/WarehouseDocumentDetailView.tsx`, `inventory/DiscrepancyReviewModal.tsx` | Чтение: `inventory.read`; запись: `inventory.write`; проведение/отмена: `documents.post` / `documents.cancel`; склады: `settings.write`; маскирование себестоимости без `purchases.read`/`finance.read` |
| 5 | **Documents Registry & Operations** | Активен, READ-ONLY (Stage 2A.4 + расширение `Stage 3C` и `Stage 3D` на `stock_transfer`, `inventory_count`, `purchase_order`) | `documents.routes.ts`, `documents.service.ts`, `documents.repository.ts` | `DocumentsPage.tsx` (`/documents`, `/sales`) | `documents.read` + по-типовые `sales.read` / `purchases.read` / `inventory.read` |
| 6 | **Counterparties (Customers & Suppliers)** | Покупатели: READ-ONLY (`2A.5`); Поставщики: READ-ONLY `/api/suppliers/*` (`2A.5`) + операционный CRUD `/api/purchases/suppliers*` (`Stage 3D`) | `customers.*`, `suppliers.*` (GET-only), `purchasing-suppliers.service.ts` | `CustomersPage.tsx` (`/customers`), `SuppliersPage.tsx` (`/suppliers`, операционная карточка и `product_suppliers`) | `customers.read` (покупатели), `purchases.read`/`purchases.write` (поставщики) |
| 7 | **Integrations & Data Quality** | Активен, READ-ONLY (Stage 2A.5) | `integrations.routes.ts`, `integrations.service.ts`, `integrations.repository.ts` | `IntegrationsPage.tsx` (`/integrations`) | `settings.read` |
| 8 | **CloudShop Read-Only Adapter & Normalizers** | Реализован (Stage 1, polling выключен) | `integrations/cloudshop/*` (`client.ts`, `ingest.service.ts`, `catalog-normalizer.service.ts`, `stock-normalizer.service.ts`, `document-normalizer.service.ts`) | Мониторинг через `/integrations` и `/` | Серверный фоновый контур (`cloudshop_sync_enabled = false`) |
| 9 | **Worker, Queue & Storage Infrastructure** | Реализован (Stage 1) | `worker.ts`, `infrastructure/queue/job-queue.ts`, `infrastructure/storage/*`, `infrastructure/database/*` | Мониторинг через `/integrations`, `/settings`, `/health/worker` | Серверный контур (`RUN_EMBEDDED_WORKER = false` в dev) |
| 10 | **Analytics Foundation & Stage 2B.4.1–2B.4.5, 2B.4.7** | Активен (backend/worker + единый UI `/analytics`) | `analytics.routes.ts`, `analytics.service.ts`, `analytics.repository.ts`, `analytics-stage2b42.service.ts`, `analytics-stage2b47.service.ts`, `analytics-stage2b42–2b47.repository.ts`, `demand-forecast-engine.ts`, `analytics-worker-jobs.ts`, `shared/analytics*.ts` | `AnalyticsPage.tsx` (`/analytics`, 11 вкладок + `ProductBreakdownDrawer`) | Чтение: `analytics.read` (`products.read` для истории роли); мутации: строго `owner` / `admin`; drill-down ссылки и `purchaseDocuments` фильтруются по RBAC |
| 11 | **Missed Demand (Stage 2B.4.6)** | Активен (backend + UI `/missed-demand`) | `missed-demand.routes.ts`, `missed-demand.service.ts`, `missed-demand.repository.ts`, `missed-demand-calculator.ts`, `shared/analytics-stage2b46.ts` | `MissedDemandPage.tsx` (`/missed-demand`), быстрая ссылка из `ProductsPage.tsx` | Чтение: `sales.read` или `analytics.read`; запись (D-09): `seller`, `manager`, `admin`, `owner` |
| 12 | **Operational Core, FIFO & Pre-Cutover (Stage 3A)** | Активен (миграции `0009`–`0010` применены на Neon, live-PG PASS) | `audit.repository.ts` (`writeAuditLogStrict`), `document-sequences.repository.ts`, `stock-reversal.service.ts`, `document-lifecycle.service.ts`, `fifo-cost.service.ts`, `pre-cutover-cleanup.service.ts` | Сервисный слой для Stage `3B`–`4C` (read-only роутеры Stage 2A не нарушены) | `25` прав в `shared/rbac.ts` (`*.write`, `*.post`, `*.cancel`, `settings.manage`) |
| 13 | **Purchasing & Operational Suppliers (Stage 3D)** | Активен (миграция `0013` применена на Neon, `62/62 PASS`) | `purchasing.routes.ts`, `purchasing-suppliers.service.ts`, `purchasing-orders.service.ts`, `purchasing-receipts.service.ts`, `purchase-expense-allocator.ts`, `shared/purchasing-stage3d.ts` | `PurchasesPage.tsx` (`/purchases`: 3 вкладки + карточки), `SuppliersPage.tsx` (`/suppliers`), `purchases/SupplierFormModal.tsx`, `purchases/PurchaseOrderFormModal.tsx`, `purchases/PurchaseReceiptFormModal.tsx` | Чтение: `purchases.read`; создание/правка/закрытие заказов: `purchases.write`; проведение/отмена поступлений: `documents.post`/`documents.cancel`; маскирование цен без `canViewCostPrices()` |

---

## 3. Владение таблицами PostgreSQL и доступ к данным

В живой БД PostgreSQL 18.7 (**Neon AWS Frankfurt `neondb`**) по факту применённых миграций **`0001`–`0013`** развёрнуты **`70` доменных и аналитических таблиц** (`45` Stage 1 + `10` Stage 2B.4 + `7` Stage 3A/3B + `4` Stage 3C + `4` Stage 3D) + служебная `schema_migrations` = **`71` базовая таблица**, **`1` представление (`v_documents_registry`)** и **`4` пользовательских триггера** (`3` защиты финализированных снимков `stock_snapshots*` + `trg_stock_movements_protect_immutable`). Ниже указано фактическое распределение владения и чтения:

| Модуль | Таблицы во владении (Read/Write по домену) | Таблицы только на чтение (Read-Only JOIN / агрегаты) |
|---|---|---|
| **Auth & RBAC** | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `user_sessions` | — |
| **System, Settings & Audit** | `system_settings`, `audit_logs` | Агрегатные `COUNT`/`SUM` по каталогу, складу, документам, `sync_runs`, `sync_cursors`, `cloudshop_*`, `product_images`, `media_files`, `background_jobs`, `worker_heartbeats` |
| **Catalog (Products & Dictionaries)** | `products`, `categories`, `brands`, `product_attributes`, `product_attribute_values`, `product_barcodes`, `product_price_history`, `audit_logs` *(операционный write-контур Stage 3B активен на живой БД после применения `0011`)* | `product_tags`, `product_tag_links`, `product_external_links`, `product_images`, `users` |
| **Inventory & Warehouse Operations** | `warehouses` (ERP-создание), `inventory_balances`, `stock_movements` (`source = 'erp'`), `purchase_receipts`/`purchase_receipt_items` (складское оприходование), `stock_adjustments`/`stock_adjustment_items`, `stock_transfers`/`stock_transfer_items`, `inventory_counts`/`inventory_count_items`, `inventory_cost_layers`, `inventory_cost_allocations`, `inventory_negative_stock_queue`, `inventory_discrepancies` (контролируемый разбор), `document_sequences`, `audit_logs` *(операционный write-контур Stage 3C активен на `/api/warehouse/*`; `/api/inventory/*` остаётся строго READ-ONLY)* | `stock_snapshots`, `stock_snapshot_warehouses`, `stock_snapshot_items`, `products`, `suppliers`, `users`, `v_documents_registry` |
| **Purchasing & Operational Suppliers (Stage 3D)** | `suppliers` (ERP CRUD, с блокировкой переименования обобщённого поставщика CloudShop), `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipts`, `purchase_receipt_items`, `purchase_receipt_expenses`, `inventory_cost_layers` (с `base_unit_cost` и `extra_unit_cost`), `inventory_negative_stock_queue` (погашение при приёмке), `inventory_discrepancies` (перепоставки и лишние товары `BR-027`), `product_price_history`, `products` (`last_purchase_price`, `last_cost`), `stock_movements`, `inventory_balances`, `document_sequences`, `audit_logs` *(операционный write-контур на `/api/purchases/*`; `/api/suppliers/*` остаётся строго READ-ONLY)* | `warehouses`, `returns`, `return_items`, `users`, `v_documents_registry` |
| **Documents Registry** | *(Строго чтение поверх профильных таблиц; запись идёт через профильные операционные модули Stage `3C`–`4A`)* | `v_documents_registry`, `sales`, `sale_items`, `purchase_orders`, `purchase_order_items`, `purchase_receipts`, `purchase_receipt_items`, `returns`, `return_items`, `stock_adjustments`, `stock_adjustment_items`, `stock_transfers`, `stock_transfer_items`, `inventory_counts`, `inventory_count_items`, `stock_movements`, `inventory_discrepancies`, `warehouses`, `customers`, `suppliers`, `products` |
| **Counterparties (Customers)** | *(В Stage 2A — только чтение; запись в Stage 1 шла через `CatalogNormalizer`; операционный write-контур в `Stage 4A`)* | `customers`, `customer_external_links`, `sales`, `sale_items`, `returns`, `return_items`, `warehouses`, `products` |
| **Counterparties (Suppliers Read-Only)** | *(Строго GET-only маршруты `/api/suppliers/*` сохранены для совместимости; операционный CRUD работает на `/api/purchases/suppliers*`)* | `suppliers`, `purchase_receipts`, `purchase_receipt_items`, `returns`, `return_items`, `warehouses` |
| **Integrations & Data Quality** | *(Строго чтение)* | `sync_runs`, `sync_cursors`, `cloudshop_raw_records`, `cloudshop_import_results`, `background_jobs`, `worker_heartbeats`, `product_images`, `media_files`, `system_settings`, `inventory_discrepancies`, `sales`, `purchase_receipts`, `suppliers` |
| **Worker & Queue** | `background_jobs`, `worker_heartbeats` | `system_settings` |
| **Analytics (2B.4.1–2B.4.5)** | `analytics_calc_runs`, `analytics_daily_product_metrics`, `analytics_daily_sales_metrics`, `analytics_excluded_documents`, `analytics_assortment_snapshots`, `analytics_basket_pairs`, `customer_metrics`, `analytics_demand_forecasts`, `analytics_forecast_model_overrides`, `analytics_recommendation_feedback`, `product_strategic_role_history`, `products.strategic_role` | `sales`, `sale_items`, `returns`, `return_items`, `stock_movements`, `inventory_balances`, `inventory_discrepancies`, `stock_snapshots`, `products`, `categories`, `product_tag_links`, `customers`, `system_settings`, `warehouses`, `users` |
| **Missed Demand (2B.4.6)** | `unmet_demand_entries`, `audit_logs` | `products`, `categories`, `warehouses`, `users`, `inventory_balances` |
| **Operational Core, FIFO & Pre-Cutover (Stage 3A)** | `document_sequences`, `inventory_cost_layers`, `inventory_cost_allocations`, `inventory_negative_stock_queue`, `stock_movements` (только `source = 'erp'`), `inventory_balances`, `purchase_orders`/`purchase_receipts`/`sales`/`returns`/`stock_adjustments`/`stock_transfers`/`inventory_counts` (жизненный цикл `source = 'erp'`), `audit_logs` | `system_settings`, `warehouses`, `products` |

> **Фактический статус таблиц и миграций (`2026-12-22`):**
> - В рабочей PostgreSQL 18.7 (**Neon AWS Frankfurt `neondb`**) применены все **13 миграций (`0001`–`0013`)**: `70` доменных/аналитических таблиц + `schema_migrations` = **`71` базовая таблица**, `1` представление (`v_documents_registry`, включая `stock_transfer`, `inventory_count` и `purchase_order`), `4` триггера (`3` защиты снимков + `trg_stock_movements_protect_immutable`), `25` прав RBAC сидированы.
> - Исходная Cloud SQL (`cloud_sql_production_database`, миграции `0001`–`0008`, `56` таблиц) оставлена нетронутой как холодная резервная копия.
> - Таблица `media_files` создана в миграциях, но имеет `0` строк (`cloudshop_mirror_images_enabled = false`, `3 908` ссылок в `product_images` со статусом `'pending'`).
> - Таблицы следующих этапов (`cash_registers`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_jobs`, `financial_accounts`, `financial_transactions`, `counterparty_settlements`, `online_orders`, `reservations`, `product_storefront`, `product_relations`) добавляются поэтапно миграциями `0014+` (`Stage 4A`–`5`).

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

### 4.3. Catalog (`/api/products` и `/api/catalog` — Stage 2A.2 + Stage 3B.1–3B.3)
- **Доступ:**
  - Чтение: `requireAuth` + `requirePermission('products.read')`.
  - Запись / мутации: `requireAuth` + `requirePermission('products.write')` + транзакционный `writeAuditLogStrict` (роли без `products.write` получают HTTP `403`, в UI скрываются/отключаются мутирующие действия).
- **Маршруты справочников (`/api/catalog`, Stage 3B.1):**
  - Бренды: `GET /api/catalog/brands`, `POST /api/catalog/brands`, `PATCH /api/catalog/brands/:id` (обновление и восстановление `{ isActive: true }`), `DELETE /api/catalog/brands/:id` (мягкое архивирование `is_active = false`).
  - Категории: `GET /api/catalog/categories`, `POST /api/catalog/categories`, `PATCH /api/catalog/categories/:id` (вкл. `{ isActive: true }`, защита от циклов дерева), `DELETE /api/catalog/categories/:id` (мягкое архивирование).
  - Типизированные характеристики (пустой конструктор без авто-выдумывания данных): `GET /api/catalog/attributes`, `POST /api/catalog/attributes`, `PATCH /api/catalog/attributes/:id` (вкл. `{ isActive: true }`), `DELETE /api/catalog/attributes/:id` (мягкое архивирование). Поддерживаются типы `string | number | boolean | enum`, привязка к категории и `isVariantAxis`.
- **Маршруты товаров (`/api/products`, Stage 2A.2 + Stage 3B.2):**
  - Чтение: `GET /api/products/filters`, `GET /api/products`, `GET /api/products/:id`, `GET /api/products/:id/profile` (операционный профиль: `productKind`, `parentProductId`, `brand`, `variantAttributes`, `erpManagedFields`, типизированные значения характеристик, родительская карточка и дочерние варианты; на БД с `0001`–`0008` до применения `0011` карточка `GET /api/products/:id` сохраняет полную работоспособность с graceful fallback).
  - Создание/редактирование/архив/восстановление: `POST /api/products` (`simple` / `parent_template`, `source = 'erp'`), `PATCH /api/products/:id` (авто-маркировка `erp_managed_fields` для защиты от Дня X), `DELETE /api/products/:id` (мягкое архивирование), `POST /api/products/:id/restore` (восстановление).
  - Варианты/модификации: `POST /api/products/:id/variants` (создание физического SKU-варианта `product_kind = 'variant'` под `parent_template` со своими SKU, штрихкодами, ценой и `variantAttributes`; `parent_template` не участвует в складских остатках/SKU).
  - Характеристики карточки: `PUT /api/products/:id/attributes` (атомарное сохранение типизированных значений `product_attribute_values` с серверной валидацией типов и опций, возвращает обновлённый `ProductOperationalProfile`).
  - Штрихкоды: `POST /api/products/:id/barcodes`, `PATCH /api/products/:id/barcodes/:barcodeId/primary`, `DELETE /api/products/:id/barcodes/:barcodeId`.
  - Цены и история цен: `POST /api/products/:id/prices` (обновление `retail` / `storefront` с обязательной записью в `product_price_history`, фиксацией автора и причины, обновлением `erp_managed_fields` и без перезаписи исторических продаж).
- **Ограничения и маскирование:** серверная пагинация `pageSize <= 100`; для ролей без `purchases.read`/`finance.read` (например `seller`) `canViewCostPrices()` маскирует `lastPurchasePrice`, `lastCost` и скрывает записи `purchase`/`cost` в `priceHistory`; CloudShop Outbound запрещён (`BR-084`).
- **UI (`/products`, Stage 3B.3):** верхние вкладки «Товары / Бренды / Категории / Характеристики» (`SegmentedTabs`, синхронизация `?tab=`), модалка создания товара (`ProductCreateModal`), панель справочников (`CatalogDictionariesPanel`), операционные секции карточки (`ProductOperationalSections`: редактирование, цены и история с причиной/автором, штрихкоды, типизированные характеристики, управление вариантами и навигация родитель ↔ вариант, inline-подтверждение архивации/восстановления без `window.confirm`).

### 4.4. Inventory (`/api/inventory` — строго GET-only, Stage 2A.3)
- **Доступ:** `requireAuth` + `requirePermission('inventory.read')`.
- **Маршруты:** `GET /api/inventory/summary`, `GET /api/inventory/balances`, `GET /api/inventory/balances/:id`, `GET /api/inventory/movements`, `GET /api/inventory/discrepancies`.
- **Ограничения и маскирование:** `stock_unknown` (`41` позиция) передаётся как `null`, никогда не `0`; `physical_qty` и `ledger_qty` разделены; `unitCost`/`costSource` маскируются через `canViewCostPrices()`; добавлены индикаторы `availableQty` и `negativeQueueQty`.

### 4.4b. Operational Warehouse (`/api/warehouse/*` — Stage 3C)
- **Доступ:** чтение `inventory.read`; создание/редактирование/копирование/отправка на проверку/разбор расхождений — `inventory.write`; проведение — `documents.post`; отмена со сторно — `documents.cancel`; создание склада — `settings.write`; все мутации выполняются в транзакции PostgreSQL с `writeAuditLogStrict`.
- **Маршруты:**
  - Справочники и подбор: `GET /api/warehouse/warehouses`, `POST /api/warehouse/warehouses`, `GET /api/warehouse/products/search` (исключает `parent_template`, возвращает живой остаток по складу, вкл. `stock_unknown`).
  - Складские документы (`purchase_receipt`, `stock_adjustment` / списание / оприходование / корректировка, `stock_transfer`, `inventory_count`): `GET /api/warehouse/documents`, `GET /api/warehouse/documents/:docType/:id`, `POST /api/warehouse/documents`, `PATCH /api/warehouse/documents/:docType/:id`, `POST /api/warehouse/documents/:docType/:id/copy`, `POST /api/warehouse/documents/:docType/:id/submit`, `POST /api/warehouse/documents/:docType/:id/return-draft`, `POST /api/warehouse/documents/:docType/:id/post`, `POST /api/warehouse/documents/:docType/:id/cancel`.
  - Инвентаризация: `POST /api/warehouse/inventory-counts/:id/populate` (заполнение остатками склада, сохраняя `stock_unknown` как `expectedQty = null`).
  - Расхождения: `PATCH /api/warehouse/discrepancies/:id/review` (переходы `open ↔ in_review → resolved | ignored` с обязательным комментарием и аудитом, без скрытого изменения остатков).
- **Бизнес-инварианты и маскирование:** запрет операций по `parent_template`; проверка `from_warehouse_id <> to_warehouse_id`; неблокирующий `BR-022` (HTTP `409 NEGATIVE_STOCK_CONFIRMATION_REQUIRED` с прогнозом минуса, повторный запрос с `confirmNegativeStock: true` проводит операцию, пишет `audit_logs` и пополняет `inventory_negative_stock_queue`); многослойный перенос FIFO-стоимости при перемещении; ранний `FOR UPDATE` контроль статуса (`409 INVALID_DOCUMENT_TRANSITION` при конкурентном двойном проведении); маскирование `unitCost`, `totalCost`, `costSource`, `totalAmount` и FIFO-слоёв при `!canViewCostPrices()`.
- **UI (`/inventory`, Stage 3C.2):** 4 вкладки («Остатки», «Документы склада», «Движения», «Расхождения» с URL-синхронизацией `?tab=` и `?docType=&docId=`), RBAC-кнопки быстрого создания 5 типов операций, `WarehouseDocumentEditorModal`, `WarehouseDocumentDetailView` (проведение, подтверждение `BR-022`, отмена со сторно, копирование, FIFO-слои/аллокации/очередь минуса и связанные движения) и `DiscrepancyReviewModal`.

### 4.5. Documents Registry (`/api/documents` — строго GET-only)
- **Доступ:** `requireAuth` + `requirePermission('documents.read')` + по-типовая серверная фильтрация (`sale` → `sales.read`, `purchase_receipt` / `purchase_order` → `purchases.read`, `return` → `sales.read`/`purchases.read` по `return_type`, `stock_adjustment` / `stock_transfer` / `inventory_count` → `inventory.read`).
- **Маршруты:** `GET /api/documents/summary?scope=all|sales|purchases`, `GET /api/documents`, `GET /api/documents/:docType/:id` (включая карточки `stock_transfer`, `inventory_count` и `purchase_order`).
- **Маскирование:** `totalCost`, `grossMargin`, `unitCost`, `costCompleteness` скрыты при `!canViewCostPrices()`; телефон/email покупателя скрыты без `customers.read`; складские движения/расхождения скрыты без `inventory.read`.

### 4.5b. Operational Purchasing & Suppliers (`/api/purchases/*` — Stage 3D)
- **Доступ:** чтение `purchases.read`; создание/редактирование/архивация поставщиков, `product_suppliers`, создание/правка/копирование/открытие/закрытие с недопоставкой/отмена заказов, создание/правка/копирование черновиков поступлений и предпросмотр `BR-029` — `purchases.write`; проведение поступления — `documents.post`; отмена проведённого поступления со сторно — `documents.cancel`; все мутации выполняются в транзакции PostgreSQL с `writeAuditLogStrict`.
- **Маршруты (24 эндпоинта):**
  - Поставщики и каталог поставщика: `POST /api/purchases/suppliers`, `GET /api/purchases/suppliers/:id/profile`, `PATCH /api/purchases/suppliers/:id`, `POST /api/purchases/suppliers/:id/archive`, `POST /api/purchases/suppliers/:id/restore`, `GET /api/purchases/suppliers/:id/products`, `PUT /api/purchases/suppliers/:id/products/:productId`, `DELETE /api/purchases/suppliers/:id/products/:productId`.
  - Заказы поставщикам: `GET /api/purchases/orders`, `POST /api/purchases/orders`, `GET /api/purchases/orders/:id`, `PATCH /api/purchases/orders/:id`, `POST /api/purchases/orders/:id/copy`, `POST /api/purchases/orders/:id/open`, `POST /api/purchases/orders/:id/close-short`, `POST /api/purchases/orders/:id/cancel`.
  - Поступления и `BR-029`: `GET /api/purchases/receipts`, `POST /api/purchases/receipts`, `GET /api/purchases/receipts/:id`, `PATCH /api/purchases/receipts/:id`, `POST /api/purchases/receipts/:id/copy`, `POST /api/purchases/receipts/:id/post`, `POST /api/purchases/receipts/:id/cancel`, `POST /api/purchases/expenses/preview`.
  - Аналитика закупок: `GET /api/purchases/analytics/overview` (KPI закупок, рейтинг надёжности поставщиков, динамика базовых, доп. расходов, полных FIFO и розничных цен).
- **Бизнес-инварианты и защита:** блокировка переименования обобщённого поставщика CloudShop (`409 GENERIC_SUPPLIER_NAME_PROTECTED`); заказы поставщикам никогда не создают `stock_movements` и FIFO-слои; поступления по заказу и напрямую (`BR-024`); перепоставка или лишний товар требуют подтверждения (`409 OVER_DELIVERY_CONFIRMATION_REQUIRED`) с записью в `inventory_discrepancies` (`BR-027`); точная BigInt-аллокация доп. расходов (`BR-029`, `by_value` по умолчанию + `by_quantity`/`manual`), разделение `supplier_payable_amount` и `third_party_expenses_amount`; защита от отмены поступления при уже потреблённом FIFO-слое (`409 COST_LAYER_ALREADY_CONSUMED`); маскирование сумм/цен при `!canViewCostPrices()`.
- **UI (`/purchases` и `/suppliers`):** `PurchasesPage.tsx` (вкладки «Заказы поставщикам», «Поступления», «Аналитика закупок», детальные карточки, модалки создания/редактирования с live-расчётом `BR-029`, inline-подтверждение перепоставки и причины отмены/закрытия), `SuppliersPage.tsx` (CRUD/архив/восстановление, KPI надёжности, вкладка `product_suppliers`, история заказов, операций и закупочных цен).

### 4.6. Counterparties (`/api/customers` и `/api/suppliers` — строго GET-only)
- **Покупатели (`/api/customers`):**
  - Доступ: `requireAuth` + `requirePermission('customers.read')`.
  - Маршруты: `GET /api/customers/summary`, `GET /api/customers`, `GET /api/customers/:id`.
  - Правила: обезличенные продажи (`customer_id IS NULL`) учитываются только в сводной метрике `anonymousSalesCount`, фиктивные карточки не создаются, объединение дублей не выполняется; `phone`/`email` защищены `canViewCustomerContacts()`, история продаж — `sales.read`, себестоимость не отдаётся.
- **Поставщики (`/api/suppliers`):**
  - Доступ: `requireAuth` + `requirePermission('purchases.read')`.
  - Маршруты: `GET /api/suppliers/summary`, `GET /api/suppliers`, `GET /api/suppliers/:id` (строго GET-only сохранены для обратной совместимости; операционный CRUD размещён под `/api/purchases/suppliers*`).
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

## 7. Что ещё НЕ реализовано (граница текущего состояния, синхронизировано с `docs/00_MASTER_PLAN.md v2.5`)

По состоянию на `2026-12-22` в UI на заглушке `ModulePlaceholderPage` остаётся **только раздел `/finance`**. На живой Neon PostgreSQL 18.7 полностью развёрнуты (`0001`–`0013`, `71` базовая таблица) и подтверждены тестами (`62/62 PASS`) **Stage 3A** (операционное ядро, FIFO, `BR-022`, сторно, пре-cutover очистка), **Stage 3B** (операционный каталог `/products` и справочники `/api/catalog/*`), **Stage 3C** (операционный склад `/inventory` и `/api/warehouse/*`, перемещения, инвентаризации, разбор расхождений) и **Stage 3D** (операционный закупочный контур `/purchases`, `/suppliers`, `/api/purchases/*`, заказы поставщикам, поступления, `BR-027`, `BR-029`). Разделы `/documents`, `/sales`, `/customers`, `/integrations` продолжают работать в read-only режиме Stage 2A (с расширением `/documents` на `stock_transfer`, `inventory_count` и `purchase_order`). Регулярный polling CloudShop **отменён** (`cloudshop_sync_enabled = false`).

Операционные модули, запланированные к последовательной реализации (миграции `0014+`):

1. **Stage 4A — Продажи, возвраты и покупатели (СЛЕДУЮЩИЙ):** CRUD покупателей, собственные продажи (`sales`, `source = 'erp'`) и возвраты покупателей (`returns`) со списанием/восстановлением FIFO-слоёв и сквозным отражением в аналитике.
2. **Stage 4B — Производственная касса POS-1:** единый `/api/v1/pos/*` (Web POS + готовность Windows POS), `cash_registers`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_jobs`, `PaymentTerminalAdapter` и `FiscalAdapter`.
3. **Stage 4C — Операционные финансы (`/finance`):** денежные счета, платежи, ДДС, взаиморасчёты с контрагентами (включая обязательства поставщикам и перевозчикам из Stage 3D), управленческий P&L, налоговые параметры (`BR-057`).
4. **День X — Пре-cutover очистка и однократный финальный переход:** выполнение предпереходной очистки тестовых ERP-данных с `dry-run`, однократная инкрементальная догрузка CloudShop `17.12.2026 → День X`, финальный снимок `transition_cutover` (без повторного наложения исторических движений), отчёт сверки, переключение в `erp_accounting_mode = 'erp_master'` и полное отключение CloudShop.
5. **Stage 5 — Интернет-магазин (`/api/v1/storefront/*`) и расширенная аналитика:** витринный слой `product_storefront`, онлайн-заказы (`online_orders`), атомарные онлайн-резервы (`reservations`), обработчик зеркалирования фото (`product_images` → `media_files`), граф техсовместимости `product_relations` и расширенная аналитика.
