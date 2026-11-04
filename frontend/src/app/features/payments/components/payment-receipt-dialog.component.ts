import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  inject
} from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import {
  LucideCircleCheck as CircleCheck,
  LucideFileDown as FileDown,
  LucideHouse as House,
  LucidePlus as Plus,
  LucidePrinter as Printer,
  LucideX as X
} from '@lucide/angular';
import { formatMoney } from '../../../shared/utils/currency';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PaymentReceiptEmailComponent } from './payment-receipt-email.component';
import type { Payment, PaymentReceipt } from '../models/payments.models';

/**
 * Vista previa del recibo.
 *
 * Muestra el documento tal y como saldrá impreso y descargado, porque es
 * literalmente el mismo: el HTML lo compone el backend a partir del
 * comprobante inmutable. Antes esta pantalla tenía su propia maqueta, la
 * impresión otra y el PDF una tercera; las tres podían decir cosas
 * distintas.
 *
 * El documento se carga en un `iframe` mediante un blob propio en vez de
 * `srcdoc`, porque Angular sanea `srcdoc` como fragmento HTML y se llevaría
 * por delante los estilos del recibo.
 *
 * El `iframe` va con `sandbox="allow-same-origin"`. Ese permiso no es un
 * descuido: un `blob:` pertenece al origen que lo creó, y un `sandbox` vacío
 * asigna al marco un origen opaco que no puede leerlo, así que el recibo
 * salía en blanco. Lo que sí queda fuera es `allow-scripts`, que es lo que
 * importa: dentro del marco no se ejecuta nada.
 */
@Component({
  selector: 'app-payment-receipt-dialog',
  standalone: true,
  imports: [IconComponent, AccessibleDialogDirective, PaymentReceiptEmailComponent],
  templateUrl: './payment-receipt-dialog.component.html',
  styleUrl: './payment-receipt-dialog.component.scss'
})
export class PaymentReceiptDialogComponent implements OnChanges, OnDestroy {
  private readonly sanitizer = inject(DomSanitizer);

  @Input({ required: true }) receipt: PaymentReceipt | null = null;
  /** Documento ya compuesto. Es la única representación que se muestra. */
  @Input({ required: true }) receiptHtml = '';
  @Input({ required: true }) loading = false;
  @Input({ required: true }) downloading = false;
  @Input({ required: true }) error = '';
  /**
   * Pago recién registrado: el diálogo es el resultado del cobro y lleva
   * su siguiente paso (imprimir, otro pago, volver). Para un recibo
   * histórico se queda en la vista previa de siempre.
   */
  @Input() justRegistered: Payment | null = null;
  @Input() canCreate = false;
  /** Pago del recibo abierto: permite consultar y pedir su envío por correo. */
  @Input() paymentId: string | null = null;

  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly downloadRequested = new EventEmitter<void>();
  @Output() readonly printRequested = new EventEmitter<void>();
  @Output() readonly anotherRequested = new EventEmitter<void>();
  @Output() readonly homeRequested = new EventEmitter<void>();

  readonly icons = { CircleCheck, FileDown, House, Plus, Printer, X };

  get registeredAmount(): string {
    const payment = this.justRegistered;
    return payment ? formatMoney(payment.amount, payment.currency) : '';
  }

  /** «Ver recibo»: baja al documento, que ya está en pantalla. */
  showDocument(): void {
    document.querySelector('.receipt-frame')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  documentUrl: SafeResourceUrl | null = null;
  private objectUrl = '';

  ngOnChanges(): void {
    this.releaseDocument();
    if (!this.receiptHtml) return;
    const blob = new Blob([this.receiptHtml], { type: 'text/html' });
    this.objectUrl = URL.createObjectURL(blob);
    this.documentUrl = this.sanitizer.bypassSecurityTrustResourceUrl(
      this.objectUrl
    );
  }

  ngOnDestroy(): void {
    this.releaseDocument();
  }

  /** Un blob vive hasta que se revoca: sin esto, se acumulan en memoria. */
  private releaseDocument(): void {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = '';
    this.documentUrl = null;
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
