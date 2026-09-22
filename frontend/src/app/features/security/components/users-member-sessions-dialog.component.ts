import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { LucideMonitorSmartphone as MonitorSmartphone, LucideX as X } from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import type { AuthSession } from '../../auth/models/auth.models';
import { revokeTeamSession } from '../domain/users-page.mappers';
import { teamSessionStatusLabel } from '../domain/users-page.labels';
import type { TeamMember } from '../models/security.models';

@Component({
  selector: 'app-users-member-sessions-dialog',
  standalone: true,
  imports: [AppDatePipe, CommonModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './users-member-sessions-dialog.component.html',
  styleUrl: './users-member-sessions-dialog.component.scss'
})
export class TeamMemberSessionsDialogComponent implements OnInit {
  private readonly authApi = inject(AuthApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input({ required: true }) member!: TeamMember;
  @Output() readonly closeDialog = new EventEmitter<void>();

  readonly icons = { MonitorSmartphone, X };
  sessions: AuthSession[] = [];
  loading = true;
  error = '';
  revokingSessionId = '';

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.error = '';
    this.authApi.userSessions(this.member.userId).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (sessions) => { this.sessions = sessions; },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar las sesiones de este usuario.');
      }
    });
  }

  async revoke(activeSession: AuthSession): Promise<void> {
    if (activeSession.status !== 'ACTIVE' || this.revokingSessionId) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Revocar esta sesión?',
      message: `${this.member.name} perderá el acceso de ese navegador inmediatamente.`,
      detail: 'El owner no verá ni recibirá tokens o claves del usuario.',
      confirmLabel: 'Revocar sesión',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.revokingSessionId = activeSession.id;
    this.authApi.revokeUserSession(this.member.userId, activeSession.id).pipe(finalize(() => {
      this.revokingSessionId = '';
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.sessions = revokeTeamSession(this.sessions, activeSession.id);
        this.toast.success('La sesión fue revocada.');
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos revocar la sesión.');
      }
    });
  }

  statusLabel(value?: string): string { return teamSessionStatusLabel(value); }

  close(): void {
    if (!this.revokingSessionId) this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.close();
  }
}
