import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { PortfolioAgingBucket, PortfolioAgingHistory, PortfolioAgingLoansResponse, PortfolioAgingSummary, PortfolioAssignmentHistory, PortfolioAssignmentJob, PortfolioCriteria, PortfolioOptions, PortfolioPreviewResponse, PortfolioRateFilters, PortfolioRateHistory, PortfolioRateOptions, PortfolioRateSummary, PortfolioSegment, PortfolioTarget } from '../models/portfolio.models';

@Injectable({ providedIn: 'root' })
export class PortfolioApiService extends ApiClient {
  portfolioAgingSummary() {
      return this.http.get<PortfolioAgingSummary>(
        `${this.base}/portfolio-aging/summary`
      );
    }

  portfolioAgingLoans(filters: {
      bucketCode?: string;
      search?: string;
      productId?: string;
      collectorId?: string;
      branchId?: string;
      geography?: string;
      guaranteeType?: string;
      currency?: string;
      minimumBalance?: number | null;
      maximumBalance?: number | null;
      collectionStatus?: string;
      dueFrom?: string;
      dueTo?: string;
      promiseStatus?: string;
      page: number;
      limit: number;
    }) {
      return this.http.get<PortfolioAgingLoansResponse>(
        `${this.base}/portfolio-aging/loans`,
        { params: this.optionalParams(filters) }
      );
    }

  portfolioAgingHistory(currency = '', months = 12) {
      return this.http.get<PortfolioAgingHistory>(
        `${this.base}/portfolio-aging/history`,
        {
          params: new HttpParams()
            .set('currency', currency)
            .set('months', months)
        }
      );
    }

  updatePortfolioAgingBuckets(
      buckets: PortfolioAgingBucket[],
      reason: string
    ) {
      return this.http.put<PortfolioAgingBucket[]>(
        `${this.base}/portfolio-aging/buckets`,
        {
          buckets: buckets.map(({ code, name, minDays, maxDays, sortOrder }) => ({
            code, name, minDays, maxDays, sortOrder
          })),
          reason
        }
      );
    }

  createPortfolioAgingSnapshot() {
      return this.http.post<{
        created: boolean;
        runId: string;
        loanCount: number | null;
        snapshotDate: string;
      }>(`${this.base}/portfolio-aging/snapshots`, {});
    }

  portfolioRateOptions() {
      return this.http.get<PortfolioRateOptions>(
        `${this.base}/portfolio-rates/options`
      );
    }

  portfolioRateSummary(filters: PortfolioRateFilters) {
      return this.http.get<PortfolioRateSummary>(
        `${this.base}/portfolio-rates/summary`,
        { params: this.optionalParams({ ...filters }) }
      );
    }

  portfolioRateHistory(filters: PortfolioRateFilters, months = 12) {
      return this.http.get<PortfolioRateHistory>(
        `${this.base}/portfolio-rates/history`,
        { params: this.optionalParams({ ...filters, months }) }
      );
    }

  createPortfolioRateSnapshot() {
      return this.http.post<{
        created: boolean;
        runId: string;
        loanCount: number;
        snapshotDate: string;
      }>(`${this.base}/portfolio-rates/snapshots`, {});
    }

  portfolioManagementOptions() {
      return this.http.get<PortfolioOptions>(
        `${this.base}/portfolio-management/options`
      );
    }

  previewPortfolio(criteria: PortfolioCriteria, page = 1, limit = 25) {
      return this.http.post<PortfolioPreviewResponse>(
        `${this.base}/portfolio-management/preview`,
        { criteria, page, limit }
      );
    }

  exportPortfolio(criteria: PortfolioCriteria) {
      return this.http.post(
        `${this.base}/portfolio-management/export.csv`,
        criteria,
        { responseType: 'blob' }
      );
    }

  portfolioSegments(includeInactive = false) {
      return this.http.get<PortfolioSegment[]>(
        `${this.base}/portfolio-management/segments`,
        { params: new HttpParams().set('includeInactive', includeInactive) }
      );
    }

  createPortfolioSegment(body: {
      name: string;
      description: string;
      criteria: PortfolioCriteria;
    }) {
      return this.http.post<PortfolioSegment>(
        `${this.base}/portfolio-management/segments`,
        body
      );
    }

  updatePortfolioSegment(
      segmentId: string,
      body: {
        name: string;
        description: string;
        criteria: PortfolioCriteria;
        isActive: boolean;
      }
    ) {
      return this.http.put<PortfolioSegment>(
        `${this.base}/portfolio-management/segments/${segmentId}`,
        body
      );
    }

  portfolioTargets(includeInactive = false) {
      return this.http.get<PortfolioTarget[]>(
        `${this.base}/portfolio-management/targets`,
        { params: new HttpParams().set('includeInactive', includeInactive) }
      );
    }

  createPortfolioTarget(body: Record<string, unknown>) {
      return this.http.post<PortfolioTarget>(
        `${this.base}/portfolio-management/targets`,
        body
      );
    }

  createPortfolioAssignmentJob(body: Record<string, unknown>) {
      return this.http.post<PortfolioAssignmentJob>(
        `${this.base}/portfolio-management/assignment-jobs`,
        body
      );
    }

  portfolioAssignmentJob(jobId: string) {
      return this.http.get<PortfolioAssignmentJob>(
        `${this.base}/portfolio-management/assignment-jobs/${jobId}`
      );
    }

  portfolioAssignmentHistory(page = 1, limit = 10, status = '') {
      return this.http.get<PortfolioAssignmentHistory>(
        `${this.base}/portfolio-management/assignment-history`,
        {
          params: new HttpParams()
            .set('page', page)
            .set('limit', limit)
            .set('status', status)
        }
      );
    }
}
