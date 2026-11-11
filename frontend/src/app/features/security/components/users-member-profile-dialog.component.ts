import { RoleMembershipsComponent, type MembershipSnapshot } from './role-memberships.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, ViewChild } from '@angular/core';
import {
  LucideHistory as History,
  LucideUserRound as UserRound,
  LucideX as X
} from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { operationalTypeLabel } from '../domain/users-page.labels';
import type {
  TeamMember,
  TeamMemberCashierAssignment,
  TeamMemberCashierProfile,
  TeamMemberOfficerAssignment,
  TeamMemberOfficerProfile
} from '../models/security.models';
import { AuditPage } from '../pages/audit.page';

@Component({
  selector: 'app-users-member-profile-dialog',
  standalone: true,
  imports: [AppDatePipe, 
    CommonModule,
    IconComponent,
    AuditPage,
    AccessibleDialogDirective, RoleMembershipsComponent
  ],
  templateUrl: './users-member-profile-dialog.component.html',
  styleUrl: './users-member-profile-dialog.component.scss'
})
export class TeamMemberProfileDialogComponent {
  @Input({ required: true }) member!: TeamMember;
  @Input() canViewAudit = false;
  @Input() canResetMfa = false;
  @Input() cashModuleEnabled = true;
  @Input() operationalLoading = false;
  @Input() operationalError = '';
  @Input() cashierProfile: TeamMemberCashierProfile | null = null;
  @Input() officerProfile: TeamMemberOfficerProfile | null = null;
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly resetMfa = new EventEmitter<TeamMember>();

  @Output() readonly membershipsChanged = new EventEmitter<MembershipSnapshot>();
  membershipPending = false;
  @ViewChild(RoleMembershipsComponent) private memberships?: RoleMembershipsComponent;
  async close(): Promise<void> { if (!this.membershipPending && (!this.memberships || await this.memberships.confirmDiscardSelection())) this.closeDialog.emit(); }
  readonly icons = { History, UserRound, X };
  readonly operationalTypeLabel = operationalTypeLabel;
  tab: 'profile' | 'audit' = 'profile';

  get activeCashierAssignment(): TeamMemberCashierAssignment | null {
    return this.cashierProfile?.assignments.find((item) => item.status === 'ACTIVE') ?? null;
  }

  get activeOfficerAssignment(): TeamMemberOfficerAssignment | null {
    return this.officerProfile?.assignments.find((item) => item.status === 'ACTIVE') ?? null;
  }

  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.close();
    }
  }
}
