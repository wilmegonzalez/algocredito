import { Injectable, computed, signal } from '@angular/core';

export interface AdminProfile { id: string; email: string; displayName: string; roles: string[]; permissions: string[]; features?: Partial<Record<'passwordRecovery' | 'institutionDocuments' | 'institutionApproval', boolean>> }

@Injectable({ providedIn: 'root' })
export class SessionStore {
  readonly admin = signal<AdminProfile | null>(null);
  readonly csrf = signal<string | null>(null);
  readonly authenticated = computed(() => this.admin() !== null);

  set(admin: AdminProfile, csrf: string): void { this.admin.set(admin); this.csrf.set(csrf); }
  clear(): void { this.admin.set(null); this.csrf.set(null); }
  can(permission: string): boolean { return this.admin()?.permissions.includes(permission) ?? false; }
  feature(name: 'passwordRecovery' | 'institutionDocuments' | 'institutionApproval'): boolean { return this.admin()?.features?.[name] === true; }
  hasRole(...roles: string[]): boolean { return roles.some((role) => this.admin()?.roles.includes(role)); }
}
