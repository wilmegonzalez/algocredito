import { readFile } from 'node:fs/promises';
import type { Request } from 'express';
import { config } from '../../core/config/environment.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { checkClamAvHealth } from '../../shared/malware-scanner.js';
import * as repository from './readiness.repository.js';
import {
  productionChecklist,
  readinessSummary,
  setupChecklist,
  type InfrastructureState
} from './readiness.rules.js';

/**
 * Estado de los respaldos, leído del archivo que escribe
 * `deployment/scripts/backup.sh`. Si el archivo no existe todavía —una
 * instalación recién hecha— se responde "sin respaldos", que es la verdad,
 * en lugar de fallar.
 */
async function backupState(): Promise<{
  configured: boolean;
  lastBackupAt: string | null;
  restoreTested: boolean;
}> {
  try {
    const raw = await readFile(config.BACKUP_STATUS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as {
      lastBackupAt?: string;
      lastBackupOk?: boolean;
      restoreTestedAt?: string;
    };
    const lastBackupAt = parsed.lastBackupOk === true && parsed.lastBackupAt
      ? parsed.lastBackupAt
      : null;
    // Una copia demasiado vieja no cuenta como respaldo vigente.
    const fresh = lastBackupAt
      ? Date.now() - new Date(lastBackupAt).getTime()
        <= config.BACKUP_MAX_AGE_HOURS * 3_600_000
      : false;
    return {
      configured: true,
      lastBackupAt: fresh ? lastBackupAt : null,
      restoreTested: Boolean(parsed.restoreTestedAt)
    };
  } catch {
    return { configured: false, lastBackupAt: null, restoreTested: false };
  }
}

async function infrastructureState(
  schemaVersion: number,
  rls: { forced: number; total: number }
): Promise<InfrastructureState> {
  const backup = await backupState();
  let clamavEnabled = false;
  if (config.MALWARE_SCANNER !== 'disabled') {
    try {
      const health = await checkClamAvHealth();
      clamavEnabled = health.status === 'ok';
    } catch {
      clamavEnabled = false;
    }
  }
  return {
    schemaVersion,
    expectedSchemaVersion: config.EXPECTED_SCHEMA_VERSION,
    rlsForcedTables: rls.forced,
    rlsExpectedTables: rls.total,
    // En producción el arranque ya rechaza orígenes que no sean HTTPS.
    httpsEnforced: config.WEB_ORIGINS.every(
      (origin) => origin.startsWith('https://')
    ),
    clamavEnabled,
    backupConfigured: backup.configured,
    lastBackupAt: backup.lastBackupAt,
    restoreTested: backup.restoreTested
  };
}

/** Asistente de configuración inicial: qué falta para comenzar a operar. */
export async function setupStatus(req: Request) {
  const auth = authOf(req);
  return repository.readinessRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const state = await repository.tenantState(client, auth.tenantId);
      const items = setupChecklist(state ?? {});
      return {
        ...readinessSummary(items),
        cashModuleEnabled: state?.cashModuleEnabled === true,
        emailEnabled: state?.emailEnabled === true,
        setupCompletedAt: state?.setupCompletedAt ?? null,
        items
      };
    }
  );
}

/**
 * Checklist de salida a producción. Suma la infraestructura al estado de la
 * empresa: esquema, RLS, HTTPS, ClamAV y respaldos.
 */
export async function productionStatus(req: Request) {
  const auth = authOf(req);
  return repository.readinessRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const state = await repository.tenantState(client, auth.tenantId);
      const schemaVersion = await repository.schemaVersion(client);
      const rls = await repository.rlsCoverage(client);
      const infrastructure = await infrastructureState(schemaVersion, rls);
      const items = productionChecklist(state ?? {}, infrastructure);
      return {
        ...readinessSummary(items),
        cashModuleEnabled: state?.cashModuleEnabled === true,
        emailEnabled: state?.emailEnabled === true,
        infrastructure,
        items
      };
    }
  );
}

/**
 * Marca la configuración inicial como terminada. Solo se permite cuando el
 * asistente no tiene pendientes obligatorios: el sello no puede mentir.
 */
export async function completeSetup(req: Request) {
  const auth = authOf(req);
  return repository.readinessRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const state = await repository.tenantState(client, auth.tenantId);
      const items = setupChecklist(state ?? {});
      const summary = readinessSummary(items);
      if (summary.pendingRequired > 0) {
        throw {
          status: 409,
          code: 'SETUP_INCOMPLETE',
          message: 'Todavía hay requisitos obligatorios pendientes.',
          details: {
            pending: items
              .filter(
                (item) => item.severity === 'REQUIRED' && item.status === 'PENDING'
              )
              .map((item) => item.label)
          }
        };
      }
      const completed = await repository.markSetupCompleted(
        client, auth.tenantId, auth.userId
      );
      await audit(
        client, auth.tenantId, auth.userId, 'TENANT_SETUP_COMPLETED',
        'organization', auth.tenantId,
        { stage: summary.stage, total: summary.total, ok: summary.ok }
      );
      return { ...completed, ...summary };
    }
  );
}
