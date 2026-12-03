import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../core/session.service';

@Component({
  selector: 'app-economic-group-link',
  imports: [RouterLink],
  template: `
    @if (exposure() ? canReport : canOpen) {
      <a class="button secondary small"
        [routerLink]="exposure() ? '/reportes/economic-group-exposure' : '/clientes/grupos-economicos'"
        [queryParams]="!exposure() && clientId() ? { cliente: clientId() } : null">
        {{ exposure() ? 'Exposición y concentración' : 'Grupos económicos' }}
      </a>
    }
  `
})
export class EconomicGroupLinkComponent {
  private readonly session = inject(SessionService);
  readonly clientId = input<string | null>();
  readonly exposure = input(false);
  get canOpen() {
    return ['clients.view', 'clients.compliance.view', 'branches.view-all'].every(key => this.session.hasPermission(key))
      && this.session.session()?.roleCode !== 'COLLECTOR'
      && !this.session.session()?.permissions.includes('portfolio.assigned');
  }
  get canReport() {
    return this.canOpen && this.session.hasPermission('reports.view') && this.session.hasPermission('loans.view');
  }
}
