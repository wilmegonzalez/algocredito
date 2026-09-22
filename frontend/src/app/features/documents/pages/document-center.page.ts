import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { QuantityPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize, firstValueFrom } from 'rxjs';
import {
  LucideDownload as Download,
  LucideEye as Eye,
  LucideFileText as FileText,
  LucideRotateCcw as RotateCcw,
  LucideSearch as Search,
  LucideShare2 as Share2,
  LucideShieldCheck as ShieldCheck,
  LucideXCircle as XCircle
} from '@lucide/angular';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  documentKindLabel,
  documentSignatureLabel
} from '../../../shared/utils/ui-language';
import { DocumentsApiService } from '../data-access/documents-api.service';
import {
  canShareFile,
  documentFileName,
  documentOwnerLabel,
  documentSizeLabel,
  signatureTone
} from '../domain/document-center.logic';
import type {
  DocumentCenterFilters,
  DocumentCenterItem,
  DocumentCenterResponse,
  DocumentKind,
  DocumentSignatureStatus
} from '../models/document-center.models';
import { ConfirmationService } from '../../../core/confirmation.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/**
 * Longitud mínima del motivo de rechazo. Coincide con la que exige el backend
 * para los motivos de operaciones delicadas: pedir menos aquí solo serviría
 * para que el servidor lo rechazara después.
 */
const MINIMO_MOTIVO = 10;

/**
 * Centro de documentos.
 *
 * Junta en una sola lista todo lo que la empresa emitió o recibió y que una
 * persona puede necesitar: contratos, recibos, garantías, expedientes de
 * cliente, de préstamo y de empleado, y volantes de pago. Antes había que
 * saber en qué pantalla vivía cada uno —el recibo en el pago, el contrato en
 * el préstamo, la cédula en el cliente— y eso solo lo sabía quien llevaba
 * tiempo usando el sistema.
 *
 * La pantalla no genera ningún documento ni decide qué se ve: el backend
 * agrega los orígenes, aplica el permiso de cada uno, el aislamiento por
 * empresa y el alcance por sucursal y cartera, y devuelve una lista ya
 * filtrada. Aquí solo se muestra y se pide el archivo por la ruta que el
 * propio backend indicó.
 */
@Component({
  selector: 'app-document-center',
  standalone: true,
  imports: [RowActionsMenuComponent, PaginationBarComponent, AppDatePipe, StatusBadgeComponent,  QuantityPipe,
    CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent
  ],
  templateUrl: './document-center.page.html',
  styleUrl: './document-center.page.scss'
})
export class DocumentCenterPage implements OnInit {
  private readonly api = inject(DocumentsApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly files = inject(BrowserFileService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = {
    Download, Eye, FileText,
    RotateCcw, Search, Share2, ShieldCheck, XCircle
  };

  readonly kinds: { value: DocumentKind | ''; label: string }[] = [
    { value: '', label: 'Todos los tipos' },
    { value: 'LOAN_CONTRACT', label: documentKindLabel('LOAN_CONTRACT') },
    { value: 'PAYMENT_RECEIPT', label: documentKindLabel('PAYMENT_RECEIPT') },
    { value: 'CLIENT_DOCUMENT', label: documentKindLabel('CLIENT_DOCUMENT') },
    { value: 'LOAN_DOCUMENT', label: documentKindLabel('LOAN_DOCUMENT') },
    { value: 'GUARANTEE_DOCUMENT', label: documentKindLabel('GUARANTEE_DOCUMENT') },
    { value: 'EMPLOYEE_DOCUMENT', label: documentKindLabel('EMPLOYEE_DOCUMENT') },
    { value: 'PAYSLIP', label: documentKindLabel('PAYSLIP') }
  ];

  readonly signatureStates: { value: DocumentSignatureStatus | ''; label: string }[] = [
    { value: '', label: 'Cualquier estado' },
    { value: 'PENDING_SIGNATURE', label: documentSignatureLabel('PENDING_SIGNATURE') },
    { value: 'SIGNED', label: documentSignatureLabel('SIGNED') },
    { value: 'REJECTED', label: documentSignatureLabel('REJECTED') },
    { value: 'EXPIRED', label: documentSignatureLabel('EXPIRED') },
    { value: 'NOT_APPLICABLE', label: documentSignatureLabel('NOT_APPLICABLE') }
  ];

  filters: DocumentCenterFilters = { q: '', kind: '', status: '', page: 1, limit: 25 };
  response: DocumentCenterResponse | null = null;
  loading = true;
  loadError = '';
  /** Identificador del documento cuyo archivo se está pidiendo ahora mismo. */
  busyId = '';
  /** Documento cuyo rechazo se está redactando, si hay alguno. */
  rejecting: DocumentCenterItem | null = null;
  rejectReason = '';
  readonly minimumReasonLength = MINIMO_MOTIVO;

  readonly kindLabel = documentKindLabel;
  readonly signatureLabel = documentSignatureLabel;
  readonly ownerLabel = documentOwnerLabel;
  readonly sizeLabel = documentSizeLabel;
  readonly tone = signatureTone;

  ngOnInit(): void { this.load(); }

  get items(): DocumentCenterItem[] { return this.response?.items ?? []; }
  get pagination() {
    return this.response?.pagination ?? { page: 1, limit: 25, total: 0, totalPages: 1 };
  }
  get pendingSignatureCount(): number {
    return this.items.filter((item) => item.status === 'PENDING_SIGNATURE').length;
  }
  get signedDocumentCount(): number {
    return this.items.filter((item) => item.status === 'SIGNED').length;
  }
  get attentionDocumentCount(): number {
    return this.items.filter(
      (item) => item.status === 'REJECTED' || item.status === 'EXPIRED'
    ).length;
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.api.list(this.filters)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (response) => { this.response = response; },
        error: (error) => {
          this.loadError = apiErrorMessage(error, 'No se pudieron cargar los documentos.');
        }
      });
  }

  applyFilters(): void {
    this.filters.page = 1;
    this.load();
  }

  resetFilters(): void {
    this.filters = { q: '', kind: '', status: '', page: 1, limit: 25 };
    this.load();
  }

  applySignatureFilter(status: DocumentSignatureStatus | ''): void {
    if (this.filters.status === status && this.filters.page === 1) return;
    this.filters.status = status;
    this.applyFilters();
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.pagination.totalPages) return;
    this.filters.page = page;
    this.load();
  }

  /** Abre el documento en otra pestaña, sin descargarlo a disco. */
  async view(item: DocumentCenterItem): Promise<void> {
    const blob = await this.fetch(item);
    if (blob) this.files.open(blob);
  }

  async download(item: DocumentCenterItem): Promise<void> {
    const blob = await this.fetch(item);
    if (blob) this.files.download(blob, documentFileName(item));
  }

  /**
   * Entrega el archivo al menú de compartir del sistema.
   *
   * Se comparte el archivo y nunca un enlace: las rutas exigen sesión, así que
   * un enlace no le abriría a nadie más y quien lo envió creería que sí. Si el
   * navegador no admite compartir archivos, se descarga y se dice por qué, en
   * vez de fallar en silencio.
   */
  async share(item: DocumentCenterItem): Promise<void> {
    const blob = await this.fetch(item);
    if (!blob) return;
    const nombre = documentFileName(item);
    const archivo = new File([blob], nombre, { type: item.mimeType });
    if (!canShareFile(navigator, archivo)) {
      this.files.download(blob, nombre);
      this.toast.info('Este navegador no comparte archivos; se descargó.');
      return;
    }
    try {
      await navigator.share({ files: [archivo], title: item.title });
    } catch (error) {
      // Cancelar el menú de compartir no es un fallo y no se avisa de ello.
      if ((error as DOMException)?.name !== 'AbortError') {
        this.toast.error('No se pudo compartir el documento.');
      }
    }
  }

  /**
   * Abre el formulario de rechazo.
   *
   * El motivo se pide en un formulario y no en un aviso del navegador porque
   * queda guardado, sale en la auditoría y puede acabar explicándole a un
   * cliente por qué su contrato no siguió adelante.
   */
  startRejection(item: DocumentCenterItem): void {
    this.rejecting = item;
    this.rejectReason = '';
  }

  cancelRejection(): void {
    this.rejecting = null;
    this.rejectReason = '';
  }

  get rejectReasonTooShort(): boolean {
    return this.rejectReason.trim().length < MINIMO_MOTIVO;
  }

  /**
   * Registra que el contrato no se firmó.
   *
   * No borra ni oculta nada: el contrato sigue con su PDF y su hash, y a
   * partir de aquí además dice por qué, quién lo registró y cuándo.
   */
  async confirmRejection(): Promise<void> {
    // Se valida ANTES de preguntar. Confirmar algo que el formulario va a
    // rechazar de todos modos hace pulsar dos veces para llegar al mismo
    // error, y enseña que el diálogo no significa nada.
    const item = this.rejecting;
    if (!item || this.rejectReasonTooShort) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar rechazo del contrato',
      message: 'El contrato quedará rechazado.',
      detail: 'Queda registrado con autor, fecha y motivo, y bloquea el '
        + 'desembolso hasta que se sustituya.',
      confirmLabel: 'Rechazar contrato',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.busyId = item.id;
    this.api.rejectContract(item.id, this.rejectReason.trim())
      .pipe(finalize(() => { this.busyId = ''; this.cdr.markForCheck(); }))
      .subscribe({
        next: () => {
          this.cancelRejection();
          this.toast.success('Rechazo registrado.');
          this.load();
        },
        error: (error) => {
          this.toast.error(apiErrorMessage(error, 'No se pudo registrar el rechazo.'));
        }
      });
  }

  /** Pide el archivo y deja el error a la vista si no se pudo. */
  private async fetch(item: DocumentCenterItem): Promise<Blob | null> {
    this.busyId = item.id;
    try {
      return await firstValueFrom(this.api.content(item));
    } catch (error) {
      if (this.isMissingSignedCopy(item, error)) {
        try {
          const original = await firstValueFrom(
            this.api.originalContractContent(item)
          );
          this.toast.info(
            'No se encontró la copia firmada. Se abrió el contrato original; revisa el historial documental.'
          );
          return original;
        } catch (originalError) {
          this.toast.error(
            apiErrorMessage(originalError, 'No se pudo obtener el contrato original.')
          );
          return null;
        }
      }
      this.toast.error(apiErrorMessage(error, 'No se pudo obtener el documento.'));
      return null;
    } finally {
      this.busyId = '';
      this.cdr.markForCheck();
    }
  }

  private isMissingSignedCopy(item: DocumentCenterItem, error: unknown): boolean {
    return item.kind === 'LOAN_CONTRACT'
      && item.contentUrl.endsWith('/signed-copy')
      && (error as { status?: unknown }).status === 404;
  }

  /** Ver queda a la vista; el resto va en el menú para no llenar la fila de iconos. */
  rowActions(item: DocumentCenterItem): RowAction[] {
    const busy = this.busyId === item.id;
    const actions: RowAction[] = [
      { id: 'DOWNLOAD', label: 'Descargar', icon: this.icons.Download, disabled: busy },
      { id: 'SHARE', label: 'Compartir', icon: this.icons.Share2, disabled: busy }
    ];
    if (item.canSign) {
      actions.push({ id: 'REJECT', label: 'Rechazar la firma', icon: this.icons.XCircle, danger: true, disabled: busy });
    }
    return actions;
  }

  onRowAction(item: DocumentCenterItem, id: string): void {
    if (id === 'DOWNLOAD') this.download(item);
    else if (id === 'SHARE') this.share(item);
    else if (id === 'REJECT') this.startRejection(item);
  }
}
