import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideFileText as FileText,
  LucideUpload as Upload
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { loanDocumentTypeLabel } from '../domain/loan-detail.presenter';
import type { LoanContract, LoanDocument } from '../models/loans.models';

export interface ContractFileRequest {
  contract: LoanContract;
  download: boolean;
}

export interface ContractUploadRequest {
  contract: LoanContract;
  event: Event;
}

export interface LoanDocumentRequest {
  document: LoanDocument;
  download: boolean;
}

export interface LoanArchiveRequest {
  kind: 'CONTRACT' | 'DOCUMENT';
  id: string;
  label: string;
}

@Component({
  selector: 'app-loan-documents',
  standalone: true,
  imports: [FormsModule, IconComponent, RouterLink],
  templateUrl: './loan-documents.component.html',
  styleUrl: './loan-documents.component.scss'
})
export class LoanDocumentsComponent {
  @Input({ required: true }) loanStatus = '';
  @Input() contracts: readonly LoanContract[] = [];
  @Input() documents: readonly LoanDocument[] = [];
  @Input() canManage = false;
  /**
   * Si la empresa tiene plantilla de contrato. `null` mientras se consulta.
   *
   * Sin plantilla el backend rechaza cualquier generación, así que la acción
   * se desactiva y el vacío explica dónde crearla en lugar de dejar que el
   * botón falle una y otra vez.
   */
  @Input() hasContractTemplate: boolean | null = null;
  @Input() canArchive = false;
  @Input() documentType: 'ADDENDUM' | 'ADDITIONAL' = 'ADDITIONAL';
  @Input() documentTitle = '';
  @Input() documentFile: File | null = null;
  @Input() uploadingDocument = false;

  @Output() readonly generateRequested = new EventEmitter<void>();
  @Output() readonly contractFileRequested = new EventEmitter<ContractFileRequest>();
  @Output() readonly contractPrintRequested = new EventEmitter<LoanContract>();
  @Output() readonly signedFileRequested = new EventEmitter<ContractFileRequest>();
  @Output() readonly signRequested = new EventEmitter<LoanContract>();
  @Output() readonly signedCopySelected = new EventEmitter<ContractUploadRequest>();
  @Output() readonly archiveRequested = new EventEmitter<LoanArchiveRequest>();
  @Output() readonly documentTypeChange = new EventEmitter<'ADDENDUM' | 'ADDITIONAL'>();
  @Output() readonly documentTitleChange = new EventEmitter<string>();
  @Output() readonly supportingFileSelected = new EventEmitter<Event>();
  /** Descarta el archivo elegido y no enviado. */
  @Output() readonly supportingFileCleared = new EventEmitter<void>();
  @Output() readonly supportingUploadRequested = new EventEmitter<void>();
  @Output() readonly documentFileRequested = new EventEmitter<LoanDocumentRequest>();
  @Output() readonly documentPrintRequested = new EventEmitter<LoanDocument>();

  readonly icons = { FileText, Upload };

  documentTypeLabel(value: LoanDocument['source']): string {
    return loanDocumentTypeLabel(value);
  }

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
}
