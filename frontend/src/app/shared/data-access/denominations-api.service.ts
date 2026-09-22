import { Injectable } from '@angular/core';
import { ApiClient } from '../../core/http/api-client';

/**
 * El catálogo de billetes y monedas de una moneda.
 *
 * Vive en compartido y no dentro de Caja porque no es un concepto de caja: es
 * el dinero del país. Lo necesitan el arqueo de bóveda, la entrega de fondo al
 * cajero, el cuadre y también el desembolso de un préstamo en efectivo, que
 * pertenece a otro módulo. Tenerlo aquí evita que Préstamos tenga que depender
 * de Caja para preguntar cuánto vale un billete de dos mil.
 */
export interface Denomination {
  id: string;
  currency: string;
  faceValue: number;
  kind: 'BILL' | 'COIN';
}

@Injectable({ providedIn: 'root' })
export class DenominationsApiService extends ApiClient {
  forCurrency(currency: string) {
    return this.http.get<Denomination[]>(`${this.base}/cash/denominations`, {
      params: { currency }
    });
  }
}
