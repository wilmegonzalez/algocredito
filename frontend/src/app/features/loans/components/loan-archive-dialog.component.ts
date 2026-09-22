import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import type { LoanArchiveRequest } from './loan-documents.component';

@Component({
  selector: 'app-loan-archive-dialog',
  standalone: true,
  imports: [FormsModule, AccessibleDialogDirective],
  templateUrl: './loan-archive-dialog.component.html',
  styleUrl: './loan-archive-dialog.component.scss'
})
export class LoanArchiveDialogComponent {
  @Input({ required: true }) target!: LoanArchiveRequest;
  @Input() archiving = false;
  @Input() archiveError = '';

  @Output() readonly closeRequested = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<string>();

  reason = '';

  submit(form: NgForm): void {
    if (form.invalid) {
      form.control.markAllAsTouched();
      return;
    }
    this.submitted.emit(this.reason);
  }
}
