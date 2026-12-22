import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { CloudShopSecurityError } from '../backend/src/integrations/cloudshop/errors.ts';
import { validateAndBuildReadOnlyTarget } from '../backend/src/integrations/cloudshop/security.ts';

const REPO_ROOT = process.cwd();

function collectSourceFiles(relPaths: string[]): string[] {
  const results: string[] = [];

  function walk(absPath: string): void {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      if (/\.(ts|tsx|js|mjs|cjs)$/i.test(absPath)) {
        results.push(absPath);
      }
      return;
    }
    if (!stat.isDirectory()) return;

    for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      walk(path.join(absPath, entry.name));
    }
  }

  for (const rel of relPaths) {
    walk(path.join(REPO_ROOT, rel));
  }
  return results;
}

test('BR-084 static guard: connect-api.cloudshop.ru is isolated strictly to backend/src/integrations/cloudshop/security.ts', () => {
  const files = collectSourceFiles(['backend/src', 'frontend/src', 'shared', 'server.ts']);
  const allowedRelPaths = new Set(['backend/src/integrations/cloudshop/security.ts']);
  const violations: string[] = [];

  for (const absFile of files) {
    const rel = path.relative(REPO_ROOT, absFile).replaceAll(path.sep, '/');
    const content = fs.readFileSync(absFile, 'utf8');
    if (content.includes('connect-api.cloudshop.ru') && !allowedRelPaths.has(rel)) {
      violations.push(rel);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found unauthorized references to connect-api.cloudshop.ru outside CloudShop integration security module: ${violations.join(', ')}`,
  );
});

test('BR-084 static guard: CLOUDSHOP_API_TOKEN never leaks into frontend, shared, or operational ERP services', () => {
  const files = collectSourceFiles(['backend/src', 'frontend/src', 'shared', 'server.ts']);
  const allowedRelPaths = new Set([
    'backend/src/infrastructure/config/env.ts',
    'backend/src/integrations/cloudshop/client.ts',
  ]);
  const violations: string[] = [];

  for (const absFile of files) {
    const rel = path.relative(REPO_ROOT, absFile).replaceAll(path.sep, '/');
    const content = fs.readFileSync(absFile, 'utf8');
    if (content.includes('CLOUDSHOP_API_TOKEN') && !allowedRelPaths.has(rel)) {
      violations.push(rel);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found unauthorized references to CLOUDSHOP_API_TOKEN: ${violations.join(', ')}`,
  );
});

test('BR-084 static guard: Stage 3 operational ERP services have zero dependency on integrations/cloudshop', () => {
  const operationalCoreFiles = [
    'backend/src/services/stock-reversal.service.ts',
    'backend/src/services/document-lifecycle.service.ts',
    'backend/src/services/fifo-cost.service.ts',
    'backend/src/services/pre-cutover-cleanup.service.ts',
    'backend/src/repositories/document-sequences.repository.ts',
    'backend/src/repositories/audit.repository.ts',
    'backend/src/services/catalog-dictionaries.service.ts',
    'backend/src/repositories/catalog-dictionaries.repository.ts',
    'backend/src/api/routes/catalog-dictionaries.routes.ts',
    'backend/src/services/products-operational.service.ts',
    'backend/src/repositories/products-operational.repository.ts',
    'backend/src/api/routes/products.routes.ts',
  ];

  for (const rel of operationalCoreFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(
      content.includes('integrations/cloudshop'),
      false,
      `${rel} must not depend on integrations/cloudshop`,
    );
  }
});

test('BR-084 runtime guard: CloudShop READ ONLY target validator rejects all mutating HTTP methods and non-allowlisted paths', () => {
  for (const forbiddenMethod of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    assert.throws(
      () => validateAndBuildReadOnlyTarget(forbiddenMethod, '/product'),
      (err: unknown) =>
        err instanceof CloudShopSecurityError && err.code === 'FORBIDDEN_METHOD',
      `Expected ${forbiddenMethod} to be blocked`,
    );
  }

  assert.throws(
    () => validateAndBuildReadOnlyTarget('GET', '/documents/sales/create'),
    (err: unknown) => err instanceof CloudShopSecurityError && err.code === 'FORBIDDEN_ROUTE',
  );

  assert.throws(
    () => validateAndBuildReadOnlyTarget('GET', 'https://evil.example.com/product'),
    (err: unknown) =>
      err instanceof CloudShopSecurityError && err.code === 'BASE_URL_OVERRIDE_FORBIDDEN',
  );
});
