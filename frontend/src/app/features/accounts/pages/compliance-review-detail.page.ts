import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { LucideArrowLeft as ArrowLeft } from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ClientAccountsPanelComponent } from '../components/client-accounts-panel.component';

/**
 * Expediente de cumplimiento de un cliente. La bandeja lista; aquí se consulta la evaluación,
 * sus documentos y el historial, y se prepara o decide según el estado y los permisos reales.
 */
@Component({
  standalone: true,
  imports: [RouterLink, IconComponent, PageHeaderComponent, ClientAccountsPanelComponent],
  template: `
    <a class="back-link" routerLink="/clientes/cumplimiento" [state]="openingNavigation.encode(openingReturn)">
      <lucide-icon [img]="icons.ArrowLeft" [size]="15" /> Bandeja de revisión
    </a>
    @if (valid) {
      <app-page-header eyebrow="Expediente de cumplimiento" [title]="clientName || 'Expediente de cumplimiento'"
        description="Evaluación de riesgo, documentos y decisión de revisión del cliente.">
        @if (canViewClient) {
          <a class="button secondary" [routerLink]="['/clientes', clientId]" [state]="openingNavigation.encode(openingReturn, clientId)">Ver ficha del cliente</a>
        }
      </app-page-header>
      @if (openingReturn) {
        <p class="notice info return-notice">Estás completando un requisito de una apertura. Al terminar, vuelve para comprobar los requisitos del titular.
          <a class="button secondary small" routerLink="/cuentas" [state]="openingNavigation.encode(openingReturn)">Volver a la apertura y comprobar</a></p>
      }
      <app-client-accounts-panel [clientId]="clientId" [openingReturn]="openingReturn" section="compliance" [inQueue]="true" (clientLoaded)="onClientLoaded($event)" />
    } @else {
      <app-page-header eyebrow="Expediente de cumplimiento" title="Expediente no disponible" />
      <p class="notice warning" role="alert">La referencia del cliente no es válida. Vuelve a la bandeja y selecciona el expediente.</p>
    }
  `,
  styles: [`:host{display:block;min-width:0}.return-notice{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin:0 0 14px}`]
})
export class ComplianceReviewDetailPage {
  readonly openingNavigation = inject(OpeningNavigationService);
  readonly openingReturn = this.openingNavigation.read()?.opening ?? null;
  private readonly session = inject(SessionService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { ArrowLeft };
  readonly clientId = inject(ActivatedRoute).snapshot.paramMap.get('clienteId') ?? '';
  readonly valid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(this.clientId);
  clientName = '';
  onClientLoaded(name: string) { this.clientName = name; this.cdr.markForCheck(); }
  get canViewClient(): boolean { return this.session.hasPermission('clients.view'); }
}
