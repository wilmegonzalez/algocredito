import { ChangeDetectorRef, Component, inject, Input, OnChanges, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import type { AlgoBackBillingOverview, AlgoBackPaymentHistory } from '../models/subscription.models';
import { billingPaymentDateLabel, paymentMethodSummary, paymentProcessorLabel, paymentStatusLabel, paymentStatusTone } from '../domain/subscription-presentation';
import { currencySymbol, money } from '../../../shared/format/number-format';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  selector: 'app-algoback-payment-history', standalone: true,
  imports: [StatusBadgeComponent],
  templateUrl: './algoback-payment-history.component.html',
  styleUrl: './algoback-payment-history.component.scss'
})
export class AlgoBackPaymentHistoryComponent implements OnChanges, OnDestroy {
  @Input({required: true}) billing!: AlgoBackBillingOverview;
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

  ngOnChanges(): void { this.load(); }
  ngOnDestroy(): void { this.request?.unsubscribe(); }
  load(): void {
    this.request?.unsubscribe();
    this.loading = false; this.error = false;
    if (!this.billing.subscriptionLinked) { this.history = null; return; }
    this.loading = true;
    this.request = this.api.algoBackPayments().subscribe({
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
