import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { CollectionGoal, CollectionGoalDetailsResponse, CollectionGoalOptions, CollectionGoalProgress, CollectionGoalsResponse } from '../models/collection-goals.models';

@Injectable({ providedIn: 'root' })
export class CollectionGoalsApiService extends ApiClient {
  collectionGoalOptions() {
      return this.http.get<CollectionGoalOptions>(
        `${this.base}/collection-goals/options`
      );
    }

  collectionGoals(month = '', status = '', page = 1, limit = 25) {
      return this.http.get<CollectionGoalsResponse>(
        `${this.base}/collection-goals`,
        {
          params: new HttpParams()
            .set('month', month)
            .set('status', status)
            .set('page', page)
            .set('limit', limit)
        }
      );
    }

  collectionGoalProgress(goalId: string) {
      return this.http.get<CollectionGoalProgress>(
        `${this.base}/collection-goals/${goalId}/progress`
      );
    }

  collectionGoalDetails(
      goalId: string,
      filters: {
        responsibleUserId?: string;
        from?: string;
        to?: string;
        search?: string;
        status?: string;
        channel?: string;
        paymentType?: string;
        unassignedOnly?: boolean;
        page?: number;
        limit?: number;
      } = {}
    ) {
      let params = new HttpParams();
      for (const [key, value] of Object.entries(filters)) {
        if (
          value !== undefined
          && value !== null
          && !(typeof value === 'string' && value.trim() === '')
        ) {
          params = params.set(key, String(value));
        }
      }
      return this.http.get<CollectionGoalDetailsResponse>(
        `${this.base}/collection-goals/${goalId}/details`,
        { params }
      );
    }

  refreshCollectionGoal(goalId: string) {
      return this.http.post<CollectionGoalProgress>(
        `${this.base}/collection-goals/${goalId}/refresh`,
        {}
      );
    }

  regularizeCollectionGoalPaymentAttribution(
      paymentId: string,
      body: {
        collectedByUserId: string | null;
        collectorIsRecorder: boolean;
        reason: string;
      }
    ) {
      return this.http.put(
        `${this.base}/collection-goals/payments/${paymentId}/attribution`,
        body
      );
    }

  paymentCollectors() {
      return this.http.get<Array<{
        id: string;
        name: string;
        roleName: string;
        roleCode: string;
        canCollect?: boolean;
      }>>(`${this.base}/payments/collectors`);
    }

  createCollectionGoal(body: Record<string, unknown>) {
      return this.http.post<CollectionGoal>(
        `${this.base}/collection-goals`,
        body
      );
    }

  updateCollectionGoal(goalId: string, body: Record<string, unknown>) {
      return this.http.put<CollectionGoal>(
        `${this.base}/collection-goals/${goalId}`,
        body
      );
    }

  activateCollectionGoal(goalId: string) {
      return this.http.post<CollectionGoal>(
        `${this.base}/collection-goals/${goalId}/activate`,
        {}
      );
    }

  closeCollectionGoal(goalId: string, reason: string) {
      return this.http.post<CollectionGoal>(
        `${this.base}/collection-goals/${goalId}/close`,
        { reason }
      );
    }

  cancelCollectionGoal(goalId: string, reason: string) {
      return this.http.post<CollectionGoal>(
        `${this.base}/collection-goals/${goalId}/cancel`,
        { reason }
      );
    }
}
