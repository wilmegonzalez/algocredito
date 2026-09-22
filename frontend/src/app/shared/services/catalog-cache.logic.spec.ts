import {
  CACHEABLE_CATALOGS,
  CATALOG_TTL_MS,
  NEVER_CACHEABLE,
  catalogKey,
  isCacheable,
  isFresh,
  keysToInvalidate
} from './catalog-cache.logic';

describe('catalog-cache.logic', () => {
  it('solo admite catálogos', () => {
    for (const catalog of CACHEABLE_CATALOGS) {
      expect(isCacheable(catalog)).toBeTrue();
    }
  });

  it('nunca cachea préstamos, pagos, cuotas ni saldos', () => {
    for (const name of NEVER_CACHEABLE) {
      expect(isCacheable(name)).toBeFalse();
    }
  });

  it('separa las entradas por empresa', () => {
    const first = catalogKey({
      catalog: 'branches', tenantId: 'org-1', branchScope: 'ALL'
    });
    const second = catalogKey({
      catalog: 'branches', tenantId: 'org-2', branchScope: 'ALL'
    });
    expect(first).not.toBe(second);
  });

  it('separa las entradas por sucursal activa', () => {
    const all = catalogKey({
      catalog: 'branches', tenantId: 'org-1', branchScope: 'ALL'
    });
    const one = catalogKey({
      catalog: 'branches', tenantId: 'org-1', branchScope: 'branch-1'
    });
    expect(all).not.toBe(one);
  });

  it('acierta aunque los parámetros vengan en otro orden', () => {
    const first = catalogKey({
      catalog: 'branches',
      tenantId: 'org-1',
      branchScope: 'ALL',
      params: { page: 1, limit: 50 }
    });
    const second = catalogKey({
      catalog: 'branches',
      tenantId: 'org-1',
      branchScope: 'ALL',
      params: { limit: 50, page: 1 }
    });
    expect(first).toBe(second);
  });

  it('distingue parámetros distintos', () => {
    const first = catalogKey({
      catalog: 'branches',
      tenantId: 'org-1',
      branchScope: 'ALL',
      params: { includeArchived: false }
    });
    const second = catalogKey({
      catalog: 'branches',
      tenantId: 'org-1',
      branchScope: 'ALL',
      params: { includeArchived: true }
    });
    expect(first).not.toBe(second);
  });

  it('caduca al cumplirse el tiempo de vida', () => {
    const stored = { storedAt: 1_000_000 };
    expect(isFresh(stored, 1_000_000)).toBeTrue();
    expect(isFresh(stored, 1_000_000 + CATALOG_TTL_MS - 1)).toBeTrue();
    expect(isFresh(stored, 1_000_000 + CATALOG_TTL_MS)).toBeFalse();
  });

  it('trata como caducado lo guardado en el futuro', () => {
    // Un reloj corregido hacia atrás no debe congelar un catálogo.
    expect(isFresh({ storedAt: 2_000_000 }, 1_000_000)).toBeFalse();
  });

  it('invalida solo el catálogo modificado', () => {
    const keys = [
      'branches|org-1|ALL|',
      'branches|org-1|branch-1|',
      'loan-products|org-1|ALL|'
    ];
    expect(keysToInvalidate(keys, 'branches')).toEqual([
      'branches|org-1|ALL|',
      'branches|org-1|branch-1|'
    ]);
    expect(keysToInvalidate(keys, 'loan-products')).toEqual([
      'loan-products|org-1|ALL|'
    ]);
  });
});
