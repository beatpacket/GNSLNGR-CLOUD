import { Router } from 'express';
import {
  addProductBarcodeBodySchema,
  catalogProductsQuerySchema,
  createOperationalProductBodySchema,
  createProductVariantBodySchema,
  productBarcodeIdParamSchema,
  productIdParamSchema,
  setProductAttributesBodySchema,
  updateOperationalProductBodySchema,
  updateProductPriceBodySchema,
  updateStrategicRoleBodySchema,
} from '../../../../shared/index.ts';
import {
  getProductStrategicRoleHistory,
  updateProductStrategicRole,
} from '../../services/analytics-stage2b42.service.ts';
import { AppError } from '../../services/auth.service.ts';
import {
  addProductBarcode,
  archiveOperationalProduct,
  createOperationalProduct,
  createProductVariant,
  deleteProductBarcode,
  getOperationalProductProfile,
  restoreOperationalProduct,
  setPrimaryProductBarcode,
  setProductAttributeValues,
  updateOperationalProduct,
  updateProductRetailPrice,
} from '../../services/products-operational.service.ts';
import {
  getCatalogFilters,
  getCatalogProductDetail,
  getCatalogProductsList,
} from '../../services/products.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';
import { requireOwnerOrAdmin } from './analytics.routes.ts';

export const productsRouter = Router();

productsRouter.use(requireAuth);
productsRouter.use(requirePermission('products.read'));

function buildActor(req: AuthenticatedRequest) {
  return {
    actorUserId: req.authUser!.id,
    userPermissions: req.authUser!.permissions,
    requestId: req.requestId,
  };
}

productsRouter.get(
  '/filters',
  asyncHandler(async (_req, res) => {
    const filters = await getCatalogFilters();
    res.json(filters);
  }),
);

productsRouter.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const query = catalogProductsQuerySchema.parse(req.query);
    const result = await getCatalogProductsList(query, req.authUser!.permissions);
    res.json(result);
  }),
);

productsRouter.post(
  '/',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createOperationalProductBodySchema.parse(req.body ?? {});
    const created = await createOperationalProduct(body, buildActor(req));
    res.status(201).json(created);
  }),
);

productsRouter.get(
  '/:id/profile',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const profile = await getOperationalProductProfile(id, req.authUser!.permissions);
    res.json(profile);
  }),
);

productsRouter.get(
  '/:id/strategic-role/history',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const result = await getProductStrategicRoleHistory(id);
    res.json(result);
  }),
);

productsRouter.patch(
  '/:id/strategic-role',
  requireOwnerOrAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = updateStrategicRoleBodySchema.parse(req.body ?? {});
    const user = req.authUser;
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    const result = await updateProductStrategicRole({
      productId: id,
      body,
      actorUserId: user.id,
      requestId: req.requestId,
    });
    res.json(result);
  }),
);

productsRouter.post(
  '/:id/restore',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const restored = await restoreOperationalProduct(id, buildActor(req));
    res.json(restored);
  }),
);

productsRouter.post(
  '/:id/variants',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = createProductVariantBodySchema.parse(req.body ?? {});
    const variant = await createProductVariant(id, body, buildActor(req));
    res.status(201).json(variant);
  }),
);

productsRouter.put(
  '/:id/attributes',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = setProductAttributesBodySchema.parse(req.body ?? {});
    const updated = await setProductAttributeValues(id, body, buildActor(req));
    res.json(updated);
  }),
);

productsRouter.post(
  '/:id/barcodes',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = addProductBarcodeBodySchema.parse(req.body ?? {});
    const barcodes = await addProductBarcode(id, body, buildActor(req));
    res.status(201).json({ items: barcodes });
  }),
);

productsRouter.patch(
  '/:id/barcodes/:barcodeId/primary',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id, barcodeId } = productBarcodeIdParamSchema.parse(req.params);
    const barcodes = await setPrimaryProductBarcode(id, barcodeId, buildActor(req));
    res.json({ items: barcodes });
  }),
);

productsRouter.delete(
  '/:id/barcodes/:barcodeId',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id, barcodeId } = productBarcodeIdParamSchema.parse(req.params);
    const barcodes = await deleteProductBarcode(id, barcodeId, buildActor(req));
    res.json({ items: barcodes });
  }),
);

productsRouter.post(
  '/:id/prices',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = updateProductPriceBodySchema.parse(req.body ?? {});
    const result = await updateProductRetailPrice(id, body, buildActor(req));
    res.status(201).json(result);
  }),
);

productsRouter.patch(
  '/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const body = updateOperationalProductBodySchema.parse(req.body ?? {});
    const updated = await updateOperationalProduct(id, body, buildActor(req));
    res.json(updated);
  }),
);

productsRouter.delete(
  '/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = productIdParamSchema.parse(req.params);
    const archived = await archiveOperationalProduct(id, buildActor(req));
    res.json(archived);
  }),
);

productsRouter.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const detail = await getCatalogProductDetail(
      String(req.params['id'] || ''),
      req.authUser!.permissions,
    );
    res.json(detail);
  }),
);


