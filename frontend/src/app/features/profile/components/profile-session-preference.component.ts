import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideTimerReset as TimerReset } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  profileAccessDaysLabel,
  sessionDurationLabel,
  sessionDurationOptions
} from '../domain/profile-page.presenters';
import type { SessionPreferenceForm } from '../domain/profile-page.types';
import type { UserProfile } from '../models/profile.models';

@Component({
  selector: 'app-profile-session-preference',
  standalone: true,
  imports: [FormsModule, IconComponent],
  templateUrl: './profile-session-preference.component.html',
  styleUrl: './profile-session-preference.component.scss'
})
export class ProfileSessionPreferenceComponent {
  @Input({ required: true }) profile!: UserProfile;
  @Input({ required: true }) model!: SessionPreferenceForm;
  @Input() saving = false;
  @Input() error = '';

  @Output() readonly saveRequested = new EventEmitter<NgForm>();

  readonly timerReset = TimerReset;

  get availableDurations(): number[] {
    return sessionDurationOptions(this.profile.maxSessionDurationMinutes);
  }

  get accessDaysLabel(): string {
    return profileAccessDaysLabel(this.profile.accessDays);
  }

  durationLabel(minutes: number): string { return sessionDurationLabel(minutes); }
}
