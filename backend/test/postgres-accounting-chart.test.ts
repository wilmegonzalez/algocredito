import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Plan de cuentas jerárquico y configuración contable (138), contra
 * PostgreSQL real:
 *
 *   1. la siembra es determinista: dos empresas reciben exactamente el árbol
 *      de la plantilla RD_LENDING_SME, y volver a aplicarla no crea nada;
 *   2. cada empresa ve y escribe solo su catálogo y su configuración;
 *   3. jerarquía: nivel calculado, misma clase que el padre, padre
 *      agrupador, código bajo el del padre;
 *   4. códigos duplicados rechazados, en el servicio y en la base;
 *   5. contracuentas de naturaleza distinta a su clase;
 *   6. solo hojas posteables reciben movimientos, roles y mapeos;
 *   7. desactivación ordenada (hijos antes que padre, nunca la raíz);
 *   8. una cuenta con historia o configuración no se borra ni cambia de
 *      naturaleza, posteo ni moneda; una del sistema no se borra;
 *   9. configuración: inicialización única, bloqueos tras el primer asiento,
 *      plantillas inmutables, restricción de moneda;
 *  10. la API por HTTP con permisos separados para ver, configurar y
 *      administrar el catálogo.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Failure = { code?: string; message?: string; status?: number };

async function rejectsCode(work: Promise<unknown>, expected: string) {
  let failure: Failure | undefined;
  try {
    await work;
  } catch (error) {
    failure = error as Failure;
  }
  assert.ok(failure, `se esperaba ${expected} y la operación terminó bien`);
  const got = failure?.message?.startsWith('ACCOUNTING_') ? failure.message : failure?.code;
  assert.equal(got, expected, `se esperaba ${expected}; llegó ${JSON.stringify(failure)}`);
}

test('PostgreSQL: plan de cuentas jerárquico y configuración contable', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const accountingRepository = await import('../src/modules/accounting/accounting.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');

  let a: CashFixture;
  let b: CashFixture;
  const bareTenant = randomUUID();
  const bareOwner = randomUUID();

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 138);
    a = await seedCashTenant(setup, { label: 'PlanA' });
    b = await seedCashTenant(setup, { label: 'PlanB' });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const tenantId of [a.tenantId, b.tenantId, bareTenant]) {
        await purgeTenant(cleanup, tenantId);
      }
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, b].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId]).concat(bareOwner)]
      );
    } finally {
      // El pool lo cierra la prueba HTTP de este archivo, que corre después.
      cleanup.release();
    }
  });

  const owner = (fixture: CashFixture, body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params }) as unknown as Request;
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withBranch(fixture, () => withTenant(fixture.tenantId, (client) => client.query(sql, params)));
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, 'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [fixture.tenantId, code])).rows[0].id as string;
  const account = async (fixture: CashFixture, code: string) =>
    (await q(fixture, 'SELECT * FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [fixture.tenantId, code])).rows[0];

  /** Fondeo real de bóveda: deja líneas en el mayor (asientos). */
  async function fundVault(fixture: CashFixture, amount: number) {
    await withBranch(fixture, () => vaultService.fundVault(owner(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, amount,
      lines: [note(fixture, '1000.00', amount / 1000)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
  }
  await withBranch(a, () => vaultDayService.openVaultDay(owner(a, {
    branchId: a.branchId, currency: a.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
  })));
  await fundVault(a, 1000);

  await t.test('1. la siembra es determinista y coincide con la plantilla', async () => {
    const tree = (fixture: CashFixture) => q(fixture, `
      SELECT cuenta.code, padre.code AS parent, cuenta.level, cuenta.name, cuenta.account_type,
             cuenta.normal_balance, cuenta.allows_posting, cuenta.controlled_by,
             cuenta.currency_restriction, cuenta.is_system, cuenta.accounting_profile
        FROM accounting_chart_of_accounts cuenta
        LEFT JOIN accounting_chart_of_accounts padre
          ON padre.tenant_id = cuenta.tenant_id AND padre.id = cuenta.parent_id
       WHERE cuenta.tenant_id = $1
       ORDER BY cuenta.code`, [fixture.tenantId]).then((result) => result.rows);
    const treeA = await tree(a);
    const treeB = await tree(b);
    assert.equal(treeA.length, 97);
    assert.deepEqual(treeA, treeB, 'dos empresas nuevas reciben el mismo árbol');

    const template = (await q(a, `
      SELECT code, parent_code AS parent, level, name, account_type, normal_balance,
             allows_posting, controlled_by, currency_restriction,
             true AS is_system, profile AS accounting_profile
        FROM accounting_chart_template_accounts
       WHERE profile = 'RD_LENDING_SME' AND edition = '2026.2'
       ORDER BY code`)).rows;
    assert.deepEqual(treeA, template, 'el árbol es exactamente la plantilla vigente (2026.2)');

    const roots = treeA.filter((row) => row.parent === null).map((row) => [row.code, row.name, row.account_type]);
    assert.deepEqual(roots, [
      ['1', 'Activo', 'ASSET'], ['2', 'Pasivo', 'LIABILITY'], ['3', 'Patrimonio', 'EQUITY'],
      ['4', 'Ingresos', 'INCOME'], ['5', 'Gastos', 'EXPENSE']
    ]);
    // Las cuentas controladas por su subledger son las mismas que resuelven
    // los mapeos y roles por defecto (1110 y 1195 incluidas).
    assert.deepEqual(
      treeA.filter((row) => row.controlled_by).map((row) => `${row.code}:${row.controlled_by}`),
      ['1100:CASH', '1105:CASH', '1108:CASH', '1110:CASH', '1120:BANK', '1195:CASH', '1200:LOANS']
    );

    const settings = await withTenant(a.tenantId, (client) => accountingRepository.settings(client, a.tenantId));
    assert.equal(settings.accountingProfile, 'RD_LENDING_SME');
    assert.equal(settings.templateEdition, '2026.2');
    assert.equal(settings.baseCurrency, 'DOP');
    assert.equal(settings.fiscalYearStartMonth, 1);
    assert.equal(settings.accountingFramework, 'IFRS_FOR_SMES');
    assert.equal(settings.timezone, 'America/Santo_Domingo');
    assert.ok(settings.initializedAt);

    // Idempotente: volver a aplicarla no crea ni cambia nada.
    const again = await withBranch(a, () => withTenant(a.tenantId, (client) => accountingRepository.initializeAccounting(client, {
      tenantId: a.tenantId, actorId: a.ownerId, profile: 'RD_LENDING_SME', baseCurrency: 'DOP',
      timezone: 'America/Santo_Domingo', fiscalYearStartMonth: null, framework: null, frameworkEdition: null
    })));
    assert.equal(again, 0);
    assert.deepEqual(await tree(a), treeA);
  });

  await t.test('2. cada empresa ve y escribe solo su catálogo y su configuración', async () => {
    const listA = await withBranch(a, async () => accountingService.listAccounts(owner(a))) as Array<{ id: string }>;
    const listB = await withBranch(b, async () => accountingService.listAccounts(owner(b))) as Array<{ id: string }>;
    const idsA = new Set(listA.map((row) => row.id));
    assert.ok(listB.every((row) => !idsA.has(row.id)), 'B no ve cuentas de A');
    assert.equal((await q(b, 'SELECT count(*)::int AS n FROM accounting_chart_of_accounts WHERE tenant_id=$1', [a.tenantId])).rows[0].n, 0);
    assert.equal((await q(b, 'SELECT count(*)::int AS n FROM accounting_settings')).rows[0].n, 1);
    // Escribir en otra empresa: la guarda ni siquiera ve el padre ajeno, y la
    // política rechaza la fila aunque la guarda no existiera.
    const rootA = await accountId(a, '5');
    await assert.rejects(
      q(b, `INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
            VALUES ($1,$2,'5999','Intrusa','EXPENSE','DEBIT',$3)`, [a.tenantId, rootA, b.ownerId]),
      /row-level security|ACCOUNTING_ACCOUNT_PARENT_NOT_FOUND/
    );
    await assert.rejects(
      q(b, `INSERT INTO accounting_settings (tenant_id, accounting_profile, template_edition, base_currency,
              accounting_framework, accounting_framework_edition, timezone)
            VALUES ($1,'RD_LENDING_SME','2026.1','DOP','IFRS_FOR_SMES','2015','America/Santo_Domingo')`, [randomUUID()]),
      /row-level security/
    );
    await assert.rejects(
      q(b, `UPDATE accounting_settings SET fiscal_year_start_month = 6 WHERE tenant_id = $1 RETURNING tenant_id`, [a.tenantId])
        .then((result) => { if (result.rowCount === 0) throw new Error('row-level security: 0 filas'); }),
      /row-level security/
    );
  });

  await t.test('3. jerarquía: nivel, clase, padre agrupador y código bajo el padre', async () => {
    const admin = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '53'), code: '531', name: 'Gastos de oficina', isPostable: false
    }))) as any;
    assert.equal(admin.level, 3);
    assert.equal(admin.accountClass, 'EXPENSE');
    assert.equal(admin.isPostable, false);
    assert.equal(admin.isSystem, false);
    assert.equal(admin.accountingProfile, 'CUSTOM');
    const leaf = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: admin.id, code: '5311', name: 'Papelería'
    }))) as any;
    assert.equal(leaf.level, 4);
    assert.equal(leaf.normalSide, 'DEBIT', 'la naturaleza por defecto es la de la clase');
    assert.equal(leaf.parentId, admin.id);

    await rejectsCode(withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '53'), code: '6300', name: 'Fuera de su rama'
    }))), 'ACCOUNTING_ACCOUNT_CODE_PREFIX');
    await rejectsCode(withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '5300'), code: '53001', name: 'Bajo una posteable'
    }))), 'ACCOUNTING_ACCOUNT_PARENT_POSTABLE');
    // La base lo repite con el rol de la aplicación.
    await rejectsCode(q(a, `INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
      VALUES ($1,$2,'53002','Bajo posteable','EXPENSE','DEBIT',$3)`, [a.tenantId, await accountId(a, '5300'), a.ownerId]),
    'ACCOUNTING_ACCOUNT_PARENT_POSTABLE');
    await rejectsCode(q(a, `INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
      VALUES ($1,$2,'5391','Otra clase','INCOME','CREDIT',$3)`, [a.tenantId, await accountId(a, '53'), a.ownerId]),
    'ACCOUNTING_ACCOUNT_CLASS_MISMATCH');
    // Un nivel inventado se corrige: lo fija el padre.
    await q(a, `INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by, level)
      VALUES ($1,$2,'5312','Mensajería','EXPENSE','DEBIT',$3,9)`, [a.tenantId, admin.id, a.ownerId]);
    assert.equal((await account(a, '5312')).level, 4);
    // Compatibilidad con el backend anterior: sin padre, cuelga de la raíz.
    await q(a, `INSERT INTO accounting_chart_of_accounts (tenant_id, code, name, account_type, normal_balance, created_by)
      VALUES ($1,'5980','Heredada sin padre','EXPENSE','DEBIT',$2)`, [a.tenantId, a.ownerId]);
    const legacy = await account(a, '5980');
    assert.equal(legacy.parent_id, await accountId(a, '5'));
    assert.equal(legacy.level, 2);
    // Solo la raíz de cada clase no tiene padre.
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET parent_id = NULL WHERE tenant_id=$1 AND code='5311'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_PARENT_REQUIRED');
    // Una cuenta del sistema no cambia de lugar; una propia sin hijos sí.
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Gastos administrativos', isActive: true, parentId: admin.id
    }, { accountId: await accountId(a, '5300') }))), 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    const moved = await withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Mensajería', isActive: true, parentId: await accountId(a, '53')
    }, { accountId: await accountId(a, '5312') }))) as any;
    assert.equal(moved.level, 3);
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Gastos de oficina', isActive: true, parentId: await accountId(a, '59')
    }, { accountId: admin.id }))), 'ACCOUNTING_ACCOUNT_CODE_PREFIX');
  });

  await t.test('4. códigos duplicados: rechazados en el servicio y en la base; libres entre empresas', async () => {
    await rejectsCode(withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '53'), code: '5300', name: 'Repetida'
    }))), 'ACCOUNTING_ACCOUNT_CODE_DUPLICATE');
    await assert.rejects(
      q(a, `INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
            VALUES ($1,$2,'5300','Repetida','EXPENSE','DEBIT',$3)`, [a.tenantId, await accountId(a, '53'), a.ownerId]),
      (error: Failure) => error.code === '23505'
    );
    // El código es texto: «0531» no es «531».
    const zero = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '531'), code: '5310', name: 'Otra de oficina'
    }))) as any;
    assert.equal(zero.code, '5310');
    const inB = await withBranch(b, async () => accountingService.createAccount(owner(b, {
      parentId: await accountId(b, '53'), code: '531', name: 'Mismo código en otra empresa', isPostable: false
    }))) as any;
    assert.equal(inB.code, '531');
  });

  await t.test('5. contracuentas: la naturaleza no se deduce de la clase', async () => {
    for (const code of ['1290', '1590']) {
      const row = await account(a, code);
      assert.equal(row.account_type, 'ASSET');
      assert.equal(row.normal_balance, 'CREDIT', `${code} es contracuenta de activo`);
    }
    const contra = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '16'), code: '1690', name: 'Amortización acumulada de intangibles', normalSide: 'CREDIT'
    }))) as any;
    assert.equal(contra.accountClass, 'ASSET');
    assert.equal(contra.normalSide, 'CREDIT');
  });

  await t.test('6. solo las hojas posteables reciben movimientos, roles y mapeos', async () => {
    await rejectsCode(withBranch(a, async () => accountingService.saveAccountRole(owner(a, {
      roleCode: 'OTHER_CHARGE_INCOME', currency: 'DOP', accountId: await accountId(a, '43'), changeReason: 'Hacia un grupo.'
    }))), 'ACCOUNTING_ACCOUNT_NOT_POSTABLE');
    // Una agrupadora con subcuentas no se vuelve posteable.
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET allows_posting = true WHERE tenant_id=$1 AND code='531'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_HAS_CHILDREN');
    // Una hoja con asientos no se vuelve agrupadora.
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET allows_posting = false WHERE tenant_id=$1 AND code='1100'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    // Una hoja propia sin uso sí puede pasar a agrupar subcuentas.
    const grouped = await withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Heredada sin padre', isActive: true, isPostable: false
    }, { accountId: await accountId(a, '5980') }))) as any;
    assert.equal(grouped.isPostable, false);
  });

  await t.test('7. desactivación: primero las subcuentas, nunca la raíz ni una cuenta en uso', async () => {
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Gastos de oficina', isActive: false
    }, { accountId: await accountId(a, '531') }))), 'ACCOUNTING_ACCOUNT_HAS_ACTIVE_CHILDREN');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Gastos', isActive: false
    }, { accountId: await accountId(a, '5') }))), 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Efectivo en bóveda', isActive: false
    }, { accountId: await accountId(a, '1100') }))), 'ACCOUNTING_ACCOUNT_IN_USE');
    for (const code of ['5311', '5310', '531']) {
      const updated = await withBranch(a, async () => accountingService.updateAccount(owner(a, {
        name: `Cuenta ${code}`, isActive: false
      }, { accountId: await accountId(a, code) }))) as any;
      assert.equal(updated.isActive, false);
    }
    // Una subcuenta no se reactiva bajo un padre inactivo.
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Papelería', isActive: true
    }, { accountId: await accountId(a, '5311') }))), 'ACCOUNTING_ACCOUNT_PARENT_INACTIVE');
    // Ni se crean hijas bajo él.
    await rejectsCode(withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '531'), code: '5313', name: 'Bajo inactiva'
    }))), 'ACCOUNTING_ACCOUNT_PARENT_INACTIVE');
  });

  await t.test('8. una cuenta con historia o configuración no se borra ni cambia su forma', async () => {
    // Una cuenta propia recibe asientos reales: el fondeo de bóveda la debita.
    const own = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '11'), code: '1103', name: 'Efectivo en tránsito bancario'
    }))) as any;
    await withBranch(a, async () => accountingService.saveMapping(owner(a, {
      operationType: 'VAULT_FUNDING', currency: 'DOP', debitAccountId: await accountId(a, '1100'),
      creditAccountId: own.id, changeReason: 'Fondeo desde la cuenta propia.'
    })));
    await fundVault(a, 2000);
    const detail = await withTenant(a.tenantId, (client) => accountingRepository.accountById(client, a.tenantId, own.id));
    assert.equal(detail.hasMovements, true);
    assert.equal(detail.hasConfiguration, true);

    await rejectsCode(withBranch(a, async () => accountingService.deleteAccount(owner(a, {}, { accountId: own.id }))),
      'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED');
    await rejectsCode(q(a, 'DELETE FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND id=$2', [a.tenantId, own.id]),
      'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Efectivo en tránsito bancario', isActive: true, normalSide: 'CREDIT'
    }, { accountId: own.id }))), 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET normal_balance='CREDIT' WHERE tenant_id=$1 AND id=$2`, [a.tenantId, own.id]),
      'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Efectivo en tránsito bancario', isActive: true, isPostable: false
    }, { accountId: own.id }))), 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Efectivo en tránsito bancario', isActive: true, currencyRestriction: 'USD'
    }, { accountId: own.id }))), 'ACCOUNTING_ACCOUNT_CURRENCY_CONFLICT');
    await rejectsCode(withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Efectivo en tránsito bancario', isActive: false
    }, { accountId: own.id }))), 'ACCOUNTING_ACCOUNT_IN_USE');
    // El nombre sí se edita.
    const renamed = await withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Tránsito bancario', isActive: true
    }, { accountId: own.id }))) as any;
    assert.equal(renamed.name, 'Tránsito bancario');

    // Del sistema: no se borra, su estructura no cambia; su nombre sí.
    await rejectsCode(withBranch(a, async () => accountingService.deleteAccount(owner(a, {}, { accountId: await accountId(a, '5990') }))),
      'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    await rejectsCode(q(a, `DELETE FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='5990'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET normal_balance='CREDIT' WHERE tenant_id=$1 AND code='5990'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET is_system=false WHERE tenant_id=$1 AND code='5990'`, [a.tenantId]),
      'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
    // Una cuenta propia no se hace pasar por una del sistema.
    await rejectsCode(q(a, `UPDATE accounting_chart_of_accounts SET is_system=true, accounting_profile='RD_LENDING_SME' WHERE tenant_id=$1 AND id=$2`, [a.tenantId, own.id]),
      'ACCOUNTING_ACCOUNT_SYSTEM_INVALID');
    const systemRenamed = await withBranch(a, async () => accountingService.updateAccount(owner(a, {
      name: 'Otros gastos diversos', isActive: true
    }, { accountId: await accountId(a, '5990') }))) as any;
    assert.equal(systemRenamed.name, 'Otros gastos diversos');

    // Con hijos no se borra; una propia sin uso sí.
    await rejectsCode(withBranch(a, async () => accountingService.deleteAccount(owner(a, {}, { accountId: await accountId(a, '531') }))),
      'ACCOUNTING_ACCOUNT_HAS_CHILDREN');
    const unused = await withBranch(a, async () => accountingService.createAccount(owner(a, {
      parentId: await accountId(a, '14'), code: '1420', name: 'Sin uso'
    }))) as any;
    assert.deepEqual(await withBranch(a, async () => accountingService.deleteAccount(owner(a, {}, { accountId: unused.id }))), { deleted: true, id: unused.id });
    assert.equal(await account(a, '1420'), undefined);
  });

  await t.test('9. configuración: bloqueos, inicialización única, plantillas inmutables y moneda', async () => {
    const got = await withBranch(a, async () => accountingService.getSettings(owner(a))) as any;
    assert.equal(got.initialized, true);
    assert.equal(got.settings.hasEntries, true);
    assert.deepEqual(
      got.profiles.map((profile: any) => [profile.profile, profile.available]),
      [['RD_LENDING_SME', true], ['RD_SB_SUPERVISED', false], ['CUSTOM', false]]
    );
    const updated = await withBranch(a, async () => accountingService.updateSettings(owner(a, {
      baseCurrency: 'DOP', fiscalYearStartMonth: 1, accountingFramework: 'IFRS_FOR_SMES',
      accountingFrameworkEdition: '2025', timezone: 'America/Santo_Domingo'
    }))) as any;
    assert.equal(updated.fiscalYearStartMonth, 1);
    assert.equal(updated.accountingFrameworkEdition, '2025');
    // 139: con asientos, el inicio del ejercicio tampoco cambia (reclasificaría ejercicios cerrados).
    await rejectsCode(withBranch(a, async () => accountingService.updateSettings(owner(a, {
      baseCurrency: 'DOP', fiscalYearStartMonth: 4, accountingFramework: 'IFRS_FOR_SMES',
      accountingFrameworkEdition: '2025', timezone: 'America/Santo_Domingo'
    }))), 'ACCOUNTING_SETTINGS_LOCKED');
    await rejectsCode(withBranch(a, async () => accountingService.updateSettings(owner(a, {
      baseCurrency: 'DOP', fiscalYearStartMonth: 1, accountingFramework: 'IFRS_FOR_SMES',
      accountingFrameworkEdition: '2025', timezone: 'America/New_York'
    }))), 'ACCOUNTING_SETTINGS_LOCKED');
    await rejectsCode(q(a, `UPDATE accounting_settings SET base_currency='USD' WHERE tenant_id=$1`, [a.tenantId]), 'ACCOUNTING_SETTINGS_LOCKED');
    await rejectsCode(q(a, `UPDATE accounting_settings SET accounting_profile='CUSTOM', template_edition=NULL WHERE tenant_id=$1`, [a.tenantId]), 'ACCOUNTING_SETTINGS_LOCKED');
    await rejectsCode(q(a, `DELETE FROM accounting_settings WHERE tenant_id=$1`, [a.tenantId]), 'ACCOUNTING_SETTINGS_CANNOT_BE_DELETED');
    // B no tiene asientos: su zona horaria sí cambia, y una inválida no entra.
    await rejectsCode(q(b, `UPDATE accounting_settings SET timezone='Marte/Olympus' WHERE tenant_id=$1`, [b.tenantId]), 'ACCOUNTING_TIMEZONE_INVALID');
    const moved = await withBranch(b, async () => accountingService.updateSettings(owner(b, {
      baseCurrency: 'DOP', fiscalYearStartMonth: 1, accountingFramework: 'IFRS_FOR_SMES',
      accountingFrameworkEdition: '2015', timezone: 'America/New_York'
    }))) as any;
    assert.equal(moved.timezone, 'America/New_York');
    await rejectsCode(withBranch(a, async () => accountingService.initializeSettings(owner(a, { accountingProfile: 'RD_LENDING_SME' }))),
      'ACCOUNTING_ALREADY_INITIALIZED');

    // Plantilla publicada: ni se edita ni se borra.
    await rejectsCode(q(a, `UPDATE accounting_chart_template_accounts SET name='x' WHERE profile='RD_LENDING_SME' AND code='1100'`), 'ACCOUNTING_CHART_TEMPLATE_IMMUTABLE');
    await rejectsCode(q(a, `DELETE FROM accounting_chart_templates WHERE profile='RD_LENDING_SME'`), 'ACCOUNTING_CHART_TEMPLATE_IMMUTABLE');

    // 1120 «Bancos DOP» solo admite pesos.
    await rejectsCode(withBranch(a, async () => accountingService.saveAccountRole(owner(a, {
      roleCode: 'PAYMENT_BANK_CONTROL', currency: 'USD', accountId: await accountId(a, '1120'), changeReason: 'Banco en dólares.'
    }))), 'ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH');
    assert.equal((await account(a, '1120')).currency_restriction, 'DOP');
  });

  await t.test('10. una empresa sin contabilidad se inicializa una sola vez desde su perfil', async () => {
    const setupBare = await pool.connect();
    try {
      await setupBare.query(
        `INSERT INTO organizations (id,name,slug,currency,timezone) VALUES ($1,'Sin contabilidad',$2,'DOP','America/Santo_Domingo')`,
        [bareTenant, `sin-contabilidad-${bareTenant.slice(0, 8)}`]
      );
      await setupBare.query(
        `INSERT INTO users (id,name,username,email,password_hash) VALUES ($1,'Dueña',$2,$3,'integration-test')`,
        [bareOwner, `bare-${bareTenant.slice(0, 8)}`, `bare-${bareTenant.slice(0, 8)}@example.test`]
      );
      await setupBare.query(`SELECT set_config('app.tenant_id', $1, false)`, [bareTenant]);
      const role = randomUUID();
      await setupBare.query(
        `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
        [role, bareTenant]
      );
      await setupBare.query(
        `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'OWNER',$3)`,
        [bareTenant, bareOwner, role]
      );
    } finally {
      setupBare.release();
    }
    const bare = { ...a, tenantId: bareTenant, ownerId: bareOwner } as CashFixture;
    const before = await withBranch(bare, async () => accountingService.getSettings(owner(bare))) as any;
    assert.equal(before.initialized, false);
    assert.equal(before.settings, null);
    await rejectsCode(withBranch(bare, async () => accountingService.initializeSettings(owner(bare, { accountingProfile: 'RD_SB_SUPERVISED' }))),
      'ACCOUNTING_PROFILE_NOT_AVAILABLE');
    await rejectsCode(withBranch(bare, async () => accountingService.initializeSettings(owner(bare, { accountingProfile: 'CUSTOM' }))),
      'ACCOUNTING_PROFILE_NOT_AVAILABLE');
    // Sin configuración no hay árbol: una cuenta suelta no entra.
    await rejectsCode(q(bare, `INSERT INTO accounting_chart_of_accounts (tenant_id, code, name, account_type, normal_balance, created_by)
      VALUES ($1,'5950','Suelta','EXPENSE','DEBIT',$2)`, [bareTenant, bareOwner]), 'ACCOUNTING_CHART_NOT_INITIALIZED');
    const created = await withBranch(bare, async () => accountingService.initializeSettings(owner(bare, {
      accountingProfile: 'RD_LENDING_SME', fiscalYearStartMonth: 7
    }))) as any;
    assert.equal(created.accountingProfile, 'RD_LENDING_SME');
    assert.equal(created.fiscalYearStartMonth, 7);
    assert.equal((await q(bare, 'SELECT count(*)::int AS n FROM accounting_chart_of_accounts')).rows[0].n, 97);
    // 139: el ejercicio de cada período sale del mes de inicio de la empresa.
    assert.equal((await q(bare, `SELECT fiscal_year_start_month AS m FROM accounting_settings`)).rows[0].m, 7);
    assert.ok((await q(bare, `SELECT count(*)::int AS n FROM accounting_account_roles WHERE status='ACTIVE'`)).rows[0].n >= 10,
      'con el catálogo llegan también los roles por defecto');
    await rejectsCode(withBranch(bare, async () => accountingService.initializeSettings(owner(bare, { accountingProfile: 'RD_LENDING_SME' }))),
      'ACCOUNTING_ALREADY_INITIALIZED');
  });
});

test('PostgreSQL: API del plan de cuentas con permisos separados', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { default: express } = await import('express');
  const { accountingRouter } = await import('../src/modules/accounting/accounting.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');

  const setup = await pool.connect();
  let fixture: CashFixture;
  try { fixture = await seedCashTenant(setup, { label: 'PlanHttp' }); } finally { setup.release(); }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const app = express();
  app.use(express.json());
  // La autenticación real ya pasó: los permisos de la sesión llegan en una cabecera de prueba.
  app.use((req, _res, next) => {
    const permissions = String(req.headers['x-test-permissions'] ?? '').split(',').filter(Boolean);
    const authenticated = fakeRequest(fixture, fixture.ownerId, { role: 'CUSTOM', permissions }) as any;
    Object.assign(req, { auth: authenticated.auth, branchContext: authenticated.branchContext });
    runWithBranchContext(authenticated.branchContext, () => next());
  });
  app.use('/api', accountingRouter);
  app.use(errorHandler);
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  const call = (method: string, path: string, permissions: string[], body?: unknown) => fetch(
    `http://127.0.0.1:${port}/api${path}`,
    {
      method,
      headers: { 'content-type': 'application/json', 'x-test-permissions': permissions.join(',') },
      body: body === undefined ? undefined : JSON.stringify(body)
    }
  );
  const VIEW = ['accounting.view'];
  const CHART = ['accounting.view', 'accounting.accounts.manage'];
  const SETTINGS = ['accounting.view', 'accounting.settings.manage'];

  const list = await call('GET', '/accounting/accounts', VIEW);
  assert.equal(list.status, 200);
  const accounts = await list.json() as Array<Record<string, any>>;
  assert.equal(accounts.length, 97);
  const group = accounts.find((row) => row.code === '53')!;
  assert.deepEqual(
    Object.keys(group).filter((key) => [
      'parentId', 'level', 'accountClass', 'normalSide', 'isPostable', 'isActive', 'isSystem',
      'accountingProfile', 'currencyRestriction', 'hasChildren', 'hasMovements', 'hasConfiguration'
    ].includes(key)).sort(),
    ['accountClass', 'accountingProfile', 'currencyRestriction', 'hasChildren', 'hasConfiguration',
      'hasMovements', 'isActive', 'isPostable', 'isSystem', 'level', 'normalSide', 'parentId']
  );
  assert.equal(group.isPostable, false);
  assert.equal(group.hasChildren, true);

  assert.equal((await call('GET', '/accounting/accounts', [])).status, 403);
  const denied = await call('POST', '/accounting/accounts', VIEW, { parentId: group.id, code: '5320', name: 'Alquileres' });
  assert.equal(denied.status, 403);
  assert.deepEqual((await denied.json() as any).details, { permissions: ['accounting.accounts.manage'] });
  // Configurar la empresa no concede administrar el catálogo, ni al revés.
  assert.equal((await call('POST', '/accounting/accounts', SETTINGS, { parentId: group.id, code: '5320', name: 'Alquileres' })).status, 403);

  const created = await call('POST', '/accounting/accounts', CHART, { parentId: group.id, code: '5320', name: 'Alquileres' });
  assert.equal(created.status, 201, await created.clone().text());
  const newAccount = await created.json() as any;
  assert.equal(newAccount.level, 3);
  const invalid = await call('POST', '/accounting/accounts', CHART, { parentId: group.id, code: '53-A', name: 'Con letras' });
  assert.equal(invalid.status, 400, await invalid.clone().text());
  const duplicate = await call('POST', '/accounting/accounts', CHART, { parentId: group.id, code: '5320', name: 'Otra vez' });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json() as any).code, 'ACCOUNTING_ACCOUNT_CODE_DUPLICATE');
  const systemDelete = await call('DELETE', `/accounting/accounts/${accounts.find((row) => row.code === '5300')!.id}`, CHART);
  assert.equal(systemDelete.status, 409);
  assert.equal((await systemDelete.json() as any).code, 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
  // Una guarda de la base llega traducida, no como 500.
  const headerRole = await call('PATCH', `/accounting/accounts/${group.id}`, CHART, { name: 'Gastos administrativos', isActive: false });
  assert.equal(headerRole.status, 409);
  assert.equal((await headerRole.json() as any).code, 'ACCOUNTING_ACCOUNT_HAS_ACTIVE_CHILDREN');
  assert.equal((await call('DELETE', `/accounting/accounts/${newAccount.id}`, CHART)).status, 200);

  const settings = await call('GET', '/accounting/settings', VIEW);
  assert.equal(settings.status, 200);
  const settingsBody = await settings.json() as any;
  assert.equal(settingsBody.initialized, true);
  assert.equal(settingsBody.settings.accountingProfile, 'RD_LENDING_SME');
  const body = {
    baseCurrency: 'DOP', fiscalYearStartMonth: 10, accountingFramework: 'IFRS_FOR_SMES',
    accountingFrameworkEdition: '2015', timezone: 'America/Santo_Domingo'
  };
  assert.equal((await call('PUT', '/accounting/settings', CHART, body)).status, 403);
  const saved = await call('PUT', '/accounting/settings', SETTINGS, body);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal((await saved.json() as any).fiscalYearStartMonth, 10);
  const foreignCurrency = await call('PUT', '/accounting/settings', SETTINGS, { ...body, baseCurrency: 'USD' });
  assert.equal(foreignCurrency.status, 400);
  const again = await call('POST', '/accounting/settings/initialize', SETTINGS, { accountingProfile: 'RD_LENDING_SME' });
  assert.equal(again.status, 409);
  assert.equal((await again.json() as any).code, 'ACCOUNTING_ALREADY_INITIALIZED');

  const templates = await call('GET', '/accounting/chart-templates', VIEW);
  assert.equal(templates.status, 200);
  const [template] = await templates.json() as any[];
  assert.equal(template.profile, 'RD_LENDING_SME');
  // 140: la edición vigente primero; la 2026.1 sigue publicada e inmutable.
  assert.equal(template.edition, '2026.2');
  assert.equal(template.accountCount, 97);
});
