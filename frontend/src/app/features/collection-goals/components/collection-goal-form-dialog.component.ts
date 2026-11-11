import {AmountInputDirective} from '../../../shared/ui/amount-input.directive';
import { CurrencyNamePipe } from '../../../shared/format/format.pipes';
import {
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  Output,
  SimpleChanges
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { MonthPickerComponent } from '../../../shared/ui/month-picker.component';
import { monthlyPeriod } from '../../../shared/utils/calendar-date';
import {
  goalDateLabel,
  goalFormRequirementMessage,
  isCountMetric,
  METRIC_LABELS,
  metricLabel,
  scopeName
} from '../domain/collection-goals-page.logic';
import type { GoalForm } from '../domain/collection-goals-page.types';
import type {
  CollectionGoalMetric,
  CollectionGoalOptions,
  CollectionGoalScope
} from '../models/collection-goals.models';

@Component({
  selector: 'app-collection-goal-form-dialog',
  standalone: true,
  imports: [ AmountInputDirective, CurrencyNamePipe,
    FormsModule,
    IconComponent,
    MonthPickerComponent,
    AccessibleDialogDirective
  ],
  templateUrl: './collection-goal-form-dialog.component.html',
  styleUrls: [
    './collection-goal-dialog.shared.scss',
    './collection-goal-form-dialog.component.scss'
  ]
})
export class CollectionGoalFormDialogComponent implements OnChanges {
  private readonly confirmation = inject(ConfirmationService);

  @Input({ required: true }) initialForm!: GoalForm;
  @Input({ required: true }) options: CollectionGoalOptions | null = null;
  @Input({ required: true }) operationalDate = '';
  @Input() editing = false;
  @Input() saving = false;
  @Input() error = '';
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly saveForm = new EventEmitter<GoalForm>();

  readonly icons = { X };
  readonly metrics = Object.keys(METRIC_LABELS) as CollectionGoalMetric[];
  readonly scopes: CollectionGoalScope[] = [
    'ORGANIZATION',
    'COLLECTOR',
    'USER',
    'TEAM',
    'BRANCH',
    'SEGMENT',
    'PRODUCT',
    'GEOGRAPHY'
  ];
  model = this.blankForm();
  private initialSnapshot = '';

  get scopeUsers(): CollectionGoalOptions['users'] {
    const users = this.options?.users ?? [];
    return this.model.scopeType === 'COLLECTOR'
      ? users.filter((user) => user.roleCode === 'COLLECTOR')
      : users;
  }

  get scopeTargets(): CollectionGoalOptions['targets'] {
    return (this.options?.targets ?? []).filter(
      (target) => target.targetType === this.model.scopeType
    );
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['initialForm'] || !this.initialForm) return;
    this.model = this.copyForm(this.initialForm);
    this.initialSnapshot = JSON.stringify(this.model);
  }

  monthChanged(month: string): void {
    this.model.month = month;
    const period = monthlyPeriod(month);
    this.model.startsOn = period.startsOn;
    this.model.endsOn = period.endsOn;
  }

  scopeChanged(): void {
    Object.assign(this.model, {
      scopeUserId: '',
      scopeTargetId: '',
      branchIds: [],
      segmentId: '',
      productId: '',
      province: '',
      municipality: '',
      sector: ''
    });
  }

  toggleBranch(branchId: string, checked: boolean): void {
    this.model.branchIds = checked
      ? [...new Set([...this.model.branchIds, branchId])]
      : this.model.branchIds.filter((id) => id !== branchId);
  }

  metricChanged(): void {
    if (this.model.metricType !== 'AGING_BALANCE_REDUCTION') {
      this.model.agingBucketCodes = [];
    }
  }

  submit(): void {
    if (this.saving || this.requirementMessage()) return;
    this.saveForm.emit(this.copyForm(this.model));
  }

  async requestClose(): Promise<void> {
    if (this.saving) return;
    if (JSON.stringify(this.model) !== this.initialSnapshot) {
      const confirmed = await this.confirmation.ask({
        title: 'Cerrar formulario',
        message: 'Hay cambios sin guardar.',
        detail: 'Si cierras ahora, los cambios de la meta no se conservarán.',
        confirmLabel: 'Cerrar sin guardar',
        tone: 'danger'
      });
      if (!confirmed) return;
    }
    this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) void this.requestClose();
  }

  requirementMessage(): string {
    return goalFormRequirementMessage(this.model, this.operationalDate);
  }

  metricName(metric: CollectionGoalMetric): string {
    return metricLabel(metric);
  }

  scopeLabel(scope: CollectionGoalScope): string {
    return scopeName(scope);
  }

  dateLabel(date: string): string {
    return goalDateLabel(date);
  }

  isCount(metric: CollectionGoalMetric): boolean {
    return isCountMetric(metric);
  }

  private copyForm(form: GoalForm): GoalForm {
    return {
      ...form,
      branchIds: [...form.branchIds],
      agingBucketCodes: [...form.agingBucketCodes]
    };
  }

  private blankForm(): GoalForm {
    return {
      name: '',
      month: '',
      currency: '',
      metricType: 'TOTAL_COLLECTED',
      targetValue: null,
      scopeType: 'ORGANIZATION',
      scopeUserId: '',
      scopeTargetId: '',
      branchIds: [],
      segmentId: '',
      productId: '',
      province: '',
      municipality: '',
      sector: '',
      agingBucketCodes: [],
      startsOn: '',
      endsOn: '',
      observations: '',
      status: 'DRAFT'
    };
  }
}
