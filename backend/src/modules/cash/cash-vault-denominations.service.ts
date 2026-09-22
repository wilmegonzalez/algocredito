import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as vaultRepository from './cash-vault.repository.js';

/**
 * Los billetes de la bóveda, resueltos contra el catálogo y contra lo que
 * realmente hay dentro.
 *
 * Vive aparte de los servicios que lo usan —bóveda, transferencias,
 * diferencias— porque los tres mueven efectivo físico de la misma bóveda y
 * las reglas tienen que ser una sola: el valor lo pone el catálogo, el total
 * lo suma el servidor, y de la bóveda no puede salir un billete que no está.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

export interface VaultLine {
  denominationId: string;
  quantity: number;
}

/**
 * Suma el desglose usando el valor facial del catálogo.
 *
 * Nunca el total que venga en la petición: ese es el número que se quiere
 * comprobar, no el que se quiere creer.
 */
export async function resolveVaultTotal(
  client: PoolClient,
  currency: string,
  lines: readonly VaultLine[]
): Promise<bigint> {
  if (!lines.length) {
    throw controlled(
      422,
      'CASH_DENOMINATION_REQUIRED',
      'Indica las denominaciones físicas de esta operación de bóveda.'
    );
  }
  const denominations = await denominationRepository.denominationsByIds(
    client, lines.map((line) => line.denominationId)
  );
  let totalMinor = 0n;
  for (const line of lines) {
    const denomination = denominations.find((row) => row.id === line.denominationId);
    if (!denomination || denomination.currency !== currency) {
      throw controlled(
        422,
        'CASH_DENOMINATION_INVALID',
        'Una denominación indicada no corresponde a la moneda de la bóveda.'
      );
    }
    totalMinor += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
  }
  return totalMinor;
}

/**
 * Comprueba el desglose contra el importe declarado de la operación.
 *
 * Devuelve el total en unidades menores para que el llamador no lo recalcule
 * y los dos números no puedan separarse por el camino.
 */
export async function assertVaultLinesMatchAmount(
  client: PoolClient,
  currency: string,
  amount: string | number,
  lines: readonly VaultLine[]
): Promise<string> {
  const totalMinor = await resolveVaultTotal(client, currency, lines);
  if (totalMinor !== moneyToMinor(String(amount))) {
    throw controlled(
      422,
      'CASH_DENOMINATION_SUM_MISMATCH',
      'La suma de las denominaciones no coincide con el monto de la operación.'
    );
  }
  return minorToMoneyText(totalMinor);
}

/**
 * De la bóveda no sale un billete que no está dentro.
 *
 * Se comprueba con la fila de la bóveda ya bloqueada por quien llama: sin ese
 * cerrojo, dos salidas simultáneas podrían leer el mismo inventario y llevarse
 * las mismas unidades dos veces.
 */
export async function assertVaultHasDenominations(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  lines: readonly VaultLine[]
): Promise<void> {
  const inventory = await vaultRepository.vaultInventory(client, tenantId, vaultId);
  const disponible = new Map(
    inventory.map((row) => [row.denominationId, row.quantity])
  );
  for (const line of lines) {
    if ((disponible.get(line.denominationId) ?? 0) < line.quantity) {
      throw controlled(
        422,
        'CASH_VAULT_DENOMINATION_INSUFFICIENT',
        'La bóveda no tiene suficientes unidades de una de las denominaciones '
          + 'indicadas.'
      );
    }
  }
}
