import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  DailyCollectionSummary, CollectionHistory, DelinquencyItem, LateFeeWaiver, LateFeeWorkbench
} from '../models/collections.models';

@Injectable({ providedIn: 'root' })
export class CollectionsApiService extends ApiClient {
  delinquencyPortfolio(status = '', page = 1, limit = 25, search = '') {
      return this.http.get<{
        items: DelinquencyItem[];
        pagination: { page: number; limit: number; total: number; totalPages: number };
      }>(`${this.base}/collections/delinquency`, {
        params: new HttpParams()
          .set('status', status)
          .set('page', page)
          .set('limit', limit)
          // La búsqueda se resuelve en PostgreSQL, sobre la cartera entera:
          // filtrar aquí lo ya descargado escondería a quien esté en otra
          // página, que es justo a quien se busca.
          .set('search', search)
      });
    }

  dailySummary() { return this.http.get<DailyCollectionSummary>(`${this.base}/collections/daily`); }

  loanCollectionHistory(loanId: string) {
      return this.http.get<CollectionHistory>(
        `${this.base}/loans/${loanId}/collections`
      );
    }

  createCollectionAction(loanId: string, body: Record<string, unknown>) {
      return this.http.post(
        `${this.base}/loans/${loanId}/collections/actions`,
        body
      );
    }

  createPaymentPromise(loanId: string, body: Record<string, unknown>) {
      return this.http.post(
        `${this.base}/loans/${loanId}/collections/promises`,
        body
      );
    }

  createPaymentAgreement(loanId: string, body: Record<string, unknown>) {
      return this.http.post(
        `${this.base}/loans/${loanId}/collections/agreements`,
        body
      );
    }

  /** Mora pendiente por cuota, lista para condonar. */
  lateFeeWorkbench(loanId?: string) {
    let params = new HttpParams();
    if (loanId) params = params.set('loanId', loanId);
    return this.http.get<LateFeeWorkbench>(
      `${this.base}/collections/late-fees`, { params }
    );
  }

  lateFeeWaivers(page = 1, limit = 20) {
    return this.http.get<{
      items: LateFeeWaiver[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`${this.base}/collections/late-fee-waivers`, {
      params: new HttpParams().set('page', page).set('limit', limit)
    });
  }

  waiveLateFee(loanId: string, body: {
    installmentId: string; amount: number; reason: string; idempotencyKey: string;
  }) {
    return this.http.post<{ id: string }>(
      `${this.base}/loans/${loanId}/collections/late-fee-waivers`, body
    );
  }
}
