import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileText,
  Loader2,
  Plus,
  RotateCw,
  ScanLine,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ExpenseAllocationMethod,
  PurchaseOrderDetailDto,
  PurchaseReceiptDetailDto,
  RecognizedCatalogCandidateDto,
  RecognizedReceiptItemDto,
  RecognizePurchaseReceiptResponseDto,
  WarehouseProductSearchItemDto,
  WarehouseRecordDto,
  WarehouseSupplierOptionDto,
} from '../../../../shared/index.ts';
import { useAuth } from '../../app/AuthContext.tsx';
import {
  Button,
  FieldInput,
  FieldSelect,
  ICON_STROKE,
  StatusText,
} from '../../components/ui/Primitives.tsx';
import { ApiClientError, apiClient } from '../../services/api.ts';

interface ReceiptLineDraft {
  key: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  purchaseOrderItemId: string | null;
  orderedQtySnapshot: string | null;
  qty: string;
  unitPrice: string;
  costSource: 'purchase_doc' | 'estimated' | 'unknown';
  manualAllocatedExtraCost: string;
  isExtraToOrder: boolean;
  note: string;
}

interface PurchaseReceiptFormModalProps {
  mode: 'create' | 'edit';
  initial?: PurchaseReceiptDetailDto | null;
  fromOrder?: PurchaseOrderDetailDto | null;
  warehouses: WarehouseRecordDto[];
  suppliers: WarehouseSupplierOptionDto[];
  onClose: () => void;
  onSaved: (saved: PurchaseReceiptDetailDto) => void;
}

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function fmtMoney(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  const n = typeof val === 'number' ? val : Number.parseFloat(val);
  if (!Number.isFinite(n)) return String(val);
  return `${n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
}

function formatQtyDiff(factRaw: string, orderedRaw: string | null): {
  delta: number;
  label: string;
  tone: 'ok' | 'warn' | 'error';
} | null {
  if (!orderedRaw) return null;
  const fact = Number.parseFloat(factRaw);
  const ordered = Number.parseFloat(orderedRaw);
  if (!Number.isFinite(fact) || !Number.isFinite(ordered)) return null;
  const delta = Math.round((fact - ordered) * 1000) / 1000;
  if (delta === 0) return { delta: 0, label: 'Совпадает', tone: 'ok' };
  const sign = delta > 0 ? '+' : '−';
  const absStr = Math.abs(delta).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return {
    delta,
    label: `${sign}${absStr}`,
    tone: delta > 0 ? 'warn' : 'error',
  };
}

const ACCEPTED_RECOGNIZE_FILES =
  '.jpg,.jpeg,.png,.webp,.gif,.pdf,.xlsx,.docx,.csv,.tsv,image/jpeg,image/png,image/webp,image/gif,application/pdf';

const MAX_CLIENT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_EDGE_PX = 2200;

function computeCanvasSidewaysRatio(source: HTMLCanvasElement): number {
  const maxSample = 260;
  const scale = Math.min(1, maxSample / Math.max(source.width, source.height, 1));
  const sw = Math.max(16, Math.round(source.width * scale));
  const sh = Math.max(16, Math.round(source.height * scale));
  const sample = document.createElement('canvas');
  sample.width = sw;
  sample.height = sh;
  const ctx = sample.getContext('2d');
  if (!ctx) return 0;
  ctx.drawImage(source, 0, 0, sw, sh);
  const { data } = ctx.getImageData(0, 0, sw, sh);

  const rowSums = new Float32Array(sh);
  const colSums = new Float32Array(sw);
  for (let y = 0; y < sh; y += 1) {
    let rCount = 0;
    const rowOffset = y * sw * 4;
    for (let x = 0; x < sw; x += 1) {
      const idx = rowOffset + x * 4;
      const luma = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
      if (luma < 200) {
        rCount += 1;
        colSums[x] += 1;
      }
    }
    rowSums[y] = rCount / sw;
  }
  for (let x = 0; x < sw; x += 1) {
    colSums[x] /= sh;
  }

  let rowEnergy = 0;
  for (let y = 1; y < sh; y += 1) {
    const d = rowSums[y] - rowSums[y - 1];
    rowEnergy += d * d;
  }
  rowEnergy /= sh;

  let colEnergy = 0;
  for (let x = 1; x < sw; x += 1) {
    const d = colSums[x] - colSums[x - 1];
    colEnergy += d * d;
  }
  colEnergy /= sw;

  return colEnergy / (rowEnergy + 1e-9);
}

function rotateCanvas(source: HTMLCanvasElement, deg: number): HTMLCanvasElement {
  const normalized = ((deg % 360) + 360) % 360;
  if (normalized === 0) return source;
  const out = document.createElement('canvas');
  const swap = normalized === 90 || normalized === 270;
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext('2d');
  if (!ctx) return source;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((normalized * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

function canvasToJpegBase64(canvas: HTMLCanvasElement, quality = 0.88): string {
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    reader.readAsDataURL(file);
  });
}

async function prepareFileForRecognition(
  file: File,
  manualRotationDeg = 0,
): Promise<{
  fileName: string;
  mimeType: string;
  dataBase64: string;
  autoRotated: boolean;
}> {
  const isCompressibleImage =
    file.type.startsWith('image/') && file.type !== 'image/gif';

  if (isCompressibleImage) {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('read error'));
        reader.readAsDataURL(file);
      });
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('decode error'));
        el.src = dataUrl;
      });
      const maxEdge = Math.max(img.naturalWidth, img.naturalHeight);
      const scale = maxEdge > MAX_IMAGE_EDGE_PX ? MAX_IMAGE_EDGE_PX / maxEdge : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const isPortrait = canvas.height > canvas.width;
        const autoRotateDeg =
          isPortrait && computeCanvasSidewaysRatio(canvas) > 1.15 ? -90 : 0;
        const totalDeg = autoRotateDeg + manualRotationDeg;

        if (totalDeg !== 0 || maxEdge > MAX_IMAGE_EDGE_PX || file.size > 900 * 1024) {
          const finalCanvas = rotateCanvas(canvas, totalDeg);
          const baseName = file.name.replace(/\.[^.]+$/, '') || 'invoice';
          return {
            fileName: `${baseName}.jpg`,
            mimeType: 'image/jpeg',
            dataBase64: canvasToJpegBase64(finalCanvas, 0.88),
            autoRotated: autoRotateDeg !== 0,
          };
        }
      }
    } catch {
      // Fall back to original image bytes
    }
  }

  if (file.size > MAX_CLIENT_FILE_BYTES) {
    throw new Error('Размер файла превышает 10 МБ.');
  }

  return {
    fileName: file.name || 'document',
    mimeType: file.type || 'application/octet-stream',
    dataBase64: await readFileAsBase64(file),
    autoRotated: false,
  };
}

const MAX_SCANNED_PDF_PAGES = 5;

async function renderScannedPdfToJpegs(
  file: File,
  manualRotationDeg = 0,
): Promise<{ images: string[]; autoRotated: boolean }> {
  const [pdfjs, workerUrlMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;

  const pageCount = Math.min(pdf.numPages, MAX_SCANNED_PDF_PAGES);
  const renderedCanvases: HTMLCanvasElement[] = [];

  for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const baseViewport = page.getViewport({ scale: 1 });
    const maxDim = Math.max(baseViewport.width, baseViewport.height, 1);
    // High-res render (up to 2200px) so dense ТОРГ-12 / УПД tables stay sharp
    const scale = Math.min(2.8, MAX_IMAGE_EDGE_PX / maxDim);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    renderedCanvases.push(canvas);
  }

  await loadingTask.destroy();

  // Detect whether portrait pages actually hold a sideways-scanned landscape document
  const portraitRatios = renderedCanvases
    .filter((c) => c.height > c.width)
    .map((c) => computeCanvasSidewaysRatio(c));
  const avgPortraitRatio =
    portraitRatios.length > 0
      ? portraitRatios.reduce((acc, v) => acc + v, 0) / portraitRatios.length
      : 0;
  const autoRotateDeg = avgPortraitRatio > 1.1 ? -90 : 0;

  const images = renderedCanvases.map((c) => {
    const pageDeg = (c.height > c.width ? autoRotateDeg : 0) + manualRotationDeg;
    const finalCanvas = rotateCanvas(c, pageDeg);
    return canvasToJpegBase64(finalCanvas, 0.88);
  });

  return { images, autoRotated: autoRotateDeg !== 0 };
}

interface UnmatchedRecognizedDraft {
  key: string;
  item: RecognizedReceiptItemDto;
}

export function PurchaseReceiptFormModal({
  mode,
  initial,
  fromOrder,
  warehouses,
  suppliers,
  onClose,
  onSaved,
}: PurchaseReceiptFormModalProps) {
  const { hasPermission } = useAuth();
  const canPost = hasPermission('purchases.post');

  const linkedOrderId = initial?.purchaseOrderId ?? fromOrder?.id ?? null;
  const linkedOrderNumber = initial?.purchaseOrderNumber ?? fromOrder?.orderNumber ?? null;

  const [supplierId, setSupplierId] = useState(
    initial?.supplierId ?? fromOrder?.supplierId ?? '',
  );
  const [warehouseId, setWarehouseId] = useState(
    initial?.warehouseId ?? fromOrder?.warehouseId ?? warehouses[0]?.id ?? '',
  );
  const [invoiceNumber, setInvoiceNumber] = useState(initial?.invoiceNumber ?? '');
  const [invoiceDate, setInvoiceDate] = useState(
    initial?.invoiceDate ?? getTodayIsoDate(),
  );
  const [note, setNote] = useState(initial?.note ?? '');

  // Preserve existing backend fields silently when editing an older draft
  const preservedDiscountAmount = initial?.discountAmount ?? '0.00';
  const preservedAllocationMethod: ExpenseAllocationMethod =
    initial?.expenseAllocationMethod ?? 'by_value';
  const preservedExpenses = useMemo(
    () =>
      initial
        ? initial.expenses.map((e) => ({
            expenseType: e.expenseType,
            description: e.description ?? null,
            amount: e.amount,
            counterpartyType: e.counterpartyType,
            carrierName: e.counterpartyType !== 'goods_supplier' ? e.carrierName ?? null : null,
            includeInSupplierPayable:
              e.counterpartyType === 'goods_supplier' ? e.includeInSupplierPayable : false,
          }))
        : [],
    [initial],
  );

  const [lines, setLines] = useState<ReceiptLineDraft[]>(() => {
    if (initial) {
      return initial.items.map((item) => ({
        key: item.id,
        productId: item.productId,
        productName: item.productName,
        productSku: item.productSku,
        productUnit: item.productUnit,
        purchaseOrderItemId: item.purchaseOrderItemId,
        orderedQtySnapshot: item.orderedQtySnapshot,
        qty: item.qty,
        unitPrice: item.unitPrice ?? '',
        costSource: item.costSource,
        manualAllocatedExtraCost: item.allocatedExtraCost ?? '0.00',
        isExtraToOrder: item.isExtraToOrder,
        note: item.note ?? '',
      }));
    }
    if (fromOrder) {
      return fromOrder.items
        .filter((i) => Number.parseFloat(i.remainingQty) > 0)
        .map((i) => ({
          key: `po-${i.id}`,
          productId: i.productId,
          productName: i.productName,
          productSku: i.productSku,
          productUnit: i.productUnit,
          purchaseOrderItemId: i.id,
          orderedQtySnapshot: i.orderedQty,
          qty: i.remainingQty,
          unitPrice: i.unitPrice ?? '0.00',
          costSource: 'purchase_doc',
          manualAllocatedExtraCost: '0.00',
          isExtraToOrder: false,
          note: '',
        }));
    }
    return [];
  });

  const [productQuery, setProductQuery] = useState('');
  const [productHits, setProductHits] = useState<WarehouseProductSearchItemDto[]>([]);
  const [searching, setSearching] = useState(false);

  const [submittingAction, setSubmittingAction] = useState<'draft' | 'post' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overDeliveryPrompt, setOverDeliveryPrompt] = useState<{
    receiptId: string;
    message: string;
    note: string;
  } | null>(null);
  const createdDraftIdRef = useRef<string | null>(initial?.id ?? null);

  // Document recognition state (DeepSeek)
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formScrollRef = useRef<HTMLFormElement>(null);
  const lastRecognizedFileRef = useRef<File | null>(null);
  const lastAutoLineKeysRef = useRef<Set<string>>(new Set());
  const dragCounterRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizingFileName, setRecognizingFileName] = useState<string | null>(null);
  const [recognizingStatus, setRecognizingStatus] = useState<string | null>(null);
  const [recognitionError, setRecognitionError] = useState<string | null>(null);
  const [manualRotationDeg, setManualRotationDeg] = useState(0);
  const [recognitionMeta, setRecognitionMeta] = useState<{
    fileName: string;
    result: RecognizePurchaseReceiptResponseDto;
    matchedCount: number;
    autoRotated: boolean;
    canRotate: boolean;
  } | null>(null);
  const [unmatchedItems, setUnmatchedItems] = useState<UnmatchedRecognizedDraft[]>([]);
  const [bindingKey, setBindingKey] = useState<string | null>(null);
  const [bindingQuery, setBindingQuery] = useState('');
  const [bindingHits, setBindingHits] = useState<WarehouseProductSearchItemDto[]>([]);
  const [bindingSearching, setBindingSearching] = useState(false);

  const handleRecognizeFile = useCallback(
    async (file: File, options?: { rotationDeg?: number; replacePrevious?: boolean }) => {
      if (recognizing) return;
      const rotationDeg = options?.rotationDeg ?? 0;
      const replacePrevious = options?.replacePrevious ?? false;
      lastRecognizedFileRef.current = file;
      setManualRotationDeg(rotationDeg);
      setRecognizing(true);
      setRecognizingFileName(file.name || 'скриншот');
      setRecognizingStatus(null);
      setRecognitionError(null);
      setError(null);

      try {
        const isPdfFile =
          file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        const isImageFile = file.type.startsWith('image/') && file.type !== 'image/gif';

        let res: RecognizePurchaseReceiptResponseDto;
        let autoRotated = false;
        let canRotate = isImageFile;

        if (isPdfFile && rotationDeg !== 0) {
          // User explicitly asked to rotate the scanned PDF and re-recognize
          setRecognizingStatus('Поворачиваем страницы PDF и перераспознаём через DeepSeek...');
          const rendered = await renderScannedPdfToJpegs(file, rotationDeg);
          autoRotated = rendered.autoRotated;
          canRotate = true;
          if (rendered.images.length === 0) {
            throw new Error('Не удалось отобразить страницы PDF.');
          }
          const baseName = (file.name || 'scan').replace(/\.[^.]+$/, '');
          res = await apiClient.recognizePurchaseReceipt({
            fileName: `${baseName}.jpg`,
            mimeType: 'image/jpeg',
            dataBase64: rendered.images[0],
            extraImagesBase64: rendered.images.length > 1 ? rendered.images.slice(1) : undefined,
            warehouseId: warehouseId || undefined,
          });
        } else {
          const prepared = await prepareFileForRecognition(file, rotationDeg);
          autoRotated = prepared.autoRotated;
          try {
            res = await apiClient.recognizePurchaseReceipt({
              fileName: prepared.fileName,
              mimeType: prepared.mimeType,
              dataBase64: prepared.dataBase64,
              warehouseId: warehouseId || undefined,
            });
          } catch (firstErr) {
            const isScannedPdf =
              firstErr instanceof ApiClientError && firstErr.code === 'PDF_SCANNED_IMAGE_ONLY';
            if (!isScannedPdf) {
              throw firstErr;
            }
            setRecognizingStatus(
              'PDF является сканом — выравниваем ориентацию страниц и распознаём через DeepSeek...',
            );
            const rendered = await renderScannedPdfToJpegs(file, rotationDeg);
            autoRotated = rendered.autoRotated;
            canRotate = true;
            if (rendered.images.length === 0) {
              throw new Error('Не удалось отобразить страницы скана PDF.');
            }
            const baseName = (file.name || 'scan').replace(/\.[^.]+$/, '');
            res = await apiClient.recognizePurchaseReceipt({
              fileName: `${baseName}.jpg`,
              mimeType: 'image/jpeg',
              dataBase64: rendered.images[0],
              extraImagesBase64: rendered.images.length > 1 ? rendered.images.slice(1) : undefined,
              warehouseId: warehouseId || undefined,
            });
          }
        }

        if (!res.isProductDocument || res.items.length === 0) {
          setRecognitionMeta({
            fileName: file.name || 'документ',
            result: res,
            matchedCount: 0,
            autoRotated,
            canRotate,
          });
          if (replacePrevious) {
            setUnmatchedItems([]);
          }
          return;
        }

        if (res.invoiceNumber && (replacePrevious || !invoiceNumber.trim())) {
          setInvoiceNumber(res.invoiceNumber);
        }
        // Always ensure current date is populated (never overwrite today's date with old scan dates)
        if (!invoiceDate.trim()) {
          setInvoiceDate(getTodayIsoDate());
        }
        if (res.matchedSupplierId && !linkedOrderId && (replacePrevious || !supplierId)) {
          setSupplierId(res.matchedSupplierId);
        }

        const nowTs = Date.now();
        const autoLines: ReceiptLineDraft[] = [];
        const pendingUnmatched: UnmatchedRecognizedDraft[] = [];

        res.items.forEach((item, idx) => {
          if (item.matchedProduct) {
            const mp = item.matchedProduct;
            const noteParts: string[] = [];
            if (item.rawName.toLowerCase() !== mp.name.toLowerCase()) {
              noteParts.push(`В документе: ${item.rawName}`);
            }
            if (item.description) {
              noteParts.push(item.description);
            }
            autoLines.push({
              key: `rec-${mp.id}-${nowTs}-${idx}`,
              productId: mp.id,
              productName: mp.name,
              productSku: mp.sku,
              productUnit: mp.unit,
              purchaseOrderItemId: null,
              orderedQtySnapshot: null,
              qty: item.qty,
              unitPrice: item.unitPrice ?? mp.purchasePrice ?? '0.00',
              costSource: item.unitPrice ? 'purchase_doc' : mp.purchasePrice ? 'estimated' : 'unknown',
              manualAllocatedExtraCost: '0.00',
              isExtraToOrder: Boolean(linkedOrderId),
              note: noteParts.join(' · '),
            });
          } else {
            pendingUnmatched.push({
              key: `unmatched-${nowTs}-${idx}`,
              item,
            });
          }
        });

        const nextAutoKeys = new Set(autoLines.map((l) => l.key));
        const prevAutoKeys = lastAutoLineKeysRef.current;

        if (autoLines.length > 0 || replacePrevious) {
          setLines((prev) => {
            const base = replacePrevious
              ? prev.filter((l) => !prevAutoKeys.has(l.key))
              : prev;
            if (!linkedOrderId) {
              return [...base, ...autoLines];
            }
            // When receiving against an existing PO, update factual qty/price on matching PO lines
            // so discrepancies are highlighted immediately instead of duplicating rows
            const next = [...base];
            for (const incoming of autoLines) {
              const existingIdx = next.findIndex(
                (line) => line.productId === incoming.productId && line.purchaseOrderItemId !== null,
              );
              if (existingIdx >= 0) {
                const target = next[existingIdx];
                next[existingIdx] = {
                  ...target,
                  qty: incoming.qty,
                  unitPrice:
                    incoming.costSource === 'purchase_doc' && incoming.unitPrice
                      ? incoming.unitPrice
                      : target.unitPrice,
                  note: incoming.note || target.note,
                };
              } else {
                next.push(incoming);
              }
            }
            return next;
          });
        }

        lastAutoLineKeysRef.current = nextAutoKeys;
        setUnmatchedItems((prev) =>
          replacePrevious ? pendingUnmatched : [...prev, ...pendingUnmatched],
        );
        setRecognitionMeta({
          fileName: file.name || 'документ',
          result: res,
          matchedCount: autoLines.length,
          autoRotated,
          canRotate,
        });
        formScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      } catch (err) {
        setRecognitionError(
          err instanceof Error ? err.message : 'Не удалось распознать документ.',
        );
      } finally {
        setRecognizing(false);
        setRecognizingFileName(null);
        setRecognizingStatus(null);
      }
    },
    [recognizing, warehouseId, invoiceNumber, invoiceDate, supplierId, linkedOrderId],
  );

  // Support Ctrl+V pasting screenshots directly into the modal
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of Array.from(items)) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            void handleRecognizeFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleRecognizeFile]);

  // Search catalog when manually binding an unmatched recognized line
  useEffect(() => {
    if (!bindingKey || !warehouseId || bindingQuery.trim().length < 2) {
      setBindingHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setBindingSearching(true);
      try {
        const res = await apiClient.searchWarehouseProducts({
          warehouseId,
          q: bindingQuery.trim(),
          limit: 10,
        });
        setBindingHits(res.items);
      } catch {
        setBindingHits([]);
      } finally {
        setBindingSearching(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [bindingKey, warehouseId, bindingQuery]);

  const bindUnmatchedToProduct = (
    draft: UnmatchedRecognizedDraft,
    prod: Pick<RecognizedCatalogCandidateDto, 'id' | 'name' | 'sku' | 'unit' | 'purchasePrice'>,
  ) => {
    const noteParts: string[] = [];
    if (draft.item.rawName.toLowerCase() !== prod.name.toLowerCase()) {
      noteParts.push(`В документе: ${draft.item.rawName}`);
    }
    if (draft.item.description) {
      noteParts.push(draft.item.description);
    }
    setLines((prev) => {
      if (linkedOrderId) {
        const existingIdx = prev.findIndex(
          (line) => line.productId === prod.id && line.purchaseOrderItemId !== null,
        );
        if (existingIdx >= 0) {
          const next = [...prev];
          const target = next[existingIdx];
          next[existingIdx] = {
            ...target,
            qty: draft.item.qty,
            unitPrice: draft.item.unitPrice ?? target.unitPrice,
            note: noteParts.join(' · ') || target.note,
          };
          return next;
        }
      }
      return [
        ...prev,
        {
          key: `bound-${prod.id}-${Date.now()}`,
          productId: prod.id,
          productName: prod.name,
          productSku: prod.sku,
          productUnit: prod.unit,
          purchaseOrderItemId: null,
          orderedQtySnapshot: null,
          qty: draft.item.qty,
          unitPrice: draft.item.unitPrice ?? prod.purchasePrice ?? '0.00',
          costSource: draft.item.unitPrice
            ? 'purchase_doc'
            : prod.purchasePrice
              ? 'estimated'
              : 'unknown',
          manualAllocatedExtraCost: '0.00',
          isExtraToOrder: Boolean(linkedOrderId),
          note: noteParts.join(' · '),
        },
      ];
    });
    setUnmatchedItems((prev) => prev.filter((u) => u.key !== draft.key));
    setBindingKey(null);
    setBindingQuery('');
    setBindingHits([]);
  };

  useEffect(() => {
    if (!warehouseId || productQuery.trim().length < 2) {
      setProductHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiClient.searchWarehouseProducts({
          warehouseId,
          q: productQuery.trim(),
          limit: 12,
        });
        setProductHits(res.items);
      } catch {
        setProductHits([]);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [warehouseId, productQuery]);

  const addProductLine = (prod: WarehouseProductSearchItemDto) => {
    setLines((prev) => [
      ...prev,
      {
        key: `${prod.id}-${Date.now()}`,
        productId: prod.id,
        productName: prod.name,
        productSku: prod.sku,
        productUnit: prod.unit,
        purchaseOrderItemId: null,
        orderedQtySnapshot: null,
        qty: '1',
        unitPrice: prod.purchasePrice ?? '0.00',
        costSource: 'purchase_doc',
        manualAllocatedExtraCost: '0.00',
        isExtraToOrder: Boolean(linkedOrderId),
        note: '',
      },
    ]);
    setProductQuery('');
    setProductHits([]);
  };

  const totals = useMemo(() => {
    let totalUnits = 0;
    let totalSum = 0;
    let discrepanciesCount = 0;
    for (const l of lines) {
      const q = Number.parseFloat(l.qty);
      const p = Number.parseFloat(l.unitPrice);
      if (Number.isFinite(q) && q > 0) {
        totalUnits += q;
        if (Number.isFinite(p) && p >= 0) {
          totalSum += q * p;
        }
      }
      const diff = formatQtyDiff(l.qty, l.orderedQtySnapshot);
      if (l.isExtraToOrder || (diff && diff.delta !== 0)) {
        discrepanciesCount += 1;
      }
    }
    return {
      positionsCount: lines.length,
      totalUnits: Math.round(totalUnits * 1000) / 1000,
      totalSum: Math.round(totalSum * 100) / 100,
      discrepanciesCount,
    };
  }, [lines]);

  const buildPayload = () => ({
    supplierId: supplierId || null,
    purchaseOrderId: linkedOrderId,
    warehouseId,
    invoiceNumber: invoiceNumber.trim() || null,
    invoiceDate: invoiceDate.trim() || getTodayIsoDate(),
    discountAmount: preservedDiscountAmount,
    expenseAllocationMethod: preservedAllocationMethod,
    note: note.trim() || null,
    expenses: preservedExpenses,
    items: lines.map((l) => ({
      productId: l.productId,
      purchaseOrderItemId: l.purchaseOrderItemId,
      qty: l.qty.trim(),
      unitPrice: l.costSource === 'unknown' ? null : l.unitPrice.trim() || '0.00',
      costSource: l.costSource,
      manualAllocatedExtraCost:
        preservedAllocationMethod === 'manual' ? l.manualAllocatedExtraCost.trim() || '0.00' : null,
      isExtraToOrder: l.isExtraToOrder,
      note: l.note.trim() || null,
    })),
  });

  const handleSave = async (shouldPost: boolean) => {
    setError(null);
    setOverDeliveryPrompt(null);
    if (!warehouseId) {
      setError('Выберите склад приёмки.');
      return;
    }
    if (lines.length === 0) {
      setError('Добавьте хотя бы одну позицию в поступление.');
      return;
    }

    setSubmittingAction(shouldPost ? 'post' : 'draft');
    try {
      const payload = buildPayload();
      const existingId = createdDraftIdRef.current;
      const saved =
        existingId
          ? await apiClient.updatePurchaseReceipt(existingId, payload)
          : await apiClient.createPurchaseReceipt(payload);
      createdDraftIdRef.current = saved.id;

      if (!shouldPost) {
        onSaved(saved);
        return;
      }

      const posted = await apiClient.postPurchaseReceipt(saved.id, {
        confirmOverDelivery: false,
        overDeliveryNote: note.trim() || null,
      });
      onSaved(posted.document);
    } catch (err) {
      if (
        shouldPost &&
        createdDraftIdRef.current &&
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code === 'OVER_DELIVERY_CONFIRMATION_REQUIRED'
      ) {
        setOverDeliveryPrompt({
          receiptId: createdDraftIdRef.current,
          message: err.message,
          note: note.trim(),
        });
      } else {
        setError(
          err instanceof Error
            ? err.message
            : shouldPost
              ? 'Не удалось провести приёмку на склад'
              : 'Не удалось сохранить черновик поступления',
        );
      }
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleConfirmOverDeliveryPost = async () => {
    if (!overDeliveryPrompt) return;
    setError(null);
    setSubmittingAction('post');
    try {
      const posted = await apiClient.postPurchaseReceipt(overDeliveryPrompt.receiptId, {
        confirmOverDelivery: true,
        overDeliveryNote: overDeliveryPrompt.note.trim() || note.trim() || null,
      });
      setOverDeliveryPrompt(null);
      onSaved(posted.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось провести приёмку с расхождением');
    } finally {
      setSubmittingAction(null);
    }
  };

  const submitting = submittingAction !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div
        className="relative w-full max-w-5xl max-h-[94vh] flex flex-col rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden"
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current += 1;
          if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
            setDragActive(true);
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
          if (dragCounterRef.current === 0) {
            setDragActive(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragCounterRef.current = 0;
          setDragActive(false);
          const droppedFile = e.dataTransfer.files?.[0];
          if (droppedFile) {
            void handleRecognizeFile(droppedFile);
          }
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_RECOGNIZE_FILES}
          className="hidden"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            if (picked) {
              void handleRecognizeFile(picked);
            }
          }}
        />

        {dragActive && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-[var(--bg-surface)]/92 backdrop-blur-[2px] p-6 pointer-events-none">
            <div className="w-full max-w-md rounded-[12px] border-2 border-dashed border-[var(--text-primary)] bg-[var(--bg-elevated)] px-6 py-8 text-center space-y-2 shadow-lg">
              <Upload className="w-7 h-7 mx-auto text-[var(--text-primary)]" strokeWidth={ICON_STROKE} />
              <div className="text-[14px] font-medium text-[var(--text-primary)]">
                Отпустите файл для распознавания
              </div>
              <div className="text-[12px] text-[var(--text-muted)]">
                Фото, скриншот, PDF, XLSX, DOCX или CSV — DeepSeek выделит поставщика, номер, товары и количество
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-[var(--divider)]">
          <div>
            <h2 id="receipt-modal-title" className="text-[15px] font-medium text-[var(--text-primary)]">
              {mode === 'create'
                ? linkedOrderNumber
                  ? `Приёмка по заказу ${linkedOrderNumber}`
                  : 'Приёмка товара'
                : `Редактирование поступления ${initial?.receiptNumber ?? ''}`}
            </h2>
            {linkedOrderNumber ? (
              <div className="text-[11px] text-[var(--text-muted)]">
                Сверка факта с заказом {linkedOrderNumber} · Можно распознать накладную поставщика для проверки расхождений
              </div>
            ) : (
              <div className="text-[11px] text-[var(--text-muted)]">
                Перетащите файл, вставьте скрин (Ctrl+V) или нажмите «Распознать»
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={recognizing || submitting}
              onClick={() => fileInputRef.current?.click()}
              title="Распознать накладную или список товаров (фото, скрин, PDF, XLSX, DOCX, CSV)"
            >
              {recognizing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={ICON_STROKE} />
              ) : (
                <ScanLine className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              )}
              {recognizing ? 'Распознаём...' : 'Распознать'}
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-[var(--bg-hover-subtle)] text-[var(--text-muted)] cursor-pointer"
              aria-label="Закрыть"
            >
              <X className="w-4 h-4" strokeWidth={ICON_STROKE} />
            </button>
          </div>
        </div>

        <form
          ref={formScrollRef}
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave(canPost);
          }}
          className="flex-1 overflow-y-auto p-5 space-y-4"
        >
          {recognizing && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 flex items-center gap-2.5 text-[12.5px] text-[var(--text-primary)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--text-secondary)] shrink-0" strokeWidth={ICON_STROKE} />
              <span>
                {recognizingStatus ??
                  `Распознаём файл «${recognizingFileName}» — выделяем поставщика, номер, товары и количество...`}
              </span>
            </div>
          )}

          {recognitionError && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)] flex items-start justify-between gap-2">
              <span>{recognitionError}</span>
              <button
                type="button"
                onClick={() => setRecognitionError(null)}
                className="text-[var(--status-error)]/70 hover:text-[var(--status-error)] cursor-pointer shrink-0"
                aria-label="Скрыть ошибку"
              >
                <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
              </button>
            </div>
          )}

          {recognitionMeta && !recognizing && (
            <div
              className={`rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-[12px] space-y-1 ${
                !recognitionMeta.result.isProductDocument || recognitionMeta.result.items.length === 0
                  ? 'border-[var(--status-warn)]/40 bg-[var(--accent-amber-bg)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium">
                  {recognitionMeta.result.isProductDocument && recognitionMeta.result.items.length > 0 ? (
                    <CheckCircle2 className="w-4 h-4 text-[var(--status-ok)] shrink-0" strokeWidth={ICON_STROKE} />
                  ) : (
                    <FileText className="w-4 h-4 text-[var(--status-warn)] shrink-0" strokeWidth={ICON_STROKE} />
                  )}
                  <span>
                    {recognitionMeta.result.isProductDocument && recognitionMeta.result.items.length > 0
                      ? `Распознано из «${recognitionMeta.fileName}»: ${recognitionMeta.result.items.length} поз. (в каталоге найдено: ${recognitionMeta.matchedCount})`
                      : `Файл «${recognitionMeta.fileName}» не распознан как список товаров`}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {recognitionMeta.canRotate && lastRecognizedFileRef.current && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={recognizing || submitting}
                      onClick={() => {
                        if (!lastRecognizedFileRef.current) return;
                        const nextDeg = (manualRotationDeg + 90) % 360;
                        void handleRecognizeFile(lastRecognizedFileRef.current, {
                          rotationDeg: nextDeg,
                          replacePrevious: true,
                        });
                      }}
                      title="Повернуть страницу на 90° и распознать заново"
                    >
                      <RotateCw className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                      Повернуть 90°
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRecognitionMeta(null)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label="Скрыть сводку"
                  >
                    <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                  </button>
                </div>
              </div>
              {recognitionMeta.autoRotated && (
                <div className="text-[11px] text-[var(--text-muted)]">
                  Скан был повёрнут боком — автоматически выровнен перед распознаванием.
                </div>
              )}
              {recognitionMeta.result.documentSummary && (
                <div className="text-[var(--text-secondary)]">
                  {recognitionMeta.result.documentSummary}
                </div>
              )}
              {recognitionMeta.result.isProductDocument && recognitionMeta.result.items.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[var(--text-secondary)] tabular-nums">
                  {recognitionMeta.result.supplierName && (
                    <span>Поставщик в файле: {recognitionMeta.result.supplierName}</span>
                  )}
                  {recognitionMeta.result.invoiceNumber && (
                    <span>№ в файле: {recognitionMeta.result.invoiceNumber}</span>
                  )}
                  {Number.parseFloat(recognitionMeta.result.computedItemsTotal) > 0 && (
                    <span>Сумма строк: {fmtMoney(recognitionMeta.result.computedItemsTotal)}</span>
                  )}
                  {recognitionMeta.result.documentTotal && (
                    <span>Итого по документу: {fmtMoney(recognitionMeta.result.documentTotal)}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-error)]/30 bg-[var(--accent-rose-bg)] px-3 py-2 text-[12px] text-[var(--status-error)]">
              {error}
            </div>
          )}

          {/* Header fields */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <FieldSelect
                label="Поставщик"
                value={supplierId}
                disabled={Boolean(linkedOrderId)}
                onChange={(e) => setSupplierId(e.target.value)}
              >
                <option value="">Без поставщика</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </FieldSelect>
              {recognitionMeta?.result.supplierName && !supplierId && !linkedOrderId && (
                <div className="mt-1 text-[11px] text-[var(--status-warn)] truncate" title={recognitionMeta.result.supplierName}>
                  В файле: {recognitionMeta.result.supplierName}
                </div>
              )}
            </div>

            <FieldSelect
              label="Склад приёмки *"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </FieldSelect>

            <FieldInput
              label="Номер накладной / УПД"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="УПД-00142"
            />

            <FieldInput
              label="Дата приёмки"
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
            />
          </div>

          {/* Unmatched recognized items binding panel */}
          {unmatchedItems.length > 0 && (
            <div className="space-y-2.5 pt-3 border-t border-[var(--divider)]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    Распознано из файла — не найдено автоматически в каталоге ({unmatchedItems.length})
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Подберите товар из каталога — название, количество и цена сразу перенесутся в таблицу приёмки
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setUnmatchedItems([]);
                    setBindingKey(null);
                  }}
                >
                  Очистить
                </Button>
              </div>
              <div className="space-y-2">
                {unmatchedItems.map((draft) => {
                  const isPicking = bindingKey === draft.key;
                  return (
                    <div
                      key={draft.key}
                      className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/35 bg-[var(--accent-amber-bg)]/45 p-2.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                            {draft.item.rawName}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-[var(--text-secondary)] tabular-nums mt-0.5">
                            {draft.item.sku && <span>Арт.: {draft.item.sku}</span>}
                            <span>
                              Кол-во: {draft.item.qty} {draft.item.unit ?? 'шт'}
                            </span>
                            {draft.item.unitPrice && (
                              <span>Цена: {fmtMoney(draft.item.unitPrice)}</span>
                            )}
                            {draft.item.lineTotal && (
                              <span>Сумма: {fmtMoney(draft.item.lineTotal)}</span>
                            )}
                          </div>
                          {draft.item.description && (
                            <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                              {draft.item.description}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              if (isPicking) {
                                setBindingKey(null);
                                setBindingQuery('');
                                setBindingHits([]);
                              } else {
                                setBindingKey(draft.key);
                                setBindingQuery(
                                  draft.item.sku ||
                                    draft.item.rawName.split(/\s+/).slice(0, 3).join(' '),
                                );
                              }
                            }}
                          >
                            <Search className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                            {isPicking ? 'Скрыть поиск' : 'Подобрать товар'}
                          </Button>
                          <button
                            type="button"
                            onClick={() =>
                              setUnmatchedItems((prev) => prev.filter((u) => u.key !== draft.key))
                            }
                            className="p-1.5 rounded hover:bg-[var(--accent-rose-bg)] text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                            aria-label="Убрать позицию"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </button>
                        </div>
                      </div>

                      {draft.item.suggestedProducts && draft.item.suggestedProducts.length > 0 && (
                        <div className="pt-1 border-t border-[var(--status-warn)]/20 space-y-1">
                          <div className="text-[11px] text-[var(--text-muted)]">
                            Похожие в каталоге (выберите в 1 клик):
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {draft.item.suggestedProducts.map((cand) => (
                              <button
                                key={cand.id}
                                type="button"
                                onClick={() => bindUnmatchedToProduct(draft, cand)}
                                className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover-subtle)] px-2.5 py-1 text-left text-[11.5px] text-[var(--text-primary)] transition-colors cursor-pointer"
                              >
                                <span className="font-medium truncate max-w-[260px]">{cand.name}</span>
                                {cand.sku && (
                                  <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                                    {cand.sku}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {isPicking && (
                        <div className="space-y-1.5 pt-1">
                          <FieldInput
                            size="sm"
                            value={bindingQuery}
                            onChange={(e) => setBindingQuery(e.target.value)}
                            placeholder="Введите название, артикул или штрихкод из каталога..."
                            autoFocus
                          />
                          {(bindingSearching || bindingHits.length > 0) && (
                            <div className="max-h-44 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--divider)]">
                              {bindingSearching ? (
                                <div className="px-3 py-2 text-[12px] text-[var(--text-muted)]">
                                  Поиск...
                                </div>
                              ) : (
                                bindingHits.map((p) => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => bindUnmatchedToProduct(draft, p)}
                                    className="w-full text-left px-3 py-1.5 hover:bg-[var(--bg-hover-subtle)] flex items-center justify-between gap-2 cursor-pointer"
                                  >
                                    <div className="min-w-0">
                                      <div className="text-[12.5px] text-[var(--text-primary)] truncate">
                                        {p.name}
                                      </div>
                                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                        {p.sku ? `Арт. ${p.sku} · ` : ''}
                                        Остаток: {p.currentPhysicalQty ?? '0'} {p.unit}
                                      </div>
                                    </div>
                                    <span className="text-[11.5px] text-[var(--accent-blue-text)] shrink-0">
                                      Выбрать
                                    </span>
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Product Search */}
          <div className="space-y-2 pt-3 border-t border-[var(--divider)]">
            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
              Добавить позицию в приёмку
            </div>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={ICON_STROKE}
              />
              <FieldInput
                size="sm"
                className="pl-8"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder="Поиск товара по названию, артикулу или штрихкоду (от 2 символов)..."
              />
              {(searching || productHits.length > 0) && (
                <div className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-lg divide-y divide-[var(--divider)]">
                  {searching ? (
                    <div className="px-3 py-2 text-[12px] text-[var(--text-muted)]">Поиск...</div>
                  ) : (
                    productHits.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProductLine(p)}
                        className="w-full text-left px-3 py-2 hover:bg-[var(--bg-hover-subtle)] flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] text-[var(--text-primary)] truncate">
                            {p.name}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {p.sku ? `Арт. ${p.sku} · ` : ''}
                            Остаток: {p.currentPhysicalQty ?? '0'} {p.unit}
                            {p.purchasePrice ? ` · Посл. закуп: ${p.purchasePrice} ₽` : ''}
                          </div>
                        </div>
                        <Plus className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={ICON_STROKE} />
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Lines Table */}
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-[var(--divider)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  <th className="py-2 px-3 font-medium">Товар</th>
                  {linkedOrderId && (
                    <th className="py-2 px-2 font-medium text-right w-[96px]">Заказано</th>
                  )}
                  <th className="py-2 px-2 font-medium w-[100px]">Кол-во</th>
                  {linkedOrderId && (
                    <th className="py-2 px-2 font-medium text-right w-[105px]">Расхождение</th>
                  )}
                  <th className="py-2 px-2 font-medium w-[116px]">Цена (₽)</th>
                  <th className="py-2 px-2 font-medium text-right w-[115px]">Сумма</th>
                  <th className="py-2 px-2 w-[36px]" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--divider)]">
                {lines.length === 0 ? (
                  <tr>
                    <td
                      colSpan={linkedOrderId ? 7 : 5}
                      className="py-6 text-center text-[var(--text-muted)]"
                    >
                      Добавьте товары вручную или перетащите накладную для распознавания.
                    </td>
                  </tr>
                ) : (
                  lines.map((line) => {
                    const q = Number.parseFloat(line.qty);
                    const p = Number.parseFloat(line.unitPrice);
                    const lineSum =
                      Number.isFinite(q) && q > 0 && Number.isFinite(p) && p >= 0 ? q * p : null;
                    const diff = linkedOrderId
                      ? formatQtyDiff(line.qty, line.orderedQtySnapshot)
                      : null;

                    return (
                      <tr key={line.key}>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[var(--text-primary)]">
                            {line.productName}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                            {line.productSku && <span>{line.productSku}</span>}
                            {line.isExtraToOrder && (
                              <StatusText tone="warn">Вне заказа</StatusText>
                            )}
                            {line.note && <span className="truncate max-w-[320px]">{line.note}</span>}
                          </div>
                        </td>
                        {linkedOrderId && (
                          <td className="py-2 px-2 text-right tabular-nums text-[var(--text-secondary)]">
                            {line.orderedQtySnapshot ?? '—'}
                          </td>
                        )}
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.qty}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x) =>
                                  x.key === line.key ? { ...x, qty: e.target.value } : x,
                                ),
                              )
                            }
                          />
                        </td>
                        {linkedOrderId && (
                          <td className="py-2 px-2 text-right tabular-nums">
                            {line.isExtraToOrder ? (
                              <StatusText tone="warn">Вне заказа</StatusText>
                            ) : diff ? (
                              <StatusText tone={diff.tone}>{diff.label}</StatusText>
                            ) : (
                              '—'
                            )}
                          </td>
                        )}
                        <td className="py-2 px-2">
                          <FieldInput
                            size="sm"
                            value={line.unitPrice}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x) =>
                                  x.key === line.key
                                    ? {
                                        ...x,
                                        unitPrice: e.target.value,
                                        costSource:
                                          e.target.value.trim() === '' ? 'unknown' : 'purchase_doc',
                                      }
                                    : x,
                                ),
                              )
                            }
                            placeholder="0.00"
                          />
                        </td>
                        <td className="py-2 px-2 text-right font-medium tabular-nums text-[var(--text-primary)]">
                          {lineSum !== null ? fmtMoney(lineSum) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((x) => x.key !== line.key))}
                            className="p-1 rounded hover:bg-[var(--accent-rose-bg)] text-[var(--text-muted)] hover:text-[var(--status-error)] cursor-pointer"
                            aria-label="Удалить строку"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {lines.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)] tabular-nums">
                <span>Позиций: <strong className="text-[var(--text-primary)]">{totals.positionsCount}</strong></span>
                <span>Всего ед.: <strong className="text-[var(--text-primary)]">{totals.totalUnits}</strong></span>
                {linkedOrderId && totals.discrepanciesCount > 0 && (
                  <StatusText tone="warn">
                    Расхождений с заказом: {totals.discrepanciesCount}
                  </StatusText>
                )}
              </div>
              <div className="text-[13px] font-semibold tabular-nums text-[var(--text-primary)]">
                Итого: {fmtMoney(totals.totalSum)}
              </div>
            </div>
          )}

          {overDeliveryPrompt && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-warn)]/45 bg-[var(--accent-amber-bg)] p-3.5 space-y-2.5">
              <div className="flex items-start gap-2 text-[12.5px] text-[var(--text-primary)]">
                <AlertTriangle className="w-4 h-4 text-[var(--status-warn)] shrink-0 mt-0.5" strokeWidth={ICON_STROKE} />
                <div>
                  <div className="font-medium">Зафиксировано расхождение с заказом</div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                    {overDeliveryPrompt.message}
                  </div>
                </div>
              </div>
              <FieldInput
                size="sm"
                label="Комментарий по расхождению (необязательно)"
                value={overDeliveryPrompt.note}
                onChange={(e) =>
                  setOverDeliveryPrompt((prev) => (prev ? { ...prev, note: e.target.value } : null))
                }
                placeholder="Например: поставщик довезли сверх заказа по согласованию"
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setOverDeliveryPrompt(null)}
                  disabled={submitting}
                >
                  Отмена
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => void handleConfirmOverDeliveryPost()}
                  disabled={submitting}
                >
                  Подтвердить и принять на склад
                </Button>
              </div>
            </div>
          )}

          {/* Note moved to bottom right before action buttons */}
          <div className="pt-2 border-t border-[var(--divider)]">
            <FieldInput
              label="Примечание"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Комментарий к приёмке или расхождениям"
            />
          </div>

          {unmatchedItems.length > 0 && (
            <div className="text-[11.5px] text-[var(--status-warn)]">
              Остались непривязанные позиции из файла ({unmatchedItems.length} шт.) — они не попадут на остатки, пока не выбрать для них товар из каталога.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-[var(--divider)]">
            <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
              Отмена
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={submitting}
              onClick={() => void handleSave(false)}
            >
              {submittingAction === 'draft'
                ? 'Сохранение...'
                : mode === 'create'
                  ? 'Сохранить черновик'
                  : 'Сохранить изменения'}
            </Button>
            {canPost && (
              <Button
                type="submit"
                variant="primary"
                disabled={submitting}
              >
                <Check className="w-4 h-4" strokeWidth={2} />
                {submittingAction === 'post' ? 'Принимаем на склад...' : 'Принять на склад'}
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
