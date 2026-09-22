import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { GlobalSearchResponse } from '../models/search.models';

@Injectable({ providedIn: 'root' })
export class SearchApiService extends ApiClient {
  globalSearch(query: string, page = 1, limit = 5) {
      return this.http.get<GlobalSearchResponse>(`${this.base}/search`, {
        params: new HttpParams()
          .set('q', query)
          .set('page', page)
          .set('limit', limit)
      });
    }
}
