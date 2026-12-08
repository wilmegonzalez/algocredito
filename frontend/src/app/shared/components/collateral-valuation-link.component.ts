import { clientScopeIsAssigned } from '../utils/client-access';
import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../core/session.service';

@Component({
  selector:'app-collateral-valuation-link',
  imports:[RouterLink],
  template:`@if (visible) {
    <a class="button secondary small" routerLink="/valoracion-garantias"
      [queryParams]="{cliente:clientId() || null,credito:loanId() || null,bien:collateralId() || null}">Valoración y cobertura</a>
  }`
})
export class CollateralValuationLinkComponent {
  private readonly session=inject(SessionService);
  readonly clientId=input<string|null>();
  readonly loanId=input<string|null>();
  readonly collateralId=input<string|null>();
  get visible(){
    return ['guarantees.view','loans.view','clients.view','branches.view-all'].every(key=>this.session.hasPermission(key)) && !clientScopeIsAssigned(this.session.session()?.permissions);
  }
}
