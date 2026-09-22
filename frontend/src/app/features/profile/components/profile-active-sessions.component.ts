import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
  LucideMonitorSmartphone as MonitorSmartphone,
  LucideShieldAlert as ShieldAlert
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { AuthSession } from '../../auth/models/auth.models';
import {
  otherSessionCount,
  sessionBrowserLabel,
  sessionDeviceLabel
} from '../domain/profile-page.presenters';

@Component({
  selector: 'app-profile-active-sessions',
  standalone: true,
  imports: [AppDatePipe, CommonModule, IconComponent],
  templateUrl: './profile-active-sessions.component.html',
  styleUrl: './profile-active-sessions.component.scss'
})
export class ProfileActiveSessionsComponent {
  @Input() sessions: readonly AuthSession[] = [];
  @Input() loading = false;
  @Input() error = '';
  @Input() closingOthers = false;
  @Input() closingAll = false;
  @Input() revokingSessionId = '';

  @Output() readonly retryRequested = new EventEmitter<void>();
  @Output() readonly closeSessionRequested = new EventEmitter<AuthSession>();
  @Output() readonly closeOthersRequested = new EventEmitter<void>();
  @Output() readonly closeAllRequested = new EventEmitter<void>();

  readonly icons = { MonitorSmartphone, ShieldAlert };

  get otherCount(): number { return otherSessionCount(this.sessions); }
  browserLabel(userAgent?: string): string { return sessionBrowserLabel(userAgent); }
  deviceLabel(userAgent?: string): string { return sessionDeviceLabel(userAgent); }
}
