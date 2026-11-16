import { ChangeDetectorRef, Component, inject, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { Subscription } from 'rxjs';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import type { AlgoBackBillingOverview, AlgoBackPaymentHistory } from '../models/subscription.models';
import { billingPaymentDateLabel, paymentMethodSummary, paymentProcessorLabel, paymentStatusLabel, paymentStatusTone } from '../domain/subscription-presentation';
import { currencySymbol, money } from '../../../shared/format/number-format';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  selector: 'app-algoback-payment-history', standalone: true,
  imports: [StatusBadgeComponent,FormsModule,PaginationBarComponent,AccessibleTablesDirective],
  templateUrl: './algoback-payment-history.component.html',
  styleUrl: './algoback-payment-history.component.scss'
})
export class AlgoBackPaymentHistoryComponent implements OnChanges, OnDestroy {
  @Input({required: true}) billing!: AlgoBackBillingOverview;
  @Input() active = true;
  private reloadNeeded = true;
  page = 1;
  filters = {q:'',status:'',method:'',desde:'',hasta:''};
  private applied = {...this.filters};
  filterError = '';
  get totalPages():number {return Math.max(1,Math.ceil((this.history?.total??0)/(this.history?.limit??25)));}
  applyFilters():void {
    if(this.filters.desde&&this.filters.hasta&&this.filters.desde>this.filters.hasta){this.filterError='La fecha inicial debe ser anterior a la final.';return;}
    this.filterError='';this.applied={...this.filters};this.page=1;this.load();
  }
  clearFilters():void {this.filters={q:'',status:'',method:'',desde:'',hasta:''};this.applyFilters();}
  changePage(page:number):void {if(this.loading||page<1||page>this.totalPages||page===this.page)return;this.page=page;this.load();}
  private readonly api = inject(SubscriptionApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private request?: Subscription;
  history: AlgoBackPaymentHistory | null = null;
  loading = false;
  error = false;
  expandedPaymentId: number | null = null;
  readonly paymentDateLabel = billingPaymentDateLabel;
  readonly paymentMethodLabel = paymentMethodSummary;
  readonly paymentProcessorLabel = paymentProcessorLabel;
  readonly paymentStatusLabel = paymentStatusLabel;
  readonly paymentStatusTone = paymentStatusTone;

  ngOnChanges(changes:SimpleChanges): void {if(changes['billing'])this.reloadNeeded=true;if(this.active&&this.reloadNeeded)this.load();}
  ngOnDestroy(): void { this.request?.unsubscribe(); }
  load(): void {
    if(!this.active){this.reloadNeeded=true;return;}
    this.reloadNeeded=false;
    this.request?.unsubscribe();
    this.history=null;this.expandedPaymentId=null;
    this.loading = false; this.error = false;
    if (!this.billing.subscriptionLinked) { this.history = null; return; }
    this.loading = true;
    this.request = this.api.algoBackPayments({page:this.page,...this.applied}).subscribe({
      next: history => { this.history = history; this.loading = false; this.cdr.markForCheck(); },
      error: () => { this.error = true; this.loading = false; this.cdr.markForCheck(); }
    });
  }
  togglePaymentDetail(paymentId: number): void {
    this.expandedPaymentId = this.expandedPaymentId === paymentId ? null : paymentId;
  }
  formatMoney(value: number, currency: string | null | undefined): string {
    return money(value, currency ?? 'USD');
  }

  formatExchangeRate(
    value: number,
    chargedCurrency: string,
    sourceCurrency: string
  ): string {
    return `${money(value, chargedCurrency)} / ${currencySymbol(sourceCurrency)}1`;
  }

}
