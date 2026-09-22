import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { UserProfile } from '../models/profile.models';

@Injectable({ providedIn: 'root' })
export class ProfileApiService extends ApiClient {
  profile() {
      return this.http.get<UserProfile>(`${this.base}/auth/profile`);
    }

  updateSessionPreference(sessionDurationMinutes: number) {
      return this.http.patch<UserProfile>(
        `${this.base}/auth/profile/session-preference`,
        { sessionDurationMinutes }
      );
    }
}
