import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  ProductionReadiness,
  SetupReadiness
} from '../models/readiness.models';

@Injectable({ providedIn: 'root' })
export class ReadinessApiService extends ApiClient {
  setupStatus() {
    return this.http.get<SetupReadiness>(`${this.base}/readiness/setup`);
  }

  productionStatus() {
    return this.http.get<ProductionReadiness>(`${this.base}/readiness/production`);
  }

  completeSetup() {
    return this.http.post<SetupReadiness>(
      `${this.base}/readiness/setup/complete`, {}
    );
  }
}
