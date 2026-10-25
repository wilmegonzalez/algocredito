import { Component } from '@angular/core';
import { AccountsPage } from '../features/accounts/pages/accounts.page';
import { OpeningClientComponent } from '../features/customers/components/opening-client.component';

/** Composition boundary: neither feature imports the other to register a customer. */
@Component({
  standalone: true, imports: [AccountsPage, OpeningClientComponent],
  template: `<app-accounts-page #accounts>
    @if (accounts.opening.open && accounts.creatingOpeningClient) {
      <app-opening-client (closed)="accounts.returnToOpening()" (created)="accounts.openingClientCreated($event)" />
    }
  </app-accounts-page>`
})
export class AccountOpeningPage {}
