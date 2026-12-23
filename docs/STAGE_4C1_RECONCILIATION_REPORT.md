# GUNSLINGER ERP — Отчёт сверки проекта Stage 4C.1
## Project Reconciliation, Documentation Update & Integration Sanity Check

---

## 1. Дата и время аудита

- **Дата:** `2026-12-23`
- **Временная метка контрольного снимка:** `2026-12-23T07:37:00-08:00` (обновление документации по итогам сверки `main` от `2026-12-23T15:07:22Z`)
- **Характер этапа:** контролируемая сверка проекта, синхронизация документации (`docs/00`–`06`, `09`, `10`), безопасный аудит интеграционных связей и техническая проверка (`typecheck`, `build`, тесты, READ-ONLY HTTP-пробы). **Новые функциональные модули, миграции и изменения бизнес-логики не вносились.**

---

## 2. Проверенная ветка и SHA GitHub

- **Репозиторий:** `beatpacket/GNSLNGR-CLOUD`
- **Ветка:** `main`
- **Проверенный SHA `HEAD` (до внесения правок документации Stage 4C.1):** `2aaa64daa1fc0a69cc3751ce95c6060a8c7b8623`
- **Коммит `HEAD`:** `"feat(db): add fail-closed Neon CLI guard and schema error handling"` (`2026-12-23T15:07:22Z`)
- **Статус публикации текущих правок документации (`docs/00`–`06`, `09`, `10`, `STAGE_4C1_RECONCILIATION_REPORT.md`):** каталог `.git` отсутствует внутри контейнера AI Studio — изменения сохранены в рабочем дереве проекта и готовы к синхронизации в `beatpacket/GNSLNGR-CLOUD` (`main`) через панель GitHub интеграции AI Studio. Новый SHA коммита будет создан после синхронизации.

---

## 3. Состояние Neon PostgreSQL

Проверка живой БД выполнена безопасными read-only запросами владельца в Neon SQL Editor и read-only HTTP-пробами работающего сервера `server.ts`:

| Параметр | Фактическое значение |
|---|---|
| `db_name` | `neondb` |
| `db_user` | `neondb_owner` |
| `GET /health/live` | `200 OK` (`status: "ok"`) |
| `GET /health/ready` | `200 OK` (`status: "ready"`, `database.connected: true`) |
| `GET /health/worker` | `200 OK` (`status: "offline"`, `activeWorkers: 0`, `queue.completed: 127`, `failed: 0`) |
| `GET /api/auth/bootstrap-status` | `200 OK` (`requiresSetup: false`) |
| Применено миграций (`schema_migrations`) | **`17`** (`0001`–`0017`) |
| Последняя миграция (`latest_migration`) | `0017_stage4c_financial_management.sql` |
| Доменных и аналитических таблиц | **`94`** |
| Всего базовых таблиц (с `schema_migrations`) | **`95`** |
| Представления (`VIEW`) | **`1`** (`v_documents_registry`, включая `'stock_transfer'`, `'inventory_count'`, `'purchase_order'`, `'payment'`) |
| Пользовательских триггеров | **`13`** (`3` защиты снимков `0002` + `1` в `0009` + `4` в `0015` + `2` в `0016` + `3` в `0017`) |
| Последовательности `Stage 4C` (`finance_sequences_ready`) | `true` (`payment` = `PM`, `financial_obligation` = `OB`) |
| Исторические товары (`products_count`) | **`6 574`** (не затронуты) |
| Исторические продажи (`sales_count`) | **`26 697`** (не затронуты) |

**Изоляция секретов:** переменные `NEON_DATABASE_URL` и `NEON_MIGRATION_URL` инжектируются платформой только в управляемый процесс `server.ts` и недоступны в shell-окружении `run_command`. Поэтому live-PG тесты в контейнере честно помечаются `SKIP` без подмены результата.

---

## 4. Состояние миграций `0015`–`0017`

### 4.1. Миграция `0015_stage4b0_tax_config_ffd_prefiscal.sql` (Stage 4B.0 — Контур Н.1)
- **Статус в Neon:** **ПРИМЕНЕНА** (`stage4b0_tables_created = 10`).
- **Созданы 10 таблиц:** `taxpayer_profiles`, `tax_regimes`, `tax_regime_versions`, `tax_vat_profiles`, `tax_activity_types`, `tax_patents`, `tax_regime_assignments`, `product_tax_attributes`, `ffd_reference_registry`, `pre_fiscal_validation_logs`.
- **Триггеры (`4`):** неизменяемость исторических `tax_regime_versions`, запрет пересечения периодов `tax_vat_profiles` (`ERRCODE '23P01'`), неизменяемость `ffd_reference_registry`, append-only защита `pre_fiscal_validation_logs`.
- **Сиды в Neon:** `tax_regimes = 8`, `tax_regime_versions = 9`, `ffd_entries = 41`.
- **Ключевые инварианты:** в `product_tax_attributes` отсутствует `DEFAULT 1` для тега `1212` и отсутствует колонка `1214`; разделены теги `1055` и `1062`.
- **Фиктивные данные:** отсутствуют (`0` фиктивных профилей ИП `taxpayer_profiles`).
- **Паритет Drizzle ↔ SQL:** `10 / 10` таблиц в `backend/src/db/schema/taxes.ts`.

### 4.2. Миграция `0016_stage4b_pos_kkt_fiscalization.sql` (Stage 4B — Контур М)
- **Статус в Neon:** **ПРИМЕНЕНА** (`stage4b_tables = 8`).
- **Созданы 8 таблиц:** `cash_registers`, `kkt_registrations`, `cash_shifts`, `cash_shift_operations`, `pos_payment_transactions`, `fiscal_receipts`, `fiscal_attempts`, `fiscal_jobs`.
- **Триггеры (`2`):** `trg_fiscal_receipts_protect_immutable` (защита фискализированных `tax_snapshot_json`, `applied_sno_tag_1055`, ФН/ФД/ФПД) и `trg_fiscal_attempts_no_delete` (append-only защита попыток).
- **Частичные уникальные индексы (`4`):** `uq_cash_shifts_single_open_per_register`, `uq_kkt_registrations_single_active_per_register`, `uq_fiscal_receipts_single_fiscalized_per_doc`, `uq_fiscal_attempts_single_unresolved`.
- **Аддитивные FK и системные флаги:** `sales.cash_shift_id`, `returns.cash_shift_id`, `tax_regime_assignments.cash_register_id`; `pos_web_enabled`, `pos_windows_enabled`, `pos_strict_fiscal_required`.
- **Фиктивные данные:** отсутствуют (`0` фиктивных касс, ККТ, смен и чеков).
- **Паритет Drizzle ↔ SQL:** `8 / 8` таблиц в `backend/src/db/schema/pos.ts`.

### 4.3. Миграция `0017_stage4c_financial_management.sql` (Stage 4C — Контур Ж)
- **Статус в Neon:** **ПРИМЕНЕНА** (`stage4c_tables = 6`).
- **Созданы 6 таблиц:** `financial_accounts`, `financial_categories`, `financial_obligations`, `payments`, `payment_allocations`, `financial_entries` (строгий `CHECK (accounting_scope = 'management')`).
- **Триггеры (`3`):** `trg_payments_protect_immutable`, `trg_payment_allocations_no_delete`, `trg_financial_entries_immutable`.
- **Индексы и представления:** `uq_payments_pos_tx_active`, `uq_payment_allocations_active_pair`, `uq_financial_obligations_source_doc_type_active`, `uq_financial_entries_source_doc_type_non_reversal`; представление `v_documents_registry` расширено на `'payment'`.
- **Сиды и последовательности:** `financial_categories = 14` (системные статьи), `finance_sequences_ready = true` (`payment = 'PM'`, `financial_obligation = 'OB'`).
- **Фиктивные данные:** отсутствуют (`0` фиктивных счетов, платежей и остатков).
- **Паритет Drizzle ↔ SQL:** `6 / 6` таблиц в `backend/src/db/schema/finance.ts`.

---

## 5. Состояние RBAC

| Показатель | Подтверждено в коде (`shared/rbac.ts`) | Подтверждено в Neon (`neondb`) |
|---|---|---|
| Всего прав (`PERMISSION_CODES` / `SYSTEM_PERMISSIONS`) | **`42`** | **`42`** (`permissions_total = 42`) |
| Системных ролей (`SYSTEM_ROLES`) | **`6`** (`owner: 42`, `admin: 42`, `manager: 29`, `seller: 11`, `warehouse: 9`, `finance: 15`) | `owner_permissions = 42` |
| Права POS, Finance, Tax у `owner` | Все выданы | `owner_has_pos_finance_tax = true` |
| Новые права `0015`–`0017` | `tax.*` (`+5`), `pos.*` (`+5`), `finance.*` (`+4`) — итого `+14` к `28` из `0014` | Применены без дублей |

- **Серверная защита маршрутов:** каждый endpoint в `pos.routes.ts` (`25`), `finance.routes.ts` (`30`) и `taxes.routes.ts` (`26`) защищён `requireAuth` и `requirePermission`.
- **HTTP-проверка неавторизованного доступа:** запросы без сессии к `/api/v1/pos/context`, `/api/v1/pos/fiscal/receipts`, `/api/finance/overview`, `/api/finance/accounts`, `/api/taxes/overview`, `/api/taxes/profile` возвращают **`401 Unauthorized`**.
- **Безопасная внутренняя делегация:** при вызове фискализации от имени `seller` сервис `fiscalizeDocumentService` (`fiscal-orchestrator.service.ts:397`) безопасно пробрасывает внутреннее право `'tax.read'` для запуска Pre-Fiscal Validation без расширения прав самой роли `seller`.
- **Защита от физического удаления проведённых документов:** в `pos.routes.ts`, `finance.routes.ts`, `taxes.routes.ts`, `sales.routes.ts` и `returns.routes.ts` отсутствуют `DELETE`-маршруты (во всём backend всего `6` `.delete` маршрутов — только справочники каталога, штрихкоды, карточка товара и связь поставщик-товар).
- **Идемпотентность seed:** повторные прогоны RBAC-сида не создают дубликатов.

---

## 6. Состояние POS (`/pos`, `/pos/admin`)

- **Статус:** **`PASS WITH LIMITATIONS`**
- **UI и доступность:** `Owner` подтвердил открытие `/pos` и `/pos/admin`; live-сервер возвращает `GET /pos` → `200`, `GET /pos/admin` → `200`; `4` вкладки (`Кассир`, `Операции и возвраты`, `Смены`, `Админка ККТ`).
- **Соответствие UI ↔ API:** **`25 / 25`** маршрутов `/api/v1/pos/*` совпадают, сломанных ссылок нет.
- **Отображение состояния ККТ и отсутствие драйвера:** честно используется `UnconfiguredVendorFiscalAdapter` (возвращает `failed_before_dispatch` / `KKT_ADAPTER_NOT_CONFIGURED`); фиктивные чеки, ФД/ФПД и регистрации ККТ не создаются.
- **Ограничения:** нет live-PG прогона `tests/stage4b-pos-kkt.test.ts` на Neon; не подключён сертифицированный драйвер реальной модели ККТ/ОФД; нет E2E-прогона реальной смены и чеков через браузер.

---

## 7. Состояние Finance (`/finance`)

- **Статус:** **`PASS WITH LIMITATIONS`**
- **UI и доступность:** `Owner` подтвердил открытие `/finance`; live-сервер возвращает `GET /finance` → `200`; все **`7` вкладок** на месте (`Обзор`, `Счета и кассы`, `Платежи`, `ДДС`, `Взаиморасчёты`, `Управленческий P&L`, `Статьи`), заглушка `ModulePlaceholderPage` полностью удалена.
- **Соответствие UI ↔ API:** **`30 / 30`** маршрутов `/api/finance/*` совпадают, `DELETE`-маршрутов нет.
- **Честность пустых данных и изоляция учёта:** `0` фиктивных счетов, платежей и остатков; строгий `CHECK (accounting_scope = 'management')` отделяет управленческий контур от налогового (`Stage 4D`, `BR-057`); неизвестная FIFO-себестоимость остаётся `NULL` (`BR-058`) и маскируется без `canViewCostPrices()`.
- **Ограничения:** нет live-PG прогона `tests/stage4c-finance.test.ts` на Neon; синхронизация с операционными документами `3D`/`4A`/`4B` выполняется явными endpoint-вызовами (`obligations/sync`, `entries/sync`, read-only `pos-bridge`), а отмена документа после синхронизации не сторнирует synced-записи автоматически.

---

## 8. Состояние Taxes (`/taxes`)

- **Статус:** **`PASS WITH LIMITATIONS`**
- **UI и доступность:** `Owner` подтвердил открытие `/taxes`; live-сервер возвращает `GET /taxes` → `200`; все **`6` вкладок** на месте (`Обзор`, `Режимы и НДС`, `Деятельность и патенты`, `Товары 1212`, `Справочник ФФД`, `Pre-Fiscal Gate`).
- **Соответствие UI ↔ API:** **`26 / 26`** маршрутов `/api/taxes/*` совпадают, сломанных ссылок нет.
- **Честность профиля ИП и Pre-Fiscal Gate:** в Neon `8` налоговых режимов, `9` версий, `41` запись ФФД и `0` фиктивных строк `taxpayer_profiles`; fail-closed `Pre-Fiscal Validation Gate` (15 проверок) корректно различает `BLOCKED` / `NEEDS_REVIEW` / `PASS`, при незаполненном профиле возвращает `BLOCKED` без права обхода.
- **Ограничения:** нет live-PG прогона `tests/stage4b0-tax-config.test.ts` на Neon; реальный профиль ИП, назначения и классификация `1212` ещё не внесены и не подтверждены специалистом; минорный устаревший текст-подсказка в `frontend/src/pages/TaxesPage.tsx:508` (не влияет на логику).

---

## 9. Результаты тестов и сборочных проверок

### 9.1. Статический контроль и сборка
| Проверка | Результат |
|---|---|
| TypeScript typecheck (`tsc --noEmit` / `lint_applet`) | **`PASS`** (`0` ошибок) |
| Production build (`npm run build` / `compile_applet`) | **`PASS`** (`0` ошибок) |
| READ-ONLY HTTP probes (`http://127.0.0.1:3000`) | **`PASS`** (`/health/*` `200`, SPA `/pos`, `/pos/admin`, `/finance`, `/taxes` `200`, unauth API `401`) |

### 9.2. Автоматические тестовые наборы (`npx tsx --test --test-reporter=tap`)
| № | Тестовый набор | Pass | Fail | Skipped | Статус |
|---|---|---:|---:|---:|---|
| 1 | `tests/stage3d-purchasing.test.ts` | 3 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 2 | `tests/stage4a1-foundation.test.ts` | 2 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 3 | `tests/stage4a2-customers.test.ts` | 1 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 4 | `tests/stage4a3-sales.test.ts` | 2 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 5 | `tests/stage4a4-returns.test.ts` | 2 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 6 | `tests/stage4b0-tax-config.test.ts` | 24 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 7 | `tests/stage4b-pos-kkt.test.ts` | 21 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 8 | `tests/stage4c-finance.test.ts` | 15 | 0 | 1 | `PASS WITH LIMITATIONS` |
| 9 | `tests/auth-security.test.ts` | 4 | 0 | 0 | `PASS` |
| 10 | `tests/cloudshop-outbound-guard.test.ts` | 4 | 0 | 0 | `PASS` |
| 11 | `tests/system-overview.test.ts` | 7 | 0 | 0 | `PASS` |
| 12 | `tests/config-and-ssl.test.ts` | 6 | 0 | 0 | `PASS` |
| — | **ИТОГО (12 наборов)** | **`91`** | **`0`** | **`8`** | **`PASS WITH LIMITATIONS`** |

**Точная причина всех 8 `SKIP`:** интеграционные live-PG блоки внутри указанных 8 тестовых файлов корректно пропускаются, потому что секреты Neon (`NEON_DATABASE_URL`, `NEON_MIGRATION_URL`) проброшены платформой только в управляемый процесс `server.ts` и не передаются в shell-среду `run_command`.

---

## 10. Результаты сквозной проверки интеграционных связей (A–F)

| Направление | Статус реализации | Сервисы и таблицы | Авто vs ручной вызов | Риск двойной записи / Идемпотентность / Аудит | Ключевые ограничения |
|---|---|---|---|---|---|
| **A. Продажи → POS → фискальная оркестрация** | Реализовано | `posCheckoutSaleService` (`pos-operations.service.ts`) → `createSaleDraftService` + `postSaleService` (`sales`, `sale_items`, `stock_movements`, `inventory_balances`, `inventory_cost_*`) → `pos_payment_transactions` → `fiscalizeDocumentService` (`fiscal-orchestrator.service.ts`) → `pre_fiscal_validation_logs`, `fiscal_receipts`, `fiscal_attempts`, `fiscal_jobs` | **Автоматически** внутри POS checkout; для обычных продаж через `/sales` — **явный вызов** `POST /api/v1/pos/fiscal/dispatch` | Низкий риск дубля: детерминированные ключи (`pos-sale:*`, `pos-pay:*`, `pos-fiscal-sale:*`), `ON CONFLICT DO NOTHING`, `uq_fiscal_receipts_single_fiscalized_per_doc`, `uq_fiscal_attempts_single_unresolved`, `409 BLIND_RETRY_FORBIDDEN`, `writeAuditLogStrict` | Проведение продажи и запись `cashShiftId`/оплаты идут в разных TX (смягчено идемпотентностью); реальный драйвер ККТ отсутствует (`UnconfiguredVendorFiscalAdapter`) |
| **B. Продажи / Закупки → финансовые обязательства и записи** | Реализовано частично (**явная синхронизация**) | `obligations-entries.service.ts`, `reports.service.ts` (`financial_obligations`, `financial_entries`, `payments`, `payment_allocations`) | **НЕ автоматически.** В `sales-operational.service.ts`, `purchasing-receipts.service.ts`, `pos-operations.service.ts` нет автохуков в Stage 4C. Нужны явные вызовы: `POST /api/finance/obligations/sync`, `POST /api/finance/entries/sync` и read-only мост `GET /api/finance/pos-bridge` | Защищено уникальными индексами (`uq_financial_obligations_source_doc_type_active`, `uq_financial_entries_source_doc_type_non_reversal`, `uq_payments_pos_tx_active`). В `getManagementProfitLossService` выручка/возвраты/FIFO COGS читаются **напрямую из `sales` и `returns`**, поэтому `entries/sync` не вызывает двойной счёт в P&L. `postPaymentInTx` пишет комиссии и расходные/доходные записи атомарно | Если проведённый ERP-документ отменить **после** `obligations/sync` или `entries/sync`, synced-записи в `/finance` автоматически не сторнируются (требуется ручное сторно/отмена) |
| **C. Возвраты → складские движения → FIFO** | Реализовано | `postReturnService` / `cancelReturnService` (`returns-operational.service.ts`) → `sales`, `returns`, `inventory_balances`, `stock_movements`, `inventory_cost_layers`, `inventory_cost_allocations`, `inventory_negative_stock_queue` | **Автоматически и атомарно** в одной транзакции (`FOR UPDATE` на продаже и отсортированных `product_id` в `inventory_balances`) | Защита от пере-возврата (`409 RETURN_QTY_EXCEEDED`), `idempotency_key`, оптимистичная блокировка `version`, сохранение `NULL` неизвестной себестоимости, политика `4A`/`E.4` при отмене (`409 COST_LAYER_ALREADY_CONSUMED`), `writeAuditLogStrict` | Ожидает повторный live-PG прогон `tests/stage4a4-returns.test.ts` на Neon `0017` |
| **D. Возвраты → финансовые корректировки** | Реализовано частично (**явная синхронизация + POS refund bridge**) | `posCheckoutReturnService` (`pos_payment_transactions`), `obligations-entries.service.ts` (`customer_refund_payable`, `refund_adjustment`, `cogs_refund`), `reports.service.ts` | В POS refund пишется `pos_payment_transactions`; в `returns-operational.service.ts` нет автохуков в Stage 4C. Синхронизация обязательств и записей — через `POST /api/finance/obligations/sync` и `entries/sync`; P&L вычитает `returns` напрямую | Защищено уникальными индексами и сохранением `NULL` себестоимости | Отмена возврата после синхронизации не сторнирует synced-строки автоматически |
| **E. Налоговый профиль → Tax Resolver → Pre-Fiscal Validation** | Реализовано | `tax-rule-resolver.ts` (`resolveTaxRulesPure`, каскад A→G), `pre-fiscal-validation.service.ts` (`evaluatePreFiscalGatePure`, 15 проверок), `pre_fiscal_validation_logs` | **Автоматически** внутри `fiscalizeDocumentService` и в симуляторе `/taxes` | Строго fail-closed: `BLOCKED` нельзя переопределить (`409 PRE_FISCAL_BLOCKED_CANNOT_OVERRIDE`), НПД блокируется от ККТ (`BR-110`), `NEEDS_REVIEW` требует `tax.configure` + причину + append-only запись + `writeAuditLogStrict` | В Neon намеренно `0` профилей `taxpayer_profiles` — до ввода реального профиля ИП и `1212` гейт честно возвращает `BLOCKED` |
| **F. Фискальный результат → налоговый снимок → сверка** | **Частично** (Stage 4B готов; Stage 4D не начат) | `fiscal_receipts` (`tax_snapshot_json`, `applied_sno_tag_1055`, ФН/ФД/ФПД/ОФД), `fiscal_attempts` (`unknown_outcome` → `reconcileFiscalAttemptService`, `BR-111`) | Снимок и outbox — **автоматически** при фискализации; сверка `unknown_outcome` — ручная (`pos.fiscal.reconcile`); налоговые регистры Stage 4D — **не реализованы** | Защищено триггерами `trg_fiscal_receipts_protect_immutable` и `trg_fiscal_attempts_no_delete`, `409 BLIND_RETRY_FORBIDDEN`, `writeAuditLogStrict` | Отсутствуют `tax_periods`, `tax_events`, `tax_registers`, `tax_register_entries` (КУДиР/КУД), `tax_reconciliations` и `npd_income_receipts` (`Stage 4D.1`) |

---

## 11. Найденные несоответствия

1. **Устаревшая документация (doc drift) — УСТРАНЕНО в Stage 4C.1:** документы `00`–`06`, `09`, `10` ранее утверждали, что миграции `0015`–`0017` не применены в Neon, указывали `70/71` таблиц, `14` миграций, `4` триггера и `28` прав RBAC; в `03-functional-map.md:22`, `05-database.md` §9, `06-business-rules.md:1276` и `00_MASTER_PLAN.md` §9.5 оставались старые статусы.
2. **Явная (не автоматическая) синхронизация Stage 4C + отсутствие авто-сторно:** `obligations/sync` и `entries/sync` вызываются отдельно; отмена ERP-документа (`sales`/`returns`/`purchase_receipts`) после синхронизации не сторнирует ранее синхронизированные строки `financial_obligations` / `financial_entries` автоматически. *(Не блокирует текущий этап, но требует архитектурного решения до боевого запуска.)*
3. **Разрыв экспорта Drizzle vs SQL (8 ранних таблиц Stage 3C/3D):** в Drizzle экспортировано `86` таблиц против `94` доменных таблиц в SQL (`stock_transfers`, `stock_transfer_items`, `inventory_counts`, `inventory_count_items`, `product_suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipt_expenses` обслуживаются параметризованным SQL). Все **`24` таблицы** из `0015`–`0017` на 100% синхронизированы в Drizzle (`taxes.ts`, `pos.ts`, `finance.ts`).
4. **Незначительная устаревшая строка UI в `frontend/src/pages/TaxesPage.tsx:508`:** текст всё ещё сообщает `"Регистрация ККТ и фискальные чеки реализуются в следующем этапе Stage 4B."` (и на строке `269` захардкожен `'Europe/Samara'` в запросе симулятора). Код намеренно не трогался в рамках этапа сверки.
5. **Изоляция секретов Neon в shell-среде:** live-PG тесты нельзя запустить из `run_command` контейнера (все `8` live-PG наборов честно помечены `SKIP`).
6. **Отсутствие `.git` в sandbox:** автоматический `git commit` / `git push` из контейнера невозможен — синхронизация в GitHub выполняется через встроенную панель GitHub AI Studio.

---

## 12. Выполненные исправления

В рамках Stage 4C.1 **код бизнес-логики, схема БД и UI не изменялись** (критических дефектов не выявлено). Выполнена точечная синхронизация проектной документации:

- Обновлён `docs/00_MASTER_PLAN.md` (`v2.15 → v2.16`: шапка, разделы `1`, `2`, `9.3`, `9.5`).
- Обновлён `docs/01-concept-and-requirements.md` (`v0.6 → v0.7`).
- Обновлён `docs/02-business-processes-and-transition.md` (`v0.10 → v0.11`).
- Обновлён `docs/03-functional-map.md` (`v0.11 → v0.12`, исправлены устаревшие строки разделов Касса/Финансы/Налоги).
- Обновлён `docs/04-architecture.md` (`v0.11 → v0.12`).
- Обновлён `docs/05-database.md` (`v0.14 → v0.15`, полностью обновлён раздел `9`: часть А покрывает все `17` миграций `0001`–`0017` в Neon, часть Б — план `0018+`).
- Обновлён `docs/06-business-rules.md` (`v0.13 → v0.14`, актуализирована строка сводки по `BR-102`–`BR-111`).
- Обновлён `docs/09_MODULES.md` (`v2.14 → v2.15`, модули №16–18, таблица владения, фактический статус Neon `0001`–`0017`, раздел `7`).
- Обновлён `docs/10_DEVELOPMENT_RULES.md` (`v1.6 → v1.7`, ссылки на актуальные версии документов).
- Создан настоящий отчёт: `docs/STAGE_4C1_RECONCILIATION_REPORT.md`.
- Файл `docs/07_ANALYTICS.md` проверен и **намеренно не изменён** (расхождений не обнаружено).

---

## 13. Оставшиеся ограничения

1. Live-PG тесты для `Stage 4A` (`stage4a1`–`4a4`), `Stage 4B.0`, `Stage 4B` и `Stage 4C` (`8` тестовых файлов) ещё не выполнены на Neon `0017` (требуется тестовая ветка/БД Neon с доступом к `NEON_DATABASE_URL`).
2. `Stage 4B` работает с `UnconfiguredVendorFiscalAdapter` — реальный драйвер ККТ и провайдер ОФД не подключены, тестовые чеки на реальном/тестовом ФН не пробивались.
3. `Stage 4B.0` не содержит реального профиля налогоплательщика ИП (`taxpayer_profiles`), назначений режимов, патентов и подтверждённой классификации товаров по тегу `1212` — `Pre-Fiscal Gate` корректно возвращает `BLOCKED`.
4. `Stage 4C` использует явные endpoint-вызовы синхронизации обязательств/записей (`obligations/sync`, `entries/sync`) и POS-мост (`pos-bridge`) без автоматического сторнирования при отмене первичного документа.
5. `Stage 4D` (налоговые регистры КУДиР УСН / КУД ПСН, контроль лимитов, сверки `ERP ↔ ККТ/ОФД ↔ банк`, отдельный маршрут `npd_income_receipts`) ещё не реализован.
6. Не выполнен полный ручной E2E-прогон бизнес-операций (создание/проведение/отмена реальных тестовых документов, смен, платежей и проверок) в UI на изолированной тестовой БД.
7. Не пройдены `Pre-Production Gate` и процедура `Дня X` (`cloudshop_sync_enabled = false`, `erp_accounting_mode = 'cloudshop_transition'`).

---

## 14. Статус каждого этапа (8-измерительная матрица)

| Этап | 1. Спроектировано | 2. В коде | 3. В GitHub (`main`) | 4. Мигрировано в Neon | 5. Автотесты | 6. Live-PG тесты | 7. UI проверен | 8. Production ready |
|---|---|---|---|---|---|---|---|---|
| **Stage 1 (Фундамент, импорт CloudShop, Auth/RBAC)** | Да | Да | Да | Да (`0001`–`0002`) | `PASS` | `PASS` (ранее закрыто) | Да | Нет (переходный режим) |
| **Stage 2A (Read-Only ERP разделы)** | Да | Да | Да | Да (`0001`–`0002`) | `PASS` | `PASS` (ранее закрыто) | Да | Да (read-only) |
| **Stage 2B (Аналитика Stage 2B.4.1–2B.4.7)** | Да | Да | Да | Да (`0003`–`0008`) | `PASS` | `PASS` (ранее закрыто) | Да | Да (на истории CloudShop) |
| **Stage 3A–3C (Ядро документов, FIFO, каталог, склад)** | Да | Да | Да | Да (`0009`–`0012`) | `PASS` | `PASS` (`55/55` закрыто `2026-12-22`) | Да | Нет (до Дня X) |
| **Stage 3D (Закупки, поставщики, `BR-029`)** | Да | Да | Да | Да (`0013`) | `3 pass / 1 skip` (4C.1) | `PASS` (`62/62` закрыто `2026-12-22`) | Да | Нет (до Дня X) |
| **Stage 4A.1 (Фундамент 4A, `0014`)** | Да | Да | Да | Да (`0014`) | `2 pass / 1 skip` (4C.1) | `PASS` (`3/3` закрыто `2026-12-22`, репрогон `SKIP`) | — (ядро) | Нет |
| **Stage 4A.2–4A.4 (Покупатели, продажи, возвраты)** | Да | Да | Да | Да (поверх `0014`) | `5 pass / 3 skip` (4C.1) | `NOT TESTED` (live-PG `SKIP`) | Базово (приёмка 4A) | Нет |
| **Stage 4B.0 (Налоги, ФФД, `Pre-Fiscal Gate`)** | Да | Да | Да | Да (`0015`, 10 табл., 4 тригг., сиды 8/9/41) | `24 pass / 1 skip` (4C.1) | `NOT TESTED` (live-PG `SKIP`) | Owner подтвердил `/taxes` | Нет |
| **Stage 4B (POS / ККТ / Фискализация)** | Да | Да | Да | Да (`0016`, 8 табл., 2 тригг., 4 инд.) | `21 pass / 1 skip` (4C.1) | `NOT TESTED` (live-PG `SKIP`) | Owner подтвердил `/pos`, `/pos/admin` | Нет |
| **Stage 4C (Управленческие финансы)** | Да | Да | Да | Да (`0017`, 6 табл., 3 тригг., 14 статей, PM/OB) | `15 pass / 1 skip` (4C.1) | `NOT TESTED` (live-PG `SKIP`) | Owner подтвердил `/finance` | Нет |
| **Stage 4D (КУДиР/КУД, сверки, НПД-журнал)** | Да | Нет | Нет | Нет (`0018+`) | `NOT TESTED` | `NOT TESTED` | Нет | Нет |

---

## 15. Рекомендованная следующая очередь работ

*(Без старта Stage 4D и без подключения реальной ККТ в рамках текущего этапа):*

1. **Закрытие live-PG и интеграционных хвостов `Stage 4A` / `4B.0` / `4B` / `4C`:** прогон всех `8` live-PG наборов на изолированной тестовой ветке/БД Neon `0017`, решение вопроса авто-синхронизации/сторнирования `Stage 4C` при отмене документов `3D`/`4A` и мелкая косметическая правка подсказки `TaxesPage.tsx:508`.
2. **Stage 4D.1 (Налоговые регистры и сверки):** реализация `7` таблиц Контура Н.2 (`tax_periods`, `tax_events`, `tax_registers`, `tax_register_entries`, `tax_calculation_runs`, `tax_reconciliations`, `npd_income_receipts`), КУДиР УСН / КУД ПСН, раздельного учёта, контроля порогов и сверки `ERP ↔ ККТ/ОФД ↔ банк`.
3. **Подключение сертифицированного драйвера реальной модели ККТ / ОФД:** реализация вендорного `FiscalAdapter` и `PaymentTerminalAdapter` вместо `UnconfiguredVendorFiscalAdapter` + тестовые чеки на тестовом ФН.
4. **Pre-Production Gate:** подтверждение реального профиля ИП, назначений и классификации `1212` специалистом; отработка регламента `unknown_outcome`; прохождение матрицы из 27 групп тестов.
5. **День X:** пре-cutover очистка тестовых ERP-записей (`dry-run`), одноразовая `GET`-only догрузка CloudShop после `17.12.2026`, снимок `transition_cutover`, переключение в `erp_accounting_mode = 'erp_master'`.
6. **Stage 5:** API `/api/v1/storefront/*`, онлайн-заказы и резервы, зеркалирование `3 908` фото и граф техсовместимости `product_relations`.

---

## Итоговая сводная таблица

| Этап | Реализация | БД | Тесты | UI | Production readiness | Итоговый статус |
|---|---|---|---|---|---|---|
| **Stage 1–2B** | Готово | Применено (`0001`–`0008`) | `PASS` | Работает | Read-only / аналитика готовы | **PASS** *(переходный режим)* |
| **Stage 3A–3C** | Готово | Применено (`0009`–`0012`) | `PASS` (`55/55` live-PG) | Работает | Не готово до Дня X | **PASS** *(закрыт на Neon)* |
| **Stage 3D** | Готово | Применено (`0013`) | `PASS` (`62/62` live-PG; 4C.1: `3/0/1`) | Работает | Не готово до Дня X | **PASS** *(закрыт на Neon)* |
| **Stage 4A (`4A.1`–`4A.4`)** | Готово | Применено (`0014`) | `4A.1`: live-PG PASS ранее; `4A.2–4A.4`: `5/0/3` (live-PG `SKIP`) | Базово проверен | **Нет** | **PASS WITH LIMITATIONS** |
| **Stage 4B.0** | Готово | Применено (`0015`, 10 табл., 4 тригг., сиды 8/9/41) | `24 pass / 0 fail / 1 skip` | Owner подтвердил `/taxes` | **Нет** (нет реального профиля ИП/1212) | **PASS WITH LIMITATIONS** |
| **Stage 4B** | Готово (без вендорного драйвера ККТ) | Применено (`0016`, 8 табл., 2 тригг., 4 инд.) | `21 pass / 0 fail / 1 skip` | Owner подтвердил `/pos`, `/pos/admin` | **Нет** (`UnconfiguredVendorFiscalAdapter`) | **PASS WITH LIMITATIONS** |
| **Stage 4C** | Готово (явные sync-эндпоинты) | Применено (`0017`, 6 табл., 3 тригг., 14 статей, PM/OB) | `15 pass / 0 fail / 1 skip` | Owner подтвердил `/finance` | **Нет** (live-PG `SKIP`, ручной sync) | **PASS WITH LIMITATIONS** |
| **Stage 4D** | Не начат | Не применено (`0018+`) | `NOT TESTED` | Нет | **Нет** | **NOT STARTED** *(спроектирован)* |
