import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import {
  LucideCircleCheck as CircleCheck,
  LucideCircleAlert as CircleAlert,
  LucideMinus as Minus,
  LucideRocket as Rocket
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReadinessApiService } from '../data-access/readiness-api.service';
import type {
  ProductionReadiness,
  ReadinessItem,
  ReadinessStage,
  SetupReadiness
} from '../models/readiness.models';

const STAGE_LABELS: Readonly<Record<ReadinessStage, string>> = {
  CONFIGURACION_PENDIENTE: 'Configuración pendiente',
  LISTA_PARA_PRUEBAS: 'Lista para pruebas',
  LISTA_PARA_PRODUCCION: 'Lista para producción'
};

const STAGE_DETAIL: Readonly<Record<ReadinessStage, string>> = {
  CONFIGURACION_PENDIENTE:
    'Faltan datos básicos para poder registrar clientes, préstamos y pagos.',
  LISTA_PARA_PRUEBAS:
    'Ya puedes operar en pruebas. Resuelve lo pendiente antes de salir a producción.',
  LISTA_PARA_PRODUCCION:
    'Todos los requisitos obligatorios están cubiertos.'
};

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [ AppDatePipe,PageHeaderComponent, CommonModule, RouterLink, IconComponent],
  templateUrl: './readiness.page.html',
  styleUrl: './readiness.page.scss'
})
export class ReadinessPage implements OnInit {
  private readonly api = inject(ReadinessApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = { CircleCheck, CircleAlert, Minus, Rocket };

  setup: SetupReadiness | null = null;
  production: ProductionReadiness | null = null;
  loading = true;
  completing = false;
  error = '';

  get canOpenOnboarding(): boolean {
    return this.session.session()?.deployment?.deploymentMode === 'CLOUD'
      && this.session.hasPermission('organization.manage');
  }

  get canManage(): boolean {
    return this.session.session()?.isTenantOwner === true
      || this.session.hasPermission('organization.manage');
  }

  /**
   * Quién puede ver el estado técnico de la instalación.
   *
   * Esquema, RLS, HTTPS, antivirus y respaldos no son asunto de quien presta
   * dinero: son de quien administra el servidor. Se reserva a la cuenta
   * propietaria y llega plegado, para que no ocupe la pantalla de puesta en
   * marcha de nadie más.
   */
  get canViewInfrastructure(): boolean {
    return this.session.session()?.isTenantOwner === true;
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.api.setupStatus().pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (setup) => {
        this.setup = setup;
        if (this.canManage) this.loadProduction();
      },
      error: (cause: unknown) => {
        this.error = apiErrorMessage(
          cause, 'No fue posible consultar el estado de la configuración.'
        );
      }
    });
  }

  private loadProduction(): void {
    this.api.productionStatus().pipe(
      finalize(() => this.cdr.detectChanges()),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (production) => { this.production = production; },
      error: () => {
        // El checklist de producción es complementario: si falla, el
        // asistente sigue siendo útil por sí solo.
        this.production = null;
      }
    });
  }

  completeSetup(): void {
    if (this.completing) return;
    this.completing = true;
    this.api.completeSetup().pipe(
      finalize(() => {
        this.completing = false;
        this.cdr.detectChanges();
      }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: () => {
        this.toast.success('Configuración inicial marcada como terminada.');
        this.load();
      },
      error: (cause: unknown) => {
        this.toast.error(apiErrorMessage(
          cause, 'Todavía hay requisitos obligatorios pendientes.'
        ));
      }
    });
  }

  canConfigure(item: ReadinessItem): boolean {
    if (!item.action) return false;
    if (item.key === 'company.operator') return this.session.hasPermission('accounts.view') && (this.session.hasPermission('organization.manage') || this.session.hasPermission('audit.view'));
    if (item.key === 'security.ownerMfa' && this.session.session()?.isTenantOwner !== true) return false;
    if (item.action === '/caja' && !this.setup?.cashModuleEnabled) return false;
    const permissions: Record<string, string> = {
      '/configuracion/empresa': 'organization.view', '/configuracion/sucursales': 'branches.view',
      '/usuarios': 'team.view', '/roles': 'roles.view', '/productos-prestamo': 'loan-products.view', '/caja': 'cash.view'
    };
    return item.action === '/perfil' || Boolean(permissions[item.action] && this.session.hasPermission(permissions[item.action]));
  }

  itemParams(item:ReadinessItem) {
    return {...(this.canOpenOnboarding ? {returnTo:'/configuracion-inicial'} : {}),...(item.key==='company.operator'?{seccion:'habilitacion'}:{})};
  }

  stageLabel(stage: ReadinessStage): string {
    return STAGE_LABELS[stage] ?? stage;
  }

  stageDetail(stage: ReadinessStage): string {
    return STAGE_DETAIL[stage] ?? '';
  }

  /** Agrupa los requisitos por sección para mostrarlos ordenados. */
  groupsOf(items: readonly ReadinessItem[]): { group: string; items: ReadinessItem[] }[] {
    const groups = new Map<string, ReadinessItem[]>();
    for (const item of items) {
      const bucket = groups.get(item.group) ?? [];
      bucket.push(item);
      groups.set(item.group, bucket);
    }
    return [...groups.entries()].map(([group, groupItems]) => ({
      group, items: groupItems
    }));
  }

  progressPercent(summary: { ok: number; total: number; notApplicable: number }): number {
    const applicable = summary.total - summary.notApplicable;
    if (applicable <= 0) return 100;
    return Math.round((summary.ok / applicable) * 100);
  }
}
