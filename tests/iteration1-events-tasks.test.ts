import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dashboardEventsQuerySchema,
  describeDiscrepancyDeltaRu,
  formatQtyRu,
  parseDecimalSign,
} from '../shared/dashboard.ts';
import { catalogProductsQuerySchema } from '../shared/contracts.ts';
import {
  buildDiscrepancyEvents,
  type RawDiscrepancyRow,
} from '../backend/src/modules/events/events.service.ts';
import { resolveEffectiveNotificationState } from '../backend/src/modules/notifications/notifications.service.ts';

function makeDiscrepancy(overrides: Partial<RawDiscrepancyRow> = {}): RawDiscrepancyRow {
  return {
    id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
    stream: overrides.stream ?? 'ledger_reconciliation',
    severity: overrides.severity ?? 'warning',
    status: overrides.status ?? 'open',
    warehouse_id: overrides.warehouse_id === undefined ? 'wh-1' : overrides.warehouse_id,
    warehouse_name: overrides.warehouse_name === undefined ? 'Основной склад' : overrides.warehouse_name,
    expected_qty: overrides.expected_qty ?? '10.000',
    actual_qty: overrides.actual_qty ?? '27.000',
    deficit_qty: overrides.deficit_qty ?? '-17.000',
    probable_cause:
      overrides.probable_cause === undefined ? 'physical_vs_ledger_mismatch' : overrides.probable_cause,
    related_movement_id: overrides.related_movement_id ?? null,
    related_document_type: overrides.related_document_type ?? null,
    related_document_id: overrides.related_document_id ?? null,
    detected_at: overrides.detected_at ?? '2026-12-01T14:19:00.000Z',
    product_name: overrides.product_name ?? 'Тестовый товар',
    owner_name: overrides.owner_name ?? null,
  };
}

test('formatQtyRu formats PostgreSQL NUMERIC strings losslessly without JS number conversion', () => {
  assert.equal(formatQtyRu('17.000'), '17 шт.');
  assert.equal(formatQtyRu('1.500'), '1,5 шт.');
  assert.equal(formatQtyRu('0.250'), '0,25 шт.');
  assert.equal(formatQtyRu('0.125'), '0,125 шт.');
  assert.equal(formatQtyRu('-17.000'), '−17 шт.');
  assert.equal(formatQtyRu('-0.000'), '0 шт.');
  assert.equal(formatQtyRu('0.000'), '0 шт.');
  assert.equal(formatQtyRu('1234567.890'), '1\u00A0234\u00A0567,89 шт.');
  // Preserves arbitrary precision beyond IEEE-754 float64 safe integer range
  assert.equal(formatQtyRu('9007199254740993.125'), '9\u00A0007\u00A0199\u00A0254\u00A0740\u00A0993,125 шт.');
  assert.equal(formatQtyRu('17.000', { abs: true }), '17 шт.');
  assert.equal(formatQtyRu('-17.000', { abs: true }), '17 шт.');
  assert.equal(parseDecimalSign('-0.000'), 0);
  assert.equal(parseDecimalSign('0.001'), 1);
  assert.equal(parseDecimalSign('-0.001'), -1);
});

test('describeDiscrepancyDeltaRu separates all three streams with honest explanations (no "Пересорт")', () => {
  const ledgerNeg = describeDiscrepancyDeltaRu('ledger_reconciliation', '-17.000', '10.000', '27.000');
  assert.equal(ledgerNeg.categoryLabel, 'Сверка учёта');
  assert.equal(ledgerNeg.valueLabel, '+17 шт.');
  assert.match(ledgerNeg.explanation, /выше учётного на 17 шт\./);

  const ledgerPos = describeDiscrepancyDeltaRu('ledger_reconciliation', '2.500', '5.000', '2.500');
  assert.equal(ledgerPos.categoryLabel, 'Сверка учёта');
  assert.equal(ledgerPos.valueLabel, '−2,5 шт.');
  assert.match(ledgerPos.explanation, /ниже учётного на 2,5 шт\./);

  const reservation = describeDiscrepancyDeltaRu('reservation_conflict', '3.000', '3.000', '0.000');
  assert.equal(reservation.categoryLabel, 'Конфликт резерва');
  assert.equal(reservation.valueLabel, '−3 шт.');

  const auditPos = describeDiscrepancyDeltaRu('inventory_audit', '4.000', '10.000', '6.000');
  assert.equal(auditPos.categoryLabel, 'Инвентаризация');
  assert.match(auditPos.explanation, /недостача 4 шт\./);

  const auditNeg = describeDiscrepancyDeltaRu('inventory_audit', '-1.250', '4.000', '5.250');
  assert.equal(auditNeg.categoryLabel, 'Инвентаризация');
  assert.match(auditNeg.explanation, /излишек 1,25 шт\./);
});

test('query schemas default grouped=true, includeAudit=false, photo=all', () => {
  const evDefaults = dashboardEventsQuerySchema.parse({});
  assert.equal(evDefaults.grouped, true);
  assert.equal(evDefaults.includeAudit, false);

  const evRaw = dashboardEventsQuerySchema.parse({ grouped: 'false', includeAudit: 'true' });
  assert.equal(evRaw.grouped, false);
  assert.equal(evRaw.includeAudit, true);

  const catDefaults = catalogProductsQuerySchema.parse({});
  assert.equal(catDefaults.photo, 'all');

  const catMissing = catalogProductsQuerySchema.parse({ photo: 'missing', sortBy: 'photo_priority' });
  assert.equal(catMissing.photo, 'missing');
  assert.equal(catMissing.sortBy, 'photo_priority');
});

test('buildDiscrepancyEvents groups safely and never marks ledger_reconciliation overdue by detected_at', () => {
  const rows: RawDiscrepancyRow[] = [
    // Two ledger_reconciliation items with same warehouse + cause -> grouped into 1 card, NOT overdue
    makeDiscrepancy({ id: 'l-1', detected_at: '2026-11-01T14:19:00.000Z' }),
    makeDiscrepancy({ id: 'l-2', detected_at: '2026-11-02T14:19:00.000Z' }),
    // Missing probable_cause -> MUST stay individual
    makeDiscrepancy({ id: 'l-nocause', probable_cause: null }),
    // Missing warehouse_id -> MUST stay individual
    makeDiscrepancy({ id: 'l-nowh', warehouse_id: null, warehouse_name: null }),
    // Two inventory_audit items WITHOUT related_document_id on same day/warehouse -> MUST stay individual
    makeDiscrepancy({ id: 'a-nodoc-1', stream: 'inventory_audit', related_document_id: null }),
    makeDiscrepancy({ id: 'a-nodoc-2', stream: 'inventory_audit', related_document_id: null }),
    // Two inventory_audit items WITH same related_document_id -> grouped into 1 card
    makeDiscrepancy({ id: 'a-doc-1', stream: 'inventory_audit', related_document_id: 'doc-123' }),
    makeDiscrepancy({ id: 'a-doc-2', stream: 'inventory_audit', related_document_id: 'doc-123' }),
    // Reservation conflicts <= 5 on wh-res -> individual
    makeDiscrepancy({ id: 'r-1', stream: 'reservation_conflict', warehouse_id: 'wh-res' }),
    makeDiscrepancy({ id: 'r-2', stream: 'reservation_conflict', warehouse_id: 'wh-res' }),
  ];

  const groupedEvents = buildDiscrepancyEvents({
    rows,
    grouped: true,
    timezone: 'Europe/Moscow',
    todayDate: '2026-12-24',
  });

  const ledgerGroup = groupedEvents.find((e) => e.eventKey === 'group:ledger_reconciliation:wh-1:physical_vs_ledger_mismatch');
  assert.ok(ledgerGroup);
  assert.equal(ledgerGroup.isGrouped, true);
  assert.equal(ledgerGroup.groupCount, 2);
  assert.equal(ledgerGroup.isDueOverdue, false);
  assert.match(ledgerGroup.targetPath, /stream=ledger_reconciliation/);
  assert.match(ledgerGroup.targetPath, /warehouseId=wh-1/);
  assert.match(ledgerGroup.targetPath, /status=open/);

  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:l-nocause' && !e.isGrouped));
  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:l-nowh' && !e.isGrouped));

  const gapEvents = buildDiscrepancyEvents({
    rows: [
      makeDiscrepancy({
        id: 'gap-1',
        probable_cause: 'movement_chain_gap',
        warehouse_id: 'wh-1',
      }),
      makeDiscrepancy({
        id: 'gap-2',
        probable_cause: 'movement_chain_gap',
        warehouse_id: 'wh-1',
      }),
    ],
    grouped: true,
    timezone: 'Europe/Moscow',
    todayDate: '2026-12-24',
  });
  assert.equal(gapEvents.length, 1);
  assert.equal(gapEvents[0]?.eventKey, 'group:ledger_reconciliation:wh-1:movement_chain_gap');
  assert.match(gapEvents[0]?.detail ?? '', /Разрыв цепочки складских движений/);
  assert.doesNotMatch(gapEvents[0]?.detail ?? '', /movement_chain_gap/);
  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:a-nodoc-1' && !e.isGrouped));
  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:a-nodoc-2' && !e.isGrouped));

  const auditGroup = groupedEvents.find((e) => e.eventKey === 'group:inventory_audit:doc-123');
  assert.ok(auditGroup);
  assert.equal(auditGroup.groupCount, 2);

  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:r-1' && !e.isGrouped));
  assert.ok(groupedEvents.some((e) => e.eventKey === 'inventory_discrepancies:r-2' && !e.isGrouped));

  // grouped=false returns all 10 individual rows
  const ungroupedEvents = buildDiscrepancyEvents({
    rows,
    grouped: false,
    timezone: 'Europe/Moscow',
    todayDate: '2026-12-24',
  });
  assert.equal(ungroupedEvents.length, 10);
  assert.ok(ungroupedEvents.every((e) => !e.isGrouped));
});

test('buildDiscrepancyEvents groups reservation_conflict only when > 5 open items per warehouse', () => {
  const rows = Array.from({ length: 6 }, (_, i) =>
    makeDiscrepancy({
      id: `rc-${i}`,
      stream: 'reservation_conflict',
      warehouse_id: 'wh-busy',
    }),
  );
  const events = buildDiscrepancyEvents({
    rows,
    grouped: true,
    timezone: 'Europe/Moscow',
    todayDate: '2026-12-24',
  });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.eventKey, 'group:reservation_conflict:wh-busy');
  assert.equal(events[0]?.groupCount, 6);
});

test('resolveEffectiveNotificationState persists read state and handles missing_photos limitation cleanly', () => {
  // No saved state => new
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'inventory_discrepancies',
      completed: false,
      occurredAt: '2026-12-20T10:00:00.000Z',
    }),
    'new',
  );

  // Read with older/equal occurredAt => stays read
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'inventory_discrepancies',
      completed: false,
      occurredAt: '2026-12-20T10:00:00.000Z',
      saved: { state: 'read', readAt: '2026-12-20T12:00:00.000Z' },
    }),
    'read',
  );

  // Read with strictly newer occurredAt => becomes new again
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'inventory_discrepancies',
      completed: false,
      occurredAt: '2026-12-21T10:00:00.000Z',
      saved: { state: 'read', readAt: '2026-12-20T12:00:00.000Z' },
    }),
    'new',
  );

  // catalog_missing_photos stays read while open (no trustworthy removal timestamp in product_images)
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'catalog_missing_photos',
      completed: false,
      occurredAt: '2026-12-24T10:00:00.000Z',
      saved: { state: 'read', readAt: '2026-12-20T12:00:00.000Z' },
    }),
    'read',
  );

  // Completed => resolved
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'inventory_discrepancies',
      completed: true,
      occurredAt: '2026-12-24T10:00:00.000Z',
      saved: { state: 'new', readAt: null },
    }),
    'resolved',
  );

  // Dismissed => stays dismissed
  assert.equal(
    resolveEffectiveNotificationState({
      source: 'inventory_discrepancies',
      completed: false,
      occurredAt: '2026-12-24T10:00:00.000Z',
      saved: { state: 'dismissed', readAt: '2026-12-20T12:00:00.000Z' },
    }),
    'dismissed',
  );
});
