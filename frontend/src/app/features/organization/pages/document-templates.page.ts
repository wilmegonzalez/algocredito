import { AppDatePipe } from '../../../shared/format/format.pipes';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { FormsModule } from '@angular/forms';
import { finalize, forkJoin, of } from 'rxjs';
import {
  LucideFileCheck2 as FileCheck2,
  LucideHistory as History,
  LucideReceipt as Receipt
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { DocumentTemplatesApiService } from '../data-access/document-templates-api.service';
import type {
  LoanContractTemplate,
  LoanContractTemplateVersion
} from '../../../shared/models/loan-contract-template.models';
import { OrganizationApiService } from '../data-access/organization-api.service';
import type { CompanySettings } from '../models/organization.models';
import {
  CONTRACT_PLACEHOLDERS,
  STARTER_TEMPLATE,
  TEMPLATE_MINIMUM_LENGTH,
  renderTemplatePreview,
  unknownPlaceholders,
  usedPlaceholders
} from '../domain/contract-template';

/** Documento que la empresa puede ajustar desde esta pantalla. */
type DocumentKind = 'CONTRACT' | 'RECEIPT';

/**
 * Plantillas y documentos.
 *
 * Todo lo que la empresa imprime o entrega —el contrato y el recibo— se
 * ajusta desde aquí. Antes el texto del contrato vivía perdido entre las
 * políticas de crédito y el papel del recibo entre las de correo: dos cosas
 * de la misma naturaleza en dos sitios que nada tienen que ver.
 *
 * La vista previa usa la misma sustitución de marcadores que el servidor, de
 * modo que lo que se ve aquí es lo que se firma.
 */
@Component({
  standalone: true,
  imports: [AppDatePipe, 
    FormsModule,
    IconComponent,
    PageHeaderComponent,
    EmptyStateComponent
  ],
  templateUrl: './document-templates.page.html',
  styleUrl: './document-templates.page.scss'
})
export class DocumentTemplatesPage implements OnInit {
  private readonly templatesApi = inject(DocumentTemplatesApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = { FileCheck2, History, Receipt };
  readonly placeholders = CONTRACT_PLACEHOLDERS;

  selected: DocumentKind = 'CONTRACT';
  loading = true;
  error = '';

  activeTemplate: LoanContractTemplate | null = null;
  history: LoanContractTemplateVersion[] = [];
  savingTemplate = false;
  showPreview = false;
  templateForm = { name: '', templateBody: '', reason: '' };

  settings: CompanySettings | null = null;
  savingSettings = false;
  settingsForm = {
    receiptPaperSize: 'A4' as 'A4' | 'LETTER',
    receiptFooter: '',
    contractFooter: ''
  };

  get canManageTemplate(): boolean {
    return this.session.hasPermission('loans.contracts.manage');
  }

  get canManageSettings(): boolean {
    return this.session.hasPermission('organization.manage');
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      template: this.session.hasPermission('loans.contracts.view')
        ? this.templatesApi.contractTemplate()
        : of(null),
      history: this.session.hasPermission('loans.contracts.view')
        ? this.templatesApi.contractTemplateHistory()
        : of<LoanContractTemplateVersion[]>([]),
      settings: this.organizationApi.organizationSettings()
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (response) => {
        this.activeTemplate = response.template;
        this.history = response.history;
        if (response.template) {
          this.templateForm.name = response.template.name;
          this.templateForm.templateBody = response.template.templateBody;
        }
        this.settings = response.settings;
        this.settingsForm = {
          receiptPaperSize: response.settings.receiptPaperSize ?? 'A4',
          receiptFooter: response.settings.receiptFooter ?? '',
          contractFooter: response.settings.contractFooter ?? ''
        };
      },
      error: (error: unknown) => {
        this.error = apiErrorMessage(
          error, 'No pudimos cargar las plantillas de la empresa.'
        );
      }
    });
  }

  // -----------------------------------------------------------------------
  // Contrato
  // -----------------------------------------------------------------------

  get unknownTemplateFields(): string[] {
    return unknownPlaceholders(this.templateForm.templateBody);
  }

  isPlaceholderUsed(key: string): boolean {
    return usedPlaceholders(this.templateForm.templateBody).includes(key);
  }

  /** Lo que saldrá impreso, con datos de ejemplo. */
  get preview(): string {
    return renderTemplatePreview(this.templateForm.templateBody);
  }

  /** Mismas exigencias que el backend, para no publicar y recibir un 400. */
  get templateReady(): boolean {
    return this.templateForm.name.trim().length >= 3
      && this.templateForm.templateBody.trim().length >= TEMPLATE_MINIMUM_LENGTH
      && this.templateForm.reason.trim().length >= REASON_MIN_LENGTH;
  }

  loadStarterTemplate(): void {
    this.templateForm.templateBody = STARTER_TEMPLATE;
    if (!this.templateForm.name.trim()) {
      this.templateForm.name = 'Contrato de préstamo';
    }
  }

  insertPlaceholder(key: string): void {
    this.templateForm.templateBody =
      `${this.templateForm.templateBody}{{${key}}}`;
  }

  /** Recupera el texto de una versión anterior para partir de él. */
  restoreVersion(version: LoanContractTemplateVersion): void {
    this.templateForm.templateBody = version.templateBody;
    this.templateForm.name = version.name;
    this.toast.info(
      `Cargaste el texto de la versión ${version.version}. `
      + 'Publícalo para que vuelva a estar vigente.'
    );
  }

  async publishTemplate(): Promise<void> {
    if (!this.templateReady || this.savingTemplate) return;
    const confirmed = await this.confirmation.ask({
      title: this.activeTemplate
        ? 'Publicar una versión nueva'
        : 'Publicar la plantilla',
      message: this.activeTemplate
        ? 'La versión vigente deja de usarse. Los contratos ya generados no cambian.'
        : 'A partir de ahora podrás generar contratos con este texto.',
      detail: this.templateForm.reason,
      confirmLabel: 'Publicar'
    });
    if (!confirmed) return;
    this.savingTemplate = true;
    this.templatesApi.saveContractTemplate({
      name: this.templateForm.name.trim(),
      templateBody: this.templateForm.templateBody.trim(),
      reason: this.templateForm.reason.trim()
    }).pipe(finalize(() => {
      this.savingTemplate = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (template) => {
        this.templateForm.reason = '';
        this.toast.success(`Plantilla publicada en su versión ${template.version}.`);
        this.load();
      },
      error: (error: unknown) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos publicar la plantilla.')
        );
      }
    });
  }

  // -----------------------------------------------------------------------
  // Recibo y pies de página
  // -----------------------------------------------------------------------

  /**
   * Guarda solo los tres campos de documentos.
   *
   * El endpoint valida el objeto completo —nombre, contacto y dirección son
   * obligatorios—, así que se reenvía lo que ya estaba con los tres campos
   * cambiados encima. Mandar únicamente estos borraría el resto de la ficha
   * de la empresa.
   */
  saveSettings(): void {
    if (this.savingSettings || !this.canManageSettings || !this.settings) return;
    this.savingSettings = true;
    const { id, updatedAt, ...current } = this.settings;
    void id;
    void updatedAt;
    this.organizationApi.updateOrganizationSettings({
      ...current,
      receiptPaperSize: this.settingsForm.receiptPaperSize,
      receiptFooter: this.settingsForm.receiptFooter.trim(),
      contractFooter: this.settingsForm.contractFooter.trim()
    }).pipe(finalize(() => {
      this.savingSettings = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (settings) => {
        this.settings = settings;
        this.toast.success('Documentos actualizados.');
      },
      error: (error: unknown) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos guardar los cambios.')
        );
      }
    });
  }
}
