import { CommonModule } from '@angular/common';
import { Component, DestroyRef, EventEmitter, Input, Output, effect, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, switchMap, of, catchError, startWith } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SensitiveBrowserStateService } from '../../../core/sensitive-browser-state.service';
import { SecurityApiService, type PermissionAuditResult } from '../data-access/security-api.service';
import type { PermissionGroup } from '../models/security.models';

@Component({
  selector: 'app-permission-audit',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './permission-audit.component.html',
  styles: [`
    :host { display: block; }
    .audit-panel { padding: 1rem; margin-block: 1rem; }
    .controls { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; }
    .controls label { display: grid; gap: .35rem; flex: 1 1 14rem; }
    .result { margin-top: 1rem; }
    .role-list { display: flex; flex-wrap: wrap; gap: .5rem; }
    .role-list button { text-align: left; }
    .table-wrapper { overflow-x: auto; }
    td { vertical-align: top; }
    .status { display: block; }
  `]
})
export class PermissionAuditComponent {
  @Input({ required: true }) catalog: PermissionGroup[] = [];
  @Output() readonly roleSelected = new EventEmitter<string>();
  private readonly api = inject(SecurityApiService);
  private readonly destroy = inject(DestroyRef);
  private readonly branch = inject(BranchSelectionService);
  private readonly sensitive = inject(SensitiveBrowserStateService);
  private readonly requests = new Subject<{ permission: string; search: string; page: number } | null>();
  protected module = '';
  protected permission = '';
  protected permissionSearch = '';
  protected search = '';
  protected page = 1;
  protected loading = false;
  private activeQuery: {permission:string;search:string} | null = null;
  protected exporting = false;
  protected error = '';
  protected result: PermissionAuditResult | null = null;

  constructor() {
    this.requests.pipe(
      switchMap(query => query ? this.api.permissionAudit(query).pipe(
        startWith(null),
        catchError(() => of('error' as const))
      ) : of('clear' as const)),
      takeUntilDestroyed(this.destroy)
    ).subscribe(result => {
      this.loading = result === null;
      this.error = result === 'error' ? 'No pudimos consultar los accesos. Intenta de nuevo.' : '';
      this.result = result && result !== 'error' && result !== 'clear' ? result : null;
    });
    const unregister = this.sensitive.onClear(() => this.clearResult());
    this.destroy.onDestroy(unregister);
    effect(() => {
      this.branch.selected();
      this.clearResult();
    });
  }

  private clearResult() {
    this.requests.next(null);
    this.activeQuery = null;
    this.search = '';
    this.page = 1;
  }

  protected get permissions() {
    return this.catalog.filter(group => !this.module || group.group === this.module)
      .flatMap(group => group.permissions)
      .filter(item => `${item.label} ${item.key}`.toLowerCase().includes(this.permissionSearch.trim().toLowerCase()));
  }

  protected changeModule() {
    this.permission = '';
    this.result = null;
    this.requests.next(null);
  }

  protected exportMatrix(format: 'csv'|'xlsx') {
    const query=this.activeQuery;
    if (!query || this.exporting || !this.result?.canExport) return;
    this.exporting=true;
    this.api.exportPermissionAudit(query.permission,query.search,format).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: blob=>{
          this.exporting=false;
          if (this.activeQuery!==query) return;
          const url=URL.createObjectURL(blob);
          const anchor=document.createElement('a');
          anchor.href=url;
          anchor.download=`matriz-permisos.${format}`;
          anchor.click();
          setTimeout(()=>URL.revokeObjectURL(url),1000);
        },
        error: ()=>{ this.exporting=false; this.error='No pudimos exportar la matriz. Revisa tu acceso o acota la búsqueda.'; }
      });
  }

  protected run(page = 1) {
    if (!this.permission) return;
    this.page = page;
    this.activeQuery = { permission:this.permission, search:this.search.trim() };
    this.requests.next({ ...this.activeQuery, page });
  }
}
