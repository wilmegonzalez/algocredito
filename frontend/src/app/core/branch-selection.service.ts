import { Injectable, signal } from '@angular/core';
import type { BranchContextResponse } from '../shared/models/branch-context.models';

const STORAGE_PREFIX = 'app_branch_';

@Injectable({ providedIn: 'root' })
export class BranchSelectionService {
  private tenantId = '';
  readonly selected = signal<string | null>(null);
  readonly context = signal<BranchContextResponse | null>(null);

  prepareTenant(tenantId: string): void {
    if (this.tenantId === tenantId) return;
    this.tenantId = tenantId;
    this.selected.set(sessionStorage.getItem(`${STORAGE_PREFIX}${tenantId}`));
    this.context.set(null);
  }

  initialize(context: BranchContextResponse, tenantId: string): void {
    this.tenantId = tenantId;
    const stored = this.selected();
    const validStored = stored === 'ALL'
      ? context.canViewAll
      : Boolean(stored && context.branches.some((branch) => branch.id === stored));
    const selected = validStored
      ? stored!
      : context.mode === 'ALL'
        ? 'ALL'
        : context.branchId ?? context.branches[0]?.id ?? null;
    this.context.set(context);
    this.selected.set(selected);
    if (selected) {
      sessionStorage.setItem(`${STORAGE_PREFIX}${tenantId}`, selected);
    }
  }

  select(branchId: string): void {
    const context = this.context();
    const allowed = branchId === 'ALL'
      ? context?.canViewAll
      : context?.branches.some((branch) => branch.id === branchId);
    if (!allowed) return;
    this.selected.set(branchId);
    if (this.tenantId) {
      sessionStorage.setItem(`${STORAGE_PREFIX}${this.tenantId}`, branchId);
    }
  }

  clearSelection(): void {
    if (this.tenantId) {
      sessionStorage.removeItem(`${STORAGE_PREFIX}${this.tenantId}`);
    }
    this.selected.set(null);
    this.context.set(null);
  }

  headerValue(): string | null {
    return this.selected();
  }
}
