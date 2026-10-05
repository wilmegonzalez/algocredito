import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { note, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';

/**
 * El desembolso en efectivo de un préstamo sale de una caja concreta.
 *
 * Las tres cosas —el desembolso, la salida de caja y el asiento— son una sola
 * operación. Lo que se prueba aquí no es que funcione el camino feliz, sino
 * que no exista ningún camino por el que un préstamo quede desembolsado sin
 * que el dinero haya salido, ni por el que salga dos veces.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: desembolso en efectivo, saldo, reintento y concurrencia', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const disbursementService = await import('../src/modules/cash/cash-disbursement.service.js');
  const ledger = await import('../src/modules/accounting/accounting-ledger.service.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');

  let fixture: CashFixture;
  let policyVersionId: string;
  let clientId: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 116);
    fixture = await seedCashTenant(setup, { label: 'Desembolso' });
    policyVersionId = fixture.policyVersionId;
    clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients (
         id, tenant_id, first_name, last_name, phone, created_by,
         policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id
       ) VALUES ($1,$2,'Ana','Gómez','809-555-0100',$3,$4,'{}'::jsonb,$5,$5)`,
      [clientId, fixture.tenantId, fixture.ownerId, policyVersionId, fixture.branchId]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[fixture.ownerId, fixture.officerId, fixture.cashierId]]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  /** Un préstamo listo para desembolsar, con su capital. */
  async function seedLoan(client: any, principal: string) {
    const loanId = randomUUID();
    await client.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
         installment_count, frequency, total_interest, total_payable,
         created_by, currency, planned_first_payment_date, policy_version_id,
         policy_snapshot, origin_branch_id, servicing_branch_id, status
       ) VALUES (
         $1,$2,$3,$4,$5,24,12,'MONTHLY','0','0',$6,$7,CURRENT_DATE + 30,
         $8,'{}'::jsonb,$9,$9,'READY_FOR_DISBURSEMENT'
       )`,
      [
        loanId, fixture.tenantId, clientId,
        `PR-${randomUUID().slice(0, 8).toUpperCase()}`, principal,
        fixture.ownerId, fixture.currency, policyVersionId, fixture.branchId
      ]
    );
    return loanId;
  }

  /**
   * Una jornada abierta con su fondo inicial ya dentro.
   *
   * Cierra antes la que hubiera quedado abierta: una caja admite una sola
   * jornada activa —lo defiende un índice único parcial— y cada escenario de
   * abajo estrena la suya.
   */
  async function seedSession(client: any, openingAmount: number, faceValue = '2000.00') {
    await client.query(
      `UPDATE cash_sessions
          SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1 AND cash_register_id = $2
          AND status IN ('PENDING_FUNDING', 'OPEN', 'REOPENED')`,
      [fixture.tenantId, fixture.registerId]
    );
    const session = await cashRepository.openSession(client, {
      tenantId: fixture.tenantId,
      branchId: fixture.branchId,
      registerId: fixture.registerId,
      actorId: fixture.ownerId,
      responsibleUserId: fixture.ownerId,
      currency: fixture.currency,
      operationalDate: '2026-09-11',
      openingAmount,
      idempotencyKey: randomUUID(),
      sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
    });
    // Precondición física explícita del fixture: el fondo consta de estas
    // unidades reales del catálogo, además de su nominal de apertura.
    await denominations.recordDenominationMovements(client, {
      tenantId: fixture.tenantId, branchId: fixture.branchId,
      cashRegisterId: fixture.registerId, cashSessionId: session.id,
      cashierUserId: fixture.ownerId, currency: fixture.currency,
      direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
      operationalDate: '2026-09-11', actorId: fixture.ownerId,
      lines: [note(fixture, faceValue, openingAmount / Number(faceValue))]
    });
    return session.id as string;
  }

  async function seedDisbursement(client: any, loanId: string, amount: string) {
    const inserted = await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id, loan_id, idempotency_key, request_hash, operational_date,
         disbursed_by, metadata, method, amount, currency, branch_id
       ) VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,'{}'::jsonb,'CASH',$6,$7,$8)
       RETURNING id`,
      [
        fixture.tenantId, loanId, randomUUID(), 'a'.repeat(64),
        fixture.ownerId, amount, fixture.currency, fixture.branchId
      ]
    );
    return inserted.rows[0].id as string;
  }

  // --- Camino correcto -----------------------------------------------------
  await t.test('el desembolso saca el efectivo y ata las dos filas', async () => {
    const resultado = await withTenant(fixture.tenantId, async (client) => {
      const loanId = await seedLoan(client, '50000.00');
      const sessionId = await seedSession(client, 80000);
      const disbursementId = await seedDisbursement(client, loanId, '50000.00');
      const salida = await disbursementService.disburseCash(client, {
        tenantId: fixture.tenantId,
        actorId: fixture.ownerId,
        actorIsOwner: true,
        loanId,
        disbursementId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: '50000.00',
        operationalDate: '2026-09-11',
        cashSessionId: sessionId,
        denominationLines: [note(fixture, '2000.00', 25)]
      });
      await client.query(
        `UPDATE loan_disbursements
            SET cash_session_id=$3, cash_register_id=$4, cash_movement_id=$5
          WHERE tenant_id=$1 AND id=$2`,
        [
          fixture.tenantId, disbursementId, salida.cashSessionId,
          salida.cashRegisterId, salida.cashMovementId
        ]
      );
      const summary = await cashRepository.sessionSummary(
        client, fixture.tenantId, sessionId
      );
      return {
        salida,
        efectivo: summary.find((line: any) => line.code === 'CASH').expectedAmount
      };
    });

    assert.ok(resultado.salida.cashMovementId);
    assert.equal(
      resultado.efectivo, '30000.00',
      'La caja abrió con 80,000 y entregó 50,000.'
    );
  });

  // --- Saldo insuficiente --------------------------------------------------
  await t.test('una caja sin efectivo suficiente no desembolsa', async () => {
    await assert.rejects(
      withTenant(fixture.tenantId, async (client) => {
        const loanId = await seedLoan(client, '90000.00');
        const sessionId = await seedSession(client, 10000);
        const disbursementId = await seedDisbursement(client, loanId, '90000.00');
        return disbursementService.disburseCash(client, {
          tenantId: fixture.tenantId,
          actorId: fixture.ownerId,
          actorIsOwner: true,
          loanId,
          disbursementId,
          branchId: fixture.branchId,
          currency: fixture.currency,
          amount: '90000.00',
          operationalDate: '2026-09-11',
          cashSessionId: sessionId,
          denominationLines: [note(fixture, '2000.00', 45)]
        });
      }),
      (error: any) => error.code === 'CASH_DISBURSEMENT_INSUFFICIENT_FUNDS'
    );
  });

  await t.test('un desglose que no suma el capital no desembolsa', async () => {
    await assert.rejects(
      withTenant(fixture.tenantId, async (client) => {
        const loanId = await seedLoan(client, '50000.00');
        const sessionId = await seedSession(client, 80000);
        const disbursementId = await seedDisbursement(client, loanId, '50000.00');
        return disbursementService.disburseCash(client, {
          tenantId: fixture.tenantId,
          actorId: fixture.ownerId,
          actorIsOwner: true,
          loanId,
          disbursementId,
          branchId: fixture.branchId,
          currency: fixture.currency,
          amount: '50000.00',
          operationalDate: '2026-09-11',
          cashSessionId: sessionId,
          denominationLines: [note(fixture, '2000.00', 20)]
        });
      }),
      (error: any) => error.code === 'CASH_DENOMINATION_SUM_MISMATCH'
    );
  });

  await t.test('nadie desembolsa desde la caja de otro', async () => {
    await assert.rejects(
      withTenant(fixture.tenantId, async (client) => {
        const loanId = await seedLoan(client, '10000.00');
        const sessionId = await seedSession(client, 50000, '1000.00');
        const disbursementId = await seedDisbursement(client, loanId, '10000.00');
        return disbursementService.disburseCash(client, {
          tenantId: fixture.tenantId,
          actorId: fixture.cashierId,
          actorIsOwner: false,
          loanId,
          disbursementId,
          branchId: fixture.branchId,
          currency: fixture.currency,
          amount: '10000.00',
          operationalDate: '2026-09-11',
          cashSessionId: sessionId,
          denominationLines: [note(fixture, '1000.00', 10)]
        });
      }),
      (error: any) => error.code === 'CASH_DISBURSEMENT_NOT_RESPONSIBLE'
    );
  });

  // --- Doble clic ----------------------------------------------------------
  await t.test('repetir la petición no vacía la caja dos veces', async () => {
    const efectivo = await withTenant(fixture.tenantId, async (client) => {
      const loanId = await seedLoan(client, '20000.00');
      const sessionId = await seedSession(client, 60000, '1000.00');
      const disbursementId = await seedDisbursement(client, loanId, '20000.00');
      const entrada = {
        tenantId: fixture.tenantId,
        actorId: fixture.ownerId,
        actorIsOwner: true,
        loanId,
        disbursementId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: '20000.00',
        operationalDate: '2026-09-11',
        cashSessionId: sessionId,
        denominationLines: [note(fixture, '1000.00', 20)]
      };
      const primera = await disbursementService.disburseCash(client, entrada);
      const segunda = await disbursementService.disburseCash(client, entrada);
      assert.equal(
        primera.cashMovementId, segunda.cashMovementId,
        'El reintento devuelve el mismo movimiento, no uno nuevo.'
      );
      await client.query(
        `UPDATE loan_disbursements
            SET cash_session_id=$3, cash_register_id=$4, cash_movement_id=$5
          WHERE tenant_id=$1 AND id=$2`,
        [
          fixture.tenantId, disbursementId, segunda.cashSessionId,
          segunda.cashRegisterId, segunda.cashMovementId
        ]
      );
      const summary = await cashRepository.sessionSummary(
        client, fixture.tenantId, sessionId
      );
      return summary.find((line: any) => line.code === 'CASH').expectedAmount;
    });
    assert.equal(efectivo, '40000.00', 'Salieron 20,000 una sola vez.');
  });

  // --- Integridad defendida por PostgreSQL ---------------------------------
  await t.test('la base rechaza un desembolso en efectivo sin su movimiento', async () => {
    await assert.rejects(
      withTenant(fixture.tenantId, async (client) => {
        const loanId = await seedLoan(client, '5000.00');
        await seedDisbursement(client, loanId, '5000.00');
        // Se deja sin movimiento de caja a propósito: al cerrar la
        // transacción, la guarda diferida tiene que abortarla.
      }),
      (error: any) => /LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING/.test(String(error.message))
    );
  });

  await t.test('la base rechaza una salida de caja de desembolso sin origen', async () => {
    await assert.rejects(
      withTenant(fixture.tenantId, async (client) => {
        const sessionId = await seedSession(client, 10000);
        await cashRepository.createMovement(client, {
          tenantId: fixture.tenantId,
          branchId: fixture.branchId,
          sessionId,
          movementType: 'LOAN_DISBURSEMENT',
          direction: 'OUTFLOW',
          category: 'Desembolso sin préstamo',
          amount: 1000,
          currency: fixture.currency,
          operationalDate: '2026-09-11',
          reason: 'Salida huérfana',
          evidenceUrls: [],
          actorId: fixture.ownerId,
          idempotencyKey: randomUUID(),
          sequenceCode: null
        });
      }),
      (error: any) => error.code === '23514'
        && String(error.constraint) === 'cash_movements_disbursement_link_116'
    );
  });

  // --- Reverso -------------------------------------------------------------
  await t.test('el reverso devuelve el efectivo sin tocar la salida original', async () => {
    const resultado = await withTenant(fixture.tenantId, async (client) => {
      const loanId = await seedLoan(client, '15000.00');
      const sessionId = await seedSession(client, 40000, '1000.00');
      const disbursementId = await seedDisbursement(client, loanId, '15000.00');
      const salida = await disbursementService.disburseCash(client, {
        tenantId: fixture.tenantId,
        actorId: fixture.ownerId,
        actorIsOwner: true,
        loanId,
        disbursementId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: '15000.00',
        operationalDate: '2026-09-11',
        cashSessionId: sessionId,
        denominationLines: [note(fixture, '1000.00', 15)]
      });
      await client.query(
        `UPDATE loan_disbursements
            SET cash_session_id=$3, cash_register_id=$4, cash_movement_id=$5
          WHERE tenant_id=$1 AND id=$2`,
        [
          fixture.tenantId, disbursementId, salida.cashSessionId,
          salida.cashRegisterId, salida.cashMovementId
        ]
      );
      const reverso = await disbursementService.reverseCashDisbursement(client, {
        tenantId: fixture.tenantId,
        actorId: fixture.ownerId,
        disbursementId,
        branchId: fixture.branchId,
        cashSessionId: sessionId,
        currency: fixture.currency,
        amount: '15000.00',
        operationalDate: '2026-09-11',
        reason: 'Reverso de prueba del desembolso'
      });
      const original = await client.query(
        `SELECT status, amount::text AS amount FROM cash_movements
          WHERE tenant_id=$1 AND id=$2`,
        [fixture.tenantId, salida.cashMovementId]
      );
      const summary = await cashRepository.sessionSummary(
        client, fixture.tenantId, sessionId
      );
      return {
        reverso,
        original: original.rows[0],
        efectivo: summary.find((line: any) => line.code === 'CASH').expectedAmount
      };
    });

    assert.notEqual(resultado.reverso, resultado.original.id);
    assert.equal(
      resultado.original.status, 'POSTED',
      'La salida original no se edita ni se anula: sigue siendo un hecho.'
    );
    assert.equal(resultado.original.amount, '15000.00');
    assert.equal(
      resultado.efectivo, '40000.00',
      'Salieron 15,000 y volvieron 15,000: la caja queda como estaba.'
    );
  });

  /*
   * Dos desembolsos a la vez sobre el último efectivo.
   *
   * Es el caso que una comprobación en la aplicación no basta para cubrir: los
   * dos leen el mismo saldo, los dos concluyen que alcanza y los dos pagan. Lo
   * que lo impide es el cerrojo de fila sobre la jornada: el segundo espera a
   * que el primero confirme y entonces ve la caja como quedó.
   */
  await t.test('dos desembolsos simultáneos no vacían la caja dos veces', async () => {
    const sessionId = await withTenant(fixture.tenantId, (client) => seedSession(client, 50000, '1000.00'));
    // Solo los préstamos se siembran antes. El desembolso nace dentro de cada
    // intento: uno escrito por adelantado y sin su movimiento de caja sería
    // justo lo que la guarda diferida tiene que rechazar.
    const [loanA, loanB] = await withTenant(fixture.tenantId, async (client) => [
      await seedLoan(client, '30000.00'),
      await seedLoan(client, '30000.00')
    ]);

    const intentar = async (loanId: string, esperar: number) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true),
                  set_config('app.branch_scope_enabled', 'false', true),
                  set_config('app.branch_all', 'true', true),
                  set_config('app.branch_ids', '', true)`,
          [fixture.tenantId]
        );
        const disbursementId = await seedDisbursement(client, loanId, '30000.00');
        const salida = await disbursementService.disburseCash(client, {
          tenantId: fixture.tenantId,
          actorId: fixture.ownerId,
          actorIsOwner: true,
          loanId,
          disbursementId,
          branchId: fixture.branchId,
          currency: fixture.currency,
          amount: '30000.00',
          operationalDate: '2026-09-11',
          cashSessionId: sessionId,
          denominationLines: [note(fixture, '1000.00', 30)]
        });
        await client.query(
          `UPDATE loan_disbursements
              SET cash_session_id=$3, cash_register_id=$4, cash_movement_id=$5
            WHERE tenant_id=$1 AND id=$2`,
          [
            fixture.tenantId, disbursementId, salida.cashSessionId,
            salida.cashRegisterId, salida.cashMovementId
          ]
        );
        // Se retiene el cerrojo un instante para que las dos peticiones se
        // solapen de verdad y no se sirvan una detrás de otra por casualidad.
        await new Promise((resolve) => setTimeout(resolve, esperar));
        await client.query('COMMIT');
        return 'pagado';
      } catch (error: any) {
        await client.query('ROLLBACK').catch(() => undefined);
        return error.code ?? 'error';
      } finally {
        client.release();
      }
    };

    const resultados = await Promise.all([
      intentar(loanA, 150),
      intentar(loanB, 0)
    ]);
    assert.equal(
      resultados.filter((valor) => valor === 'pagado').length, 1,
      `Solo uno de los dos podía pagarse; salió ${JSON.stringify(resultados)}.`
    );
    assert.ok(
      resultados.includes('CASH_DISBURSEMENT_INSUFFICIENT_FUNDS'),
      `El otro debe quedarse sin efectivo; salió ${JSON.stringify(resultados)}.`
    );

    const efectivo = await withTenant(fixture.tenantId, async (client) => {
      const summary = await cashRepository.sessionSummary(
        client, fixture.tenantId, sessionId
      );
      return summary.find((line: any) => line.code === 'CASH').expectedAmount;
    });
    assert.equal(efectivo, '20000.00', 'La caja entregó 30,000 una sola vez.');
  });

  // --- Contabilidad --------------------------------------------------------
  await t.test('el asiento del desembolso es idempotente', async () => {
    const resultado = await withTenant(fixture.tenantId, async (client) => {
      // 124: el hecho contable prueba su hecho de negocio: un desembolso real
      // (bancario: el de efectivo exige su movimiento de caja al confirmar).
      const sourceId = (await client.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, metadata, method, amount, currency, branch_id)
         VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,'{}'::jsonb,'TRANSFER',15000,$6,$7) RETURNING id`,
        [fixture.tenantId, await seedLoan(client, '15000.00'), randomUUID(), 'b'.repeat(64), fixture.ownerId, fixture.currency, fixture.branchId]
      )).rows[0].id as string;
      // Este caso mira el camino sin mapeo: el fixture ya lo trae (como el
      // alta real), así que se retira aquí el del desembolso bancario.
      // 124: una fila de configuración solo se retira con actor y momento.
      await client.query(
        `UPDATE accounting_operation_mappings
            SET status = 'INACTIVE', disabled_by = $2, disabled_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND operation_type = 'LOAN_DISBURSEMENT' AND status = 'ACTIVE'`,
        [fixture.tenantId, fixture.ownerId]
      );
      const primero = await ledger.recordAccountingEvent(client, {
        tenantId: fixture.tenantId,
        operationType: 'LOAN_DISBURSEMENT',
        sourceType: 'loan_disbursement',
        sourceId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: '15000.00',
        operationalDate: '2026-09-11',
        description: 'Desembolso de prueba',
        actorId: fixture.ownerId
      });
      const segundo = await ledger.recordAccountingEvent(client, {
        tenantId: fixture.tenantId,
        operationType: 'LOAN_DISBURSEMENT',
        sourceType: 'loan_disbursement',
        sourceId,
        branchId: fixture.branchId,
        currency: fixture.currency,
        amount: '15000.00',
        operationalDate: '2026-09-11',
        description: 'Desembolso de prueba repetido',
        actorId: fixture.ownerId
      });
      const incidencias = await client.query(
        `SELECT count(*)::int AS total FROM accounting_unmapped_operations
          WHERE tenant_id=$1 AND source_id=$2`,
        [fixture.tenantId, sourceId]
      );
      return { primero, segundo, incidencias: incidencias.rows[0].total };
    });

    // Sin mapeo configurado la operación no se bloquea: queda la incidencia
    // para que el contable la resuelva, y repetirla no la duplica.
    assert.equal(resultado.primero.posted, false);
    assert.equal(resultado.segundo.posted, false);
    assert.equal(resultado.incidencias, 1);
  });
});
