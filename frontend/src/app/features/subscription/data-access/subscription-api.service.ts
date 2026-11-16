import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  AlgoBackPaymentHistory, AlgoBackPaymentSession, BillingOverview,
  PaymentSessionPurpose, DevSimulationInput,
  SubscriptionDetails, SubscriptionPlan, PlanSelectionExpectation
} from '../models/subscription.models';

@Injectable({ providedIn: 'root' })
export class SubscriptionApiService extends ApiClient {
  simulate(input: DevSimulationInput | { reset: true }) {
    return this.http.post(`${this.base}/subscription/dev-simulation`, input);
  }
  subscription() {
    return this.http.get<SubscriptionDetails>(`${this.base}/subscription`);
  }

  plans() {
    return this.http.get<SubscriptionPlan[]>(`${this.base}/plans`);
  }

  /** Vuelve a pedir el catálogo a AlgoBack (Reintentar), no el de la caché. */
  refreshPlans() {
    return this.http.post<SubscriptionPlan[]>(`${this.base}/subscription/plans/refresh`, {});
  }

  billing(checkPaymentMethod = false) {
    return this.http.get<BillingOverview>(`${this.base}/subscription/billing${checkPaymentMethod ? '?checkPaymentMethod=true' : ''}`);
  }

  previewPlan(planId:string,cycle:'MONTHLY'|'YEARLY',apply:'inmediato'|'proximo_ciclo'='inmediato') {
    return this.http.get<BillingOverview>(`${this.base}/subscription/billing`,{
      params:{previewPlanId:planId,previewCycle:cycle,previewApply:apply}
    });
  }

  paymentSession(purpose: PaymentSessionPurpose) {
    return this.http.post<AlgoBackPaymentSession>(
      `${this.base}/subscription/billing/payment-session`, { purpose }
    );
  }

  chargeFirstSubscription(operationId: string) {
    return this.http.post<{ paymentId?: number; outcome?: 'APPROVED' | 'DECLINED'; confirmationPending?: boolean }>(
      `${this.base}/subscription/billing/charge-first`, { operationId }
    );
  }

  algoBackPayments(input: {page?:number;q?:string;status?:string;method?:string;desde?:string;hasta?:string} = {}) {
    const params=new URLSearchParams({page:String(input.page??1)});
    for(const [key,value] of Object.entries(input))if(key!=='page'&&value)params.set(key,String(value));
    return this.http.get<AlgoBackPaymentHistory>(
      `${this.base}/subscription/billing/payments?${params}`
    );
  }

  reconcileAlgoBackBilling() {
    return this.http.post<BillingOverview>(
      `${this.base}/subscription/billing/reconcile`, {}
    );
  }

  changePlan(planId: string, billingCycle: 'MONTHLY' | 'YEARLY',expectedSelection:PlanSelectionExpectation,apply:'inmediato'|'proximo_ciclo'='inmediato') {
    return this.http.post<BillingOverview>(`${this.base}/subscription/billing/plan`, {
      planId, billingCycle, apply,expectedSelection
    });
  }

  cancelPlan(reason?: string) {
    return this.http.post<BillingOverview>(
      `${this.base}/subscription/billing/plan/cancel`, reason ? { reason } : {}
    );
  }

  resumePlan(reason?: string) {
    return this.http.post<BillingOverview>(
      `${this.base}/subscription/billing/plan/resume`, reason ? { reason } : {}
    );
  }

}
