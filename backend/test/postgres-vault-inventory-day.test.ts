import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * La bóveda sabe cuánto dinero tiene y en qué billetes, y abre y cierra el día
 * contándolos.
 *
 * Son dos propiedades que se sostienen la una a la otra: sin inventario, el
 * conteo a ciegas no tiene con qué contrastarse; sin ciclo diario, el
 * inventario nunca se confronta con la realidad física.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: inventario de bóveda y ciclo diario con arrastre', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const vaultDayRepository = await import('../src/modules/cash/cash-vault-day.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');

  let fixture: CashFixture;
  let otherFixture: CashFixture;
  let carryFixture: CashFixture;
  let chainFixture: CashFixture;
  let blockFixture: CashFixture;
  let raceFixture: CashFixture;
  let staleFixture: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 116);
    fixture = await seedCashTenant(setup, { label: 'Boveda' });
    otherFixture = await seedCashTenant(setup, { label: 'Vecina' });
    carryFixture = await seedCashTenant(setup, { label: 'Arrastre' });
    chainFixture = await seedCashTenant(setup, { label: 'Cadena' });
    blockFixture = await seedCashTenant(setup, { label: 'Bloqueo' });
    raceFixture = await seedCashTenant(setup, { label: 'Fondeo concurrente' });
    staleFixture = await seedCashTenant(setup, { label: 'Fecha operativa atrasada' });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      const fixtures = [fixture, otherFixture, carryFixture, chainFixture, blockFixture, raceFixture, staleFixture];
      for (const target of fixtures) {
        await purgeTenant(cleanup, target.tenantId);
      }
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [fixtures.flatMap(
          (target) => [target.ownerId, target.officerId, target.cashierId]
        )]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const owner = (body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params });

  await t.test('fondeo y cierre concurrentes conservan un solo libro de bóveda', async () => {
    const target = raceFixture;
    const scope = { branchId: target.branchId, currency: target.currency };
    const request = (body: Record<string, unknown>) =>
      fakeRequest(target, target.ownerId, { role: 'OWNER', body: { ...scope, ...body } });
    const opening = await withBranch(target, () => vaultDayService.openVaultDay(request({
      lines: [], notes: 'Apertura sin efectivo', idempotencyKey: randomUUID()
    })));
    const [funding, closing] = await Promise.allSettled([
      withBranch(target, () => vaultService.fundVault(request({
        amount: 2000, lines: [note(target, '2000.00', 1)], reason: 'Fondo concurrente', idempotencyKey: randomUUID()
      }))),
      withBranch(target, () => vaultDayService.closeVaultDay(request({
        lines: [], notes: 'Cierre concurrente', idempotencyKey: randomUUID()
      })))
    ]);
    assert.equal(closing.status, 'fulfilled');
    const funded = funding.status === 'fulfilled';
    if (funding.status === 'rejected') assert.equal(funding.reason?.code, 'CASH_VAULT_DAY_NOT_OPEN');
    assert.equal(closing.value.balanced, !funded);
    const persisted = await withTenant(target.tenantId, async client => {
      const day = (await client.query(`SELECT status, closing_expected::text AS expected,
        closing_declared::text AS declared, closing_difference::text AS difference
        FROM cash_vault_days WHERE tenant_id=$1 AND id=$2`, [target.tenantId, opening.id])).rows[0];
      const movements = (await client.query(`SELECT count(*)::int AS n, coalesce(sum(amount),0)::numeric(18,2)::text AS total
        FROM cash_vault_movements WHERE tenant_id=$1 AND source_type='VAULT_FUNDING'`, [target.tenantId])).rows[0];
      return { day, movements };
    });
    assert.deepEqual(persisted, {
      day: { status: 'CLOSED', expected: funded ? '2000.00' : '0.00', declared: '0.00', difference: funded ? '-2000.00' : '0.00' },
      movements: { n: funded ? 1 : 0, total: funded ? '2000.00' : '0.00' }
    });
  });

  await t.test('una fecha atrasada impide fondear o abrir otro día hasta terminarla', async () => {
    const target = staleFixture;
    await withTenant(target.tenantId, async client => {
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: target.tenantId, branchId: target.branchId, currency: target.currency, actorId: target.ownerId
      });
      const { rows: [previous] } = await client.query<{ date: string }>(
        `SELECT ((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date - 1)::text AS date
           FROM branches WHERE tenant_id=$1 AND id=$2`, [target.tenantId, target.branchId]
      );
      assert.ok(previous);
      await vaultDayRepository.createVaultDay(client, {
        tenantId: target.tenantId, branchId: target.branchId, vaultId: vault.id, currency: target.currency,
        businessDate: previous.date, openingExpected: '0.00', openingDeclared: '0.00', openingDifference: '0.00',
        openingDifferenceId: null, previousDayId: null, notes: 'Fecha anterior sintética',
        actorId: target.ownerId, idempotencyKey: randomUUID()
      });
    });
    const request = (body: Record<string, unknown>) => fakeRequest(target, target.ownerId, {
      role: 'OWNER', body: { branchId: target.branchId, currency: target.currency, idempotencyKey: randomUUID(), ...body }
    });
    await assert.rejects(withBranch(target, () => vaultService.fundVault(request({
      amount: 2000, lines: [note(target, '2000.00', 1)], reason: 'Fondo fuera de fecha'
    }))), { code: 'CASH_VAULT_DAY_STALE' });
    await assert.rejects(withBranch(target, () => vaultDayService.openVaultDay(request({ lines: [] }))),
      { code: 'CASH_VAULT_DAY_ALREADY_OPEN' });
    assert.equal((await withBranch(target, () => vaultDayService.closeVaultDay(request({ lines: [] })))).balanced, true);
    assert.equal((await withBranch(target, () => vaultDayService.openVaultDay(request({ lines: [] })))).balanced, true);
  });

  // --- La bóveda arranca sin día abierto -----------------------------------
  await t.test('no se mueve efectivo sin haber contado la apertura', async () => {
    await assert.rejects(
      withBranch(fixture, () => vaultService.fundVault(owner({
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: 100000,
        lines: [note(fixture, '2000.00', 50)],
        reason: 'Fondeo inicial sin día abierto',
        idempotencyKey: randomUUID()
      }))),
      (error: any) => error.code === 'CASH_VAULT_DAY_NOT_OPEN'
    );
  });

  // --- Apertura a ciegas de una bóveda vacía -------------------------------
  await t.test('la apertura de una bóveda vacía cuadra sin contar nada', async () => {
    const day = await withBranch(fixture, () => vaultDayService.openVaultDay(owner({
      branchId: fixture.branchId,
      currency: fixture.currency,
      lines: [],
      notes: 'Apertura del primer día',
      idempotencyKey: randomUUID()
    })));
    assert.equal(day.status, 'OPEN');
    assert.equal(day.openingExpected, 0);
    assert.equal(day.openingDeclared, 0);
    assert.equal(day.balanced, true);
    assert.equal(day.previousDayId, null, 'El primer día no arrastra de nada.');
  });

  await t.test('no se abren dos días a la vez', async () => {
    await assert.rejects(
      withBranch(fixture, () => vaultDayService.openVaultDay(owner({
        branchId: fixture.branchId,
        currency: fixture.currency,
        lines: [],
        notes: 'Segundo intento',
        idempotencyKey: randomUUID()
      }))),
      (error: any) => error.code === 'CASH_VAULT_DAY_ALREADY_OPEN'
    );
  });

  // --- Fondeo con denominaciones -------------------------------------------
  await t.test('el fondeo mueve saldo e inventario a la vez', async () => {
    await withBranch(fixture, () => vaultService.fundVault(owner({
      branchId: fixture.branchId,
      currency: fixture.currency,
      amount: 260000,
      // 100 x 2000 + 50 x 1000 + 20 x 500 = 260,000
      lines: [
        note(fixture, '2000.00', 100),
        note(fixture, '1000.00', 50),
        note(fixture, '500.00', 20)
      ],
      reason: 'Fondeo desde el banco',
      idempotencyKey: randomUUID()
    })));

    await withTenant(fixture.tenantId, async (client) => {
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        actorId: fixture.ownerId
      });
      assert.equal(
        await vaultRepository.vaultBalance(client, fixture.tenantId, vault.id),
        '260000.00'
      );
      const inventory = await vaultRepository.vaultInventory(
        client, fixture.tenantId, vault.id
      );
      const porValor = new Map(inventory.map((row) => [row.faceValue, row.quantity]));
      assert.equal(porValor.get('2000.00'), 100);
      assert.equal(porValor.get('1000.00'), 50);
      assert.equal(porValor.get('500.00'), 20);
    });
  });

  await t.test('un desglose que no suma el importe rechaza el fondeo entero', async () => {
    await assert.rejects(
      withBranch(fixture, () => vaultService.fundVault(owner({
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: 100000,
        lines: [note(fixture, '2000.00', 10)],
        reason: 'Fondeo con desglose falso',
        idempotencyKey: randomUUID()
      }))),
      (error: any) => error.code === 'CASH_DENOMINATION_SUM_MISMATCH'
    );
    await withTenant(fixture.tenantId, async (client) => {
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: fixture.tenantId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        actorId: fixture.ownerId
      });
      assert.equal(
        await vaultRepository.vaultBalance(client, fixture.tenantId, vault.id),
        '260000.00',
        'Un fondeo rechazado no deja saldo detrás.'
      );
    });
  });

  await t.test('no sale de la bóveda un billete que no está dentro', async () => {
    // Hay veinte billetes de 500 y se piden treinta. El importe total sí
    // existe en la bóveda: lo que no existe es esa composición, y es eso lo
    // que se entrega físicamente.
    await assert.rejects(
      withBranch(fixture, () => vaultService.withdrawVault(owner({
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: 15000,
        lines: [note(fixture, '500.00', 30)],
        reason: 'Retiro de mas billetes de los que hay',
        idempotencyKey: randomUUID()
      }))),
      (error: any) => error.code === 'CASH_VAULT_DENOMINATION_INSUFFICIENT'
    );
  });

  // --- Cierre a ciegas con descuadre ---------------------------------------
  await t.test('el cierre compara contra lo que calcula el servidor', async () => {
    const closed = await withBranch(fixture, () => vaultDayService.closeVaultDay(owner({
      branchId: fixture.branchId,
      currency: fixture.currency,
      // Se declara un billete de 500 de menos: faltan 500.
      lines: [
        { denominationId: fixture.denominations.get('2000.00')!, declaredQuantity: 100 },
        { denominationId: fixture.denominations.get('1000.00')!, declaredQuantity: 50 },
        { denominationId: fixture.denominations.get('500.00')!, declaredQuantity: 19 }
      ],
      notes: 'Cierre del primer día',
      idempotencyKey: randomUUID()
    })));
    assert.equal(closed.status, 'CLOSED');
    assert.equal(closed.closingExpected, 260000);
    assert.equal(closed.closingDeclared, 259500);
    assert.equal(closed.closingDifference, -500);
    assert.equal(closed.balanced, false);
    assert.ok(closed.difference, 'Un cierre descuadrado abre expediente.');
    assert.equal(closed.difference.differenceType, 'SHORTAGE');
  });

  /*
   * El arrastre: lo aceptado al cerrar ayer tiene que ser lo que el libro dice
   * hoy.
   *
   * Se prueba sobre empresas propias con el cierre de ayer sembrado
   * directamente, porque la fecha operativa la pone el servidor desde el reloj
   * y no se puede adelantar un día dentro de una prueba. Lo que se ejercita es
   * la lógica de apertura, que solo lee el último día cerrado.
   */
  async function seedClosedYesterday(
    target: CashFixture,
    closingDeclared: string,
    fundedAmount: string,
    lines: Array<{ denominationId: string; quantity: number }>
  ) {
    return withTenant(target.tenantId, async (client) => {
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: target.tenantId,
        branchId: target.branchId,
        currency: target.currency,
        actorId: target.ownerId
      });
      const { rows: [previous] } = await client.query<{ date: string }>(
        `SELECT ((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date - 1)::text AS date
           FROM branches WHERE tenant_id=$1 AND id=$2`, [target.tenantId, target.branchId]
      );
      assert.ok(previous);
      await vaultRepository.createVaultMovement(client, {
        tenantId: target.tenantId,
        branchId: target.branchId,
        vaultId: vault.id,
        currency: target.currency,
        movementType: 'FUND_IN',
        direction: 'INFLOW',
        amount: fundedAmount,
        operationalDate: previous.date,
        reason: 'Fondeo sembrado para la prueba de arrastre',
        sourceType: 'VAULT_FUNDING',
        lines,
        actorId: target.ownerId,
        idempotencyKey: randomUUID()
      });
      await client.query(
        `INSERT INTO cash_vault_days (
           tenant_id, branch_id, vault_id, currency, business_date, status,
           opening_expected, opening_declared, opening_difference,
           opened_by, closing_expected, closing_declared, closing_difference,
           closed_by, closed_at, idempotency_key
         ) VALUES (
           $1,$2,$3,$4,$9::date,'CLOSED',
           '0.00','0.00','0.00',$5,$6,$7,($7::numeric - $6::numeric),
           $5,CURRENT_TIMESTAMP,$8
         )`,
        [
          target.tenantId, target.branchId, vault.id, target.currency,
          target.ownerId, fundedAmount, closingDeclared, randomUUID(), previous.date
        ]
      );
      return vault.id;
    });
  }

  await t.test('el día no abre si el cierre anterior no coincide con el libro', async () => {
    // Ayer se declararon 99,000 y el libro dice 100,000: falta compensar esa
    // diferencia antes de empezar otro día encima.
    await seedClosedYesterday(
      carryFixture, '99000.00', '100000.00', [note(carryFixture, '1000.00', 100)]
    );
    await assert.rejects(
      withBranch(carryFixture, () => vaultDayService.openVaultDay(
        fakeRequest(carryFixture, carryFixture.ownerId, {
          role: 'OWNER',
          body: {
            branchId: carryFixture.branchId,
            currency: carryFixture.currency,
            lines: [
              {
                denominationId: carryFixture.denominations.get('1000.00')!,
                declaredQuantity: 100
              }
            ],
            notes: 'Apertura con arrastre roto',
            idempotencyKey: randomUUID()
          }
        })
      )),
      (error: any) => error.code === 'CASH_VAULT_CARRY_FORWARD_UNRESOLVED'
    );
  });

  await t.test('el cierre aceptado de ayer es la apertura esperada de hoy', async () => {
    await seedClosedYesterday(
      chainFixture, '100000.00', '100000.00', [note(chainFixture, '1000.00', 100)]
    );
    const day = await withBranch(chainFixture, () => vaultDayService.openVaultDay(
      fakeRequest(chainFixture, chainFixture.ownerId, {
        role: 'OWNER',
        body: {
          branchId: chainFixture.branchId,
          currency: chainFixture.currency,
          lines: [
            {
              denominationId: chainFixture.denominations.get('1000.00')!,
              declaredQuantity: 100
            }
          ],
          notes: 'Apertura encadenada',
          idempotencyKey: randomUUID()
        }
      })
    ));
    assert.equal(day.openingExpected, 100000);
    assert.equal(day.openingDeclared, 100000);
    assert.equal(day.balanced, true);
    assert.ok(day.previousDayId, 'El día abierto encadena con el cierre anterior.');
  });

  /*
   * La bóveda no cierra mientras el efectivo todavía se puede mover.
   *
   * Una caja abierta o un traspaso en camino significan que el saldo final aún
   * no es final: cerrar ahí declararía como definitiva una cifra que va a
   * cambiar en cinco minutos.
   */
  await t.test('el cierre se bloquea con una caja abierta y con un traspaso en curso', async () => {
    const cashRepository = await import('../src/modules/cash/cash.repository.js');
    const transfersRepository = await import('../src/modules/cash/cash-transfers.repository.js');

    await withBranch(blockFixture, () => vaultDayService.openVaultDay(
      fakeRequest(blockFixture, blockFixture.ownerId, {
        role: 'OWNER',
        body: {
          branchId: blockFixture.branchId,
          currency: blockFixture.currency,
          lines: [],
          notes: 'Apertura para probar bloqueos',
          idempotencyKey: randomUUID()
        }
      })
    ));

    const sessionId = await withTenant(blockFixture.tenantId, async (client) => {
      const session = await cashRepository.openSession(client, {
        tenantId: blockFixture.tenantId,
        branchId: blockFixture.branchId,
        registerId: blockFixture.registerId,
        actorId: blockFixture.ownerId,
        responsibleUserId: blockFixture.ownerId,
        currency: blockFixture.currency,
        operationalDate: '2026-09-11',
        openingAmount: 0,
        idempotencyKey: randomUUID(),
        sessionCode: `CAJ-BLK-${randomUUID().slice(0, 6).toUpperCase()}`
      });
      return session.id as string;
    });

    const cerrar = () => withBranch(blockFixture, () => vaultDayService.closeVaultDay(
      fakeRequest(blockFixture, blockFixture.ownerId, {
        role: 'OWNER',
        body: {
          branchId: blockFixture.branchId,
          currency: blockFixture.currency,
          lines: [],
          notes: 'Intento de cierre',
          idempotencyKey: randomUUID()
        }
      })
    ));

    await assert.rejects(cerrar(), (error: any) =>
      error.code === 'CASH_VAULT_DAY_HAS_PENDING_WORK'
      && error.details.openSessions === 1);

    // Cerrada la jornada, el bloqueo que queda es el traspaso en camino.
    await withTenant(blockFixture.tenantId, async (client) => {
      await client.query(
        `UPDATE cash_sessions SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND id = $2`,
        [blockFixture.tenantId, sessionId]
      );
      const vault = await vaultRepository.ensureVault(client, {
        tenantId: blockFixture.tenantId,
        branchId: blockFixture.branchId,
        currency: blockFixture.currency,
        actorId: blockFixture.ownerId
      });
      await transfersRepository.createTransfer(client, {
        tenantId: blockFixture.tenantId,
        transferCode: `TRF-BLK-${randomUUID().slice(0, 6).toUpperCase()}`,
        transferType: 'VAULT_TO_OFFICER',
        sourceBranchId: blockFixture.branchId,
        destinationBranchId: blockFixture.branchId,
        sourceVaultId: vault.id,
        destinationVaultId: null,
        senderUserId: null,
        receiverUserId: blockFixture.officerId,
        cashRegisterId: null,
        cashSessionId: null,
        currency: blockFixture.currency,
        amount: '1000.00',
        operationalDate: '2026-09-11',
        reason: 'Traspaso en curso para probar el bloqueo',
        evidenceUrls: [],
        isExtraordinary: false,
        extraordinaryReason: null,
        requiresApproval: false,
        actorId: blockFixture.ownerId,
        idempotencyKey: randomUUID()
      });
    });

    await assert.rejects(cerrar(), (error: any) =>
      error.code === 'CASH_VAULT_DAY_HAS_PENDING_WORK'
      && error.details.openSessions === 0
      && error.details.pendingTransfers === 1);
  });

  // --- Aislamiento entre empresas ------------------------------------------
  await t.test('la bóveda de otra empresa no se ve ni se cuenta', async () => {
    await withTenant(otherFixture.tenantId, async (client) => {
      const vaults = await vaultRepository.vaultsForBranch(
        client, otherFixture.tenantId, null
      );
      for (const vault of vaults) {
        assert.notEqual(vault.branchId, fixture.branchId);
      }
      const dia = await vaultDayRepository.lastClosedVaultDay(
        client, otherFixture.tenantId, randomUUID()
      );
      assert.equal(dia, undefined);
    });

    /*
     * Nombrar la sucursal de otra empresa está cerrado por dos puertas
     * distintas, y las dos importan.
     *
     * La primera es el alcance de sucursales de quien pide: si no la tiene
     * concedida, la petición muere antes de tocar la base.
     */
    const acotado = {
      ...otherFixture,
      branchContext: {
        ...otherFixture.branchContext,
        mode: 'BRANCH' as const,
        canViewAll: false,
        branchId: otherFixture.branchId
      }
    };
    await assert.rejects(
      withBranch(acotado, () => vaultDayService.openVaultDay(
        fakeRequest(acotado, acotado.ownerId, {
          role: 'OWNER',
          body: {
            branchId: fixture.branchId,
            currency: fixture.currency,
            lines: [],
            notes: 'Intento cruzado con alcance acotado',
            idempotencyKey: randomUUID()
          }
        })
      )),
      (error: any) => error.code === 'BRANCH_ACCESS_DENIED'
    );

    /*
     * La segunda es PostgreSQL. Aunque alguien llegara con el alcance abierto
     * —un propietario que ve todas sus sucursales—, la clave foránea compuesta
     * (tenant_id, branch_id) no encuentra esa sucursal dentro de su empresa y
     * la operación no llega a escribirse. El aislamiento no depende de que la
     * capa de aplicación se acuerde.
     */
    await assert.rejects(
      withBranch(otherFixture, () => vaultDayService.openVaultDay(
        fakeRequest(otherFixture, otherFixture.ownerId, {
          role: 'OWNER',
          body: {
            branchId: fixture.branchId,
            currency: fixture.currency,
            lines: [],
            notes: 'Intento cruzado con alcance abierto',
            idempotencyKey: randomUUID()
          }
        })
      )),
      (error: any) => error.code === '23503'
        && /cash_branch_vaults_branch_fk/.test(String(error.constraint ?? error.message))
    );
  });
});
