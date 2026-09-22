import { Injectable } from '@angular/core';

/**
 * Envía a la impresora el recibo ya compuesto por el backend.
 *
 * Angular no maqueta el recibo: recibe el HTML del endpoint
 * `/payments/:id/receipt.html`, que sale de la misma definición que el PDF
 * descargable. Antes había aquí una segunda plantilla, y esa era la causa
 * de que lo impreso y lo descargado no se parecieran.
 *
 * La ventana de impresión no lleva ningún control de la aplicación: es el
 * documento y nada más.
 */
@Injectable({ providedIn: 'root' })
export class PaymentReceiptPrinterService {
  /**
   * @returns `false` si el navegador bloqueó la ventana emergente, para que
   * la pantalla pueda explicarlo en vez de fallar en silencio.
   */
  print(receiptHtml: string): boolean {
    const popup = window.open('', '_blank', 'width=860,height=1000');
    if (!popup) return false;

    popup.document.open();
    popup.document.write(receiptHtml);
    popup.document.close();
    popup.focus();
    // La impresión espera a que el documento termine de cargar: sin esto,
    // un logotipo lento saldría en blanco en el papel.
    const start = () => {
      popup.focus();
      popup.print();
    };
    if (popup.document.readyState === 'complete') {
      start();
    } else {
      popup.addEventListener('load', start, { once: true });
    }
    return true;
  }
}
