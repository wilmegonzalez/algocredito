import { Component, EventEmitter, Input, Output } from '@angular/core';
import type { AuditLog } from '../../../shared/models/audit.models';
import {
  auditActionLabel,
  displayValue,
  entityLabel,
  fieldLabel
} from '../../../shared/utils/ui-language';

@Component({
  selector: 'app-loan-audit',
  standalone: true,
  templateUrl: './loan-audit.component.html',
  styleUrl: './loan-audit.component.scss'
})
export class LoanAuditComponent {
  @Input() events: readonly AuditLog[] = [];
  @Input() total = 0;
  @Input() page = 1;
  @Input() totalPages = 1;

  @Output() readonly pageChange = new EventEmitter<number>();

  dateTime(value: string): string {
    return new Intl.DateTimeFormat('es-DO', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date(value));
  }

  auditAction(value: string): string { return auditActionLabel(value); }
  auditEntity(value: string): string { return entityLabel(value); }
  auditField(value: string): string { return fieldLabel(value); }
  auditValue(value: unknown): string { return displayValue(value); }

  metadataEntries(event: AuditLog): [string, unknown][] {
    return Object.entries(event.metadata ?? {})
      .filter(([, value]) => value !== undefined && value !== null);
  }
}
