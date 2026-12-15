import base from './playwright.design-system.config';
import { defineConfig } from '@playwright/test';
// El historial de arqueos y el cierre con arqueo activo van en su propia ejecución (playwright.cash-audits):
// juntos superan el límite de inicios de sesión por IP del harness.
export default defineConfig({ ...base, testDir: './e2e/cash158', testIgnore: ['**/audit-history.e2e.ts', '**/audit-closure.e2e.ts', '**/guided-closure.e2e.ts'] });
