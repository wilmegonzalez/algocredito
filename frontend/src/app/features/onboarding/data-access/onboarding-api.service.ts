import { Injectable } from '@angular/core';
import { Subject, tap } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import type { OnboardingCommand, OnboardingStatus } from '../models/onboarding.models';
@Injectable({ providedIn: 'root' })
export class OnboardingApiService extends ApiClient {
  readonly changed = new Subject<void>();
  status() { return this.http.get<OnboardingStatus>(`${this.base}/onboarding`); }
  update(command: OnboardingCommand) { return this.http.post<OnboardingStatus>(`${this.base}/onboarding`, command).pipe(tap(() => this.changed.next())); }
}
