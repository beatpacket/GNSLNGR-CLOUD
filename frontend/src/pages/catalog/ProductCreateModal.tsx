import React, { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import type {
  BarcodeType,
  BrandItem,
  ProductKind,
  ProductOperationalProfile,
} from '../../../../shared/index.ts';
import {
  Button,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  SurfaceCard,
} from '../../components/ui/Primitives.tsx';
import { apiClient } from '../../services/api.ts';

export function ProductCreateModal({
  open,
  categories,
  brands,
  onClose,
  onCreated,
}: {
  open: boolean;
  categories: Array<{ id: string; label: string }>;
  brands: BrandItem[];
  onClose: () => void;
  onCreated: (profile: ProductOperationalProfile) => void;
}) {
  const [name, setName] = useState('');
  const [productKind, setProductKind] = useState<Extract<ProductKind, 'simple' | 'parent_template'>>('simple');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [sku, setSku] = useState('');
  const [pluCode, setPluCode] = useState('');
  const [primaryBarcode, setPrimaryBarcode] = useState('');
  const [barcodeType, setBarcodeType] = useState<BarcodeType>('EAN13');
  const [unit, setUnit] = useState('pcs');
  const [weightKg, setWeightKg] = useState('');
  const [retailPrice, setRetailPrice] = useState('0.00');
  const [retailDiscount, setRetailDiscount] = useState('0.00');
  const [priceReason, setPriceReason] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const created = await apiClient.createOperationalProduct({
        name: name.trim(),
        productKind,
        categoryId: categoryId || null,
        brandId: brandId || null,
        sku: sku.trim() || null,
        pluCode: pluCode.trim() || null,
        primaryBarcode: primaryBarcode.trim() || null,
        barcodeType: primaryBarcode.trim() ? barcodeType : null,
        unit: unit.trim() || 'pcs',
        weightKg: weightKg.trim() || null,
        retailPrice: retailPrice.trim() || '0.00',
        retailDiscount: retailDiscount.trim() || '0.00',
        priceReason: priceReason.trim() || null,
        description: description.trim() || null,
      });
      setName('');
      setSku('');
      setPluCode('');
      setPrimaryBarcode('');
      setWeightKg('');
      setRetailPrice('0.00');
      setRetailDiscount('0.00');
      setPriceReason('');
      setDescription('');
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать товар');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-product-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <SurfaceCard
        variant="elevated"
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <h2
              id="create-product-title"
              className="text-[16px] font-semibold text-[var(--text-primary)]"
            >
              Новый товар ERP
            </h2>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Создаётся новая карточка со статусом источника ERP. Исторические позиции CloudShop не затрагиваются.
            </p>
          </div>
          <Button size="sm" variant="ghost" disabled={submitting} onClick={onClose} aria-label="Закрыть">
            <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
          </Button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <FieldInput
                id="create-prod-name"
                size="sm"
                label="Название товара *"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={255}
                placeholder="Например, Пули JSB Exact Heavy 5.52 мм"
              />
            </div>
            <FieldSelect
              id="create-prod-kind"
              size="sm"
              label="Тип карточки *"
              value={productKind}
              onChange={(e) =>
                setProductKind(e.target.value as Extract<ProductKind, 'simple' | 'parent_template'>)
              }
            >
              <option value="simple">Обычный SKU</option>
              <option value="parent_template">Родительский шаблон (для вариантов)</option>
            </FieldSelect>
          </div>

          {productKind === 'parent_template' && (
            <p className="text-[12px] text-[var(--text-secondary)]">
              Родительская карточка объединяет модификации (варианты) и не является физическим складским SKU. Варианты создаются внутри карточки после сохранения.
            </p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <FieldSelect
              id="create-prod-cat"
              size="sm"
              label="Категория"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">Без категории</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              id="create-prod-brand"
              size="sm"
              label="Бренд"
              value={brandId}
              onChange={(e) => setBrandId(e.target.value)}
            >
              <option value="">Без бренда</option>
              {brands
                .filter((b) => b.isActive)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </FieldSelect>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <FieldInput
              id="create-prod-sku"
              size="sm"
              label="Артикул (SKU)"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              maxLength={100}
            />
            <FieldInput
              id="create-prod-plu"
              size="sm"
              label="PLU код"
              value={pluCode}
              onChange={(e) => setPluCode(e.target.value)}
              maxLength={64}
            />
            <FieldInput
              id="create-prod-unit"
              size="sm"
              label="Ед. изм."
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              maxLength={32}
            />
            <FieldInput
              id="create-prod-weight"
              size="sm"
              label="Вес (кг)"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              placeholder="0.5000"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <FieldInput
                id="create-prod-barcode"
                size="sm"
                label="Основной штрихкод (опц.)"
                value={primaryBarcode}
                onChange={(e) => setPrimaryBarcode(e.target.value)}
                maxLength={64}
                placeholder="4600000000000"
              />
            </div>
            <FieldSelect
              id="create-prod-bctype"
              size="sm"
              label="Тип штрихкода"
              value={barcodeType}
              onChange={(e) => setBarcodeType(e.target.value as BarcodeType)}
            >
              <option value="EAN13">EAN13</option>
              <option value="EAN8">EAN8</option>
              <option value="UPC">UPC</option>
              <option value="CODE128">CODE128</option>
              <option value="QR">QR</option>
              <option value="INTERNAL">INTERNAL</option>
              <option value="OTHER">OTHER</option>
            </FieldSelect>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FieldInput
              id="create-prod-price"
              size="sm"
              label="Розничная цена (₽)"
              value={retailPrice}
              onChange={(e) => setRetailPrice(e.target.value)}
            />
            <FieldInput
              id="create-prod-discount"
              size="sm"
              label="Скидка (₽)"
              value={retailDiscount}
              onChange={(e) => setRetailDiscount(e.target.value)}
            />
            <FieldInput
              id="create-prod-price-reason"
              size="sm"
              label="Комментарий к стартовой цене"
              value={priceReason}
              onChange={(e) => setPriceReason(e.target.value)}
              maxLength={300}
              placeholder="Начальная цена ERP"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="create-prod-desc"
              className="block text-[12px] text-[var(--text-secondary)]"
            >
              Описание
            </label>
            <textarea
              id="create-prod-desc"
              rows={3}
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--input-bg)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:bg-[var(--input-focus-bg)] focus:outline-none"
              placeholder="Технические детали и комплектация"
            />
          </div>

          {error && <p className="text-[12px] text-[var(--status-error)]">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--divider)]">
            <Button size="sm" variant="secondary" type="button" disabled={submitting} onClick={onClose}>
              Отмена
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={submitting || !name.trim()}>
              <Check className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              <span>{submitting ? 'Создание...' : 'Создать товар'}</span>
            </Button>
          </div>
        </form>
      </SurfaceCard>
    </div>
  );
}
