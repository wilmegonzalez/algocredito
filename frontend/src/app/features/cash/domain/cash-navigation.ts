import {
  LucideCreditCard as CreditCard,
  LucideSettings2 as Settings2,
  LucideVault as Vault
} from '@lucide/angular';

export const CASH_GROUPS = [
  {
    id: 'caja', label: 'Caja', title: 'Caja y conciliación', icon: CreditCard,
    defaultSection: 'operation', sections: ['operation', 'sessions', 'reconciliation']
  },
  {
    id: 'boveda', label: 'Bóveda y efectivo', title: 'Bóveda y efectivo', icon: Vault,
    defaultSection: 'cash', sections: ['cash']
  },
  {
    id: 'administracion', label: 'Administración', title: 'Administración de caja', icon: Settings2,
    defaultSection: 'administration', sections: ['administration']
  }
] as const;

export type CashWorkspaceSection = (typeof CASH_GROUPS)[number]['sections'][number];

export function cashGroupForSection(section: string | null) {
  return CASH_GROUPS.find((group) => group.sections.some((item) => item === section));
}
