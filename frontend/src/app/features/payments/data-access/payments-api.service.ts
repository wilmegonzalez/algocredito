import type { ReceiptEmailStatus } from '../models/payments.models';
import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  Payment,
  PaymentDueContext,
  PaymentPreview,
  PaymentReceipt,
  PaymentsPage
} from '../models/payments.models';

@Injectable({ providedIn: 'root' })
export class PaymentsApiService extends ApiClient {
  /**
   * Exportación completa, resuelta en el servidor.
   *
   * La pantalla enseña una página de 25. Armar el CSV con lo que hay en
   * pantalla produciría una exportación de 25 filas con nombre de informe
   * completo: un archivo incompleto que nadie sabe que lo está. El servidor
   * aplica el mismo permiso `payments.view` y el mismo alcance de cartera.
   */
  exportPayments() {
      return this.http.get(`${this.base}/exports/PAYMENTS`, {
        params: new HttpParams().set('format', 'csv'),
        responseType: 'blob'
      });
    }

  payments(q = '', page = 1, limit = 25, status = '', filters: { date?: string; mine?: boolean } = {}) {
      let params = new HttpParams()
        .set('q', q)
        .set('page', page)
        .set('limit', limit)
        // El estado se filtra en PostgreSQL: el historial se pagina, y
        // hacerlo aquí solo acotaría la página descargada.
        .set('status', status);
      // «Mis recibos» y el día operativo también viajan al servidor.
      if (filters.date) params = params.set('date', filters.date);
      if (filters.mine) params = params.set('mine', 'true');
      return this.http.get<PaymentsPage>(`${this.base}/payments`, { params });
    }

  createPayment(body: Record<string, unknown>) {
      return this.http.post<Payment>(`${this.base}/payments`, body);
    }

  /**
   * Resumen del cobro antes de confirmarlo. No registra nada: se puede
   * pedir en cada cambio del monto.
   */
  previewPayment(body: {
      loanId: string;
      amount: number;
      paymentType: 'INSTALLMENT' | 'PRINCIPAL';
    }) {
      return this.http.post<PaymentPreview>(`${this.base}/payments/preview`, body);
    }

  dueContext(loanId: string) {
      return this.http.get<PaymentDueContext>(
        `${this.base}/payments/loans/${loanId}/due-context`
      );
    }

  voidPayment(paymentId: string, reason: string) {
      return this.http.post<{
        id: string;
        loanId: string;
        status: 'VOIDED';
        voidedAt: string;
        voidedBy: string;
        voidReason: string;
        balance: number;
      }>(`${this.base}/payments/${paymentId}/void`, { reason });
    }

  paymentReceipt(paymentId: string) {
      return this.http.get<PaymentReceipt>(`${this.base}/payments/${paymentId}/receipt`);
    }

  receiptEmailStatus(paymentId: string) {
      return this.http.get<ReceiptEmailStatus>(`${this.base}/payments/${paymentId}/receipt-email`);
    }

  sendReceiptEmail(paymentId: string) {
      return this.http.post<ReceiptEmailStatus>(`${this.base}/payments/${paymentId}/receipt-email`, {});
    }

  paymentReceiptPdf(paymentId: string) {
      return this.http.get(`${this.base}/payments/${paymentId}/receipt.pdf`, {
        responseType: 'blob'
      });
    }

  /**
   * Recibo ya compuesto, en HTML.
   *
   * Es el mismo documento que el PDF: lo arma el backend a partir del
   * comprobante inmutable. La vista previa y la impresión lo muestran tal
   * cual, sin volver a maquetarlo aquí.
   */
  paymentReceiptHtml(paymentId: string) {
      return this.http.get(`${this.base}/payments/${paymentId}/receipt.html`, {
        responseType: 'text'
      });
    }
}
