import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppDatePipe, LabelPipe } from '../../../shared/format/format.pipes';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { formatMoney } from '../../../shared/utils/currency';
import type { CollectionHistory } from '../models/collections.models';

/** Read-only presentation reused by Collections and the existing loan operations screen. */
@Component({
  selector:'app-collection-history', standalone:true,
  imports:[AppDatePipe,LabelPipe,RouterLink,StatusBadgeComponent],
  templateUrl:'./collection-history.component.html',
  styles:[`:host{display:block}.history-list{display:grid;gap:12px;padding:16px}.history-list article{padding:12px;border:1px solid var(--border);border-radius:8px;display:grid;gap:5px}.history-list small,.history-list p{color:var(--text-neutral-muted);margin:0;overflow-wrap:anywhere;white-space:pre-wrap}`]
})
export class CollectionHistoryComponent {
  @Input() history: CollectionHistory | null = null;
  @Input() currency = 'DOP';
  @Input() paymentLoanId: string | null = null;
  money(value:number):string { return formatMoney(value,this.currency); }
}
