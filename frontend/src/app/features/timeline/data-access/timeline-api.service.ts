import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { EntityTimeline } from '../models/timeline.models';

@Injectable({ providedIn: 'root' })
export class TimelineApiService extends ApiClient {
  entityTimeline(entityKind: 'CLIENT' | 'LOAN', entityId: string) {
    return this.http.get<EntityTimeline>(
      `${this.base}/timeline/${entityKind.toLowerCase()}/${entityId}`
    );
  }
}
