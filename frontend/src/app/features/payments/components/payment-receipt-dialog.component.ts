import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  inject
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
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
 * El documento va en el `srcdoc` del `iframe`, marcado como confiable para que
 * Angular no le quite los estilos: lo compone y escapa el backend a partir del
 * comprobante inmutable. Antes iba como `blob:`, y la CSP de producción
 * (`frame-src 'self'`, deployment/nginx/app.conf.j2) lo bloqueaba: el visor
 * mostraba «This content is blocked». Un `srcdoc` no se descarga, así que
 * `frame-src` no lo alcanza y la política no se relaja.
 *
 * El `iframe` va con `sandbox` vacío: origen opaco, sin scripts, formularios,
 * ventanas ni navegación. El `blob:` necesitaba `allow-same-origin` para que el
 * marco pudiera leerlo; el `srcdoc` ya trae el documento y no lo necesita.
 */
@Component({
  selector: 'app-payment-receipt-dialog',
  standalone: true,
  imports: [IconComponent, AccessibleDialogDirective, PaymentReceiptEmailComponent],
  templateUrl: './payment-receipt-dialog.component.html',
  styleUrl: './payment-receipt-dialog.component.scss'
})
export class PaymentReceiptDialogComponent implements OnChanges {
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

  documentHtml: SafeHtml | null = null;

  ngOnChanges(): void {
    this.documentHtml = this.receiptHtml
      ? this.sanitizer.bypassSecurityTrustHtml(this.receiptHtml)
      : null;
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
