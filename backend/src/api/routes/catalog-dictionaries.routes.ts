import { Router } from 'express';
import {
  attributeListQuerySchema,
  brandListQuerySchema,
  catalogDictionaryIdParamSchema,
  categoryListQuerySchema,
  createAttributeBodySchema,
  createBrandBodySchema,
  createCategoryBodySchema,
  updateAttributeBodySchema,
  updateBrandBodySchema,
  updateCategoryBodySchema,
} from '../../../../shared/index.ts';
import {
  archiveCatalogAttribute,
  archiveCatalogBrand,
  archiveCatalogCategory,
  createCatalogAttribute,
  createCatalogBrand,
  createCatalogCategory,
  getCatalogAttributes,
  getCatalogBrands,
  getCatalogCategoriesAdmin,
  updateCatalogAttribute,
  updateCatalogBrand,
  updateCatalogCategory,
} from '../../services/catalog-dictionaries.service.ts';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.middleware.ts';
import { asyncHandler } from '../middleware/error-handler.ts';

export const catalogDictionariesRouter = Router();

catalogDictionariesRouter.use(requireAuth);
catalogDictionariesRouter.use(requirePermission('products.read'));

function buildActor(req: AuthenticatedRequest) {
  return {
    actorUserId: req.authUser!.id,
    userPermissions: req.authUser!.permissions,
    requestId: req.requestId,
  };
}

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

catalogDictionariesRouter.get(
  '/brands',
  asyncHandler(async (req, res) => {
    const query = brandListQuerySchema.parse(req.query);
    const result = await getCatalogBrands(query);
    res.json(result);
  }),
);

catalogDictionariesRouter.post(
  '/brands',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createBrandBodySchema.parse(req.body ?? {});
    const created = await createCatalogBrand(body, buildActor(req));
    res.status(201).json(created);
  }),
);

catalogDictionariesRouter.patch(
  '/brands/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const body = updateBrandBodySchema.parse(req.body ?? {});
    const updated = await updateCatalogBrand(id, body, buildActor(req));
    res.json(updated);
  }),
);

catalogDictionariesRouter.delete(
  '/brands/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const archived = await archiveCatalogBrand(id, buildActor(req));
    res.json(archived);
  }),
);

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

catalogDictionariesRouter.get(
  '/categories',
  asyncHandler(async (req, res) => {
    const query = categoryListQuerySchema.parse(req.query);
    const result = await getCatalogCategoriesAdmin(query);
    res.json(result);
  }),
);

catalogDictionariesRouter.post(
  '/categories',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createCategoryBodySchema.parse(req.body ?? {});
    const created = await createCatalogCategory(body, buildActor(req));
    res.status(201).json(created);
  }),
);

catalogDictionariesRouter.patch(
  '/categories/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const body = updateCategoryBodySchema.parse(req.body ?? {});
    const updated = await updateCatalogCategory(id, body, buildActor(req));
    res.json(updated);
  }),
);

catalogDictionariesRouter.delete(
  '/categories/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const archived = await archiveCatalogCategory(id, buildActor(req));
    res.json(archived);
  }),
);

// ---------------------------------------------------------------------------
// Product Attributes
// ---------------------------------------------------------------------------

catalogDictionariesRouter.get(
  '/attributes',
  asyncHandler(async (req, res) => {
    const query = attributeListQuerySchema.parse(req.query);
    const result = await getCatalogAttributes(query);
    res.json(result);
  }),
);

catalogDictionariesRouter.post(
  '/attributes',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = createAttributeBodySchema.parse(req.body ?? {});
    const created = await createCatalogAttribute(body, buildActor(req));
    res.status(201).json(created);
  }),
);

catalogDictionariesRouter.patch(
  '/attributes/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const body = updateAttributeBodySchema.parse(req.body ?? {});
    const updated = await updateCatalogAttribute(id, body, buildActor(req));
    res.json(updated);
  }),
);

catalogDictionariesRouter.delete(
  '/attributes/:id',
  requirePermission('products.write'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { id } = catalogDictionaryIdParamSchema.parse(req.params);
    const archived = await archiveCatalogAttribute(id, buildActor(req));
    res.json(archived);
  }),
);
