import { SessionService } from '../../../core/session.service';
import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import type { NgForm } from '@angular/forms';
import { of } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import type { AuthSession } from '../../auth/models/auth.models';
import { SecurityApiService } from '../data-access/security-api.service';
import type { TeamMember } from '../models/security.models';
import { TeamMemberProfileDialogComponent } from './users-member-profile-dialog.component';
import { TeamMemberSessionsDialogComponent } from './users-member-sessions-dialog.component';
import { TeamMfaResetDialogComponent } from './users-mfa-reset-dialog.component';
import { TeamPasswordResetDialogComponent } from './users-password-reset-dialog.component';

const member: TeamMember = {
  id: 'membership-1',
  userId: 'user-1',
  name: 'Ana Pérez',
  firstName: 'Ana',
  lastName: 'Pérez',
  username: 'ana.perez',
  email: 'ana@example.com',
  role: 'COLLECTOR',
  roleId: 'role-collector',
  roleCode: 'COLLECTOR',
  roleName: 'Cobrador',
  permissions: ['clients.view'],
  createdAt: '2026-07-01T12:00:00.000Z',
  isActive: true,
  mustChangePassword: false,
  mfaEnabled: true,
  bypassScheduleRestrictions: false,
  operationalType: 'GENERAL'
};

const activeSession: AuthSession = {
  id: 'session-1',
  issuedAt: '2026-08-01T12:00:00.000Z',
  expiresAt: '2026-08-01T16:00:00.000Z',
  lastSeenAt: '2026-08-01T13:00:00.000Z',
  deviceName: 'Safari en macOS',
  keyBound: true,
  status: 'ACTIVE',
  isCurrent: false
};

function validForm(): NgForm {
  return {
    invalid: false,
    control: { markAllAsTouched: jasmine.createSpy('markAllAsTouched') }
  } as unknown as NgForm;
}

describe('TeamMemberProfileDialogComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TeamMemberProfileDialogComponent],
      providers: [
        {provide: SecurityApiService, useValue: {memberById: () => of([member]), roles: () => of({roles: []})}},
        {provide: SessionService, useValue: {hasPermission: (p: string) => p === 'team.view', session: () => null}},
        {provide: ConfirmationService, useValue: {ask: async () => false}},
        {provide: ToastService, useValue: {success: () => undefined}}
      ]
    }).compileComponents();
  });

  it('el perfil conserva la función real sin Caja y no la confunde con una asignación', () => {
    const fixture=TestBed.createComponent(TeamMemberProfileDialogComponent);
    fixture.componentRef.setInput('member',{...member,operationalType:'BUSINESS_OFFICER'});
    fixture.componentRef.setInput('cashModuleEnabled',false);fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Oficial de negocios');
    expect(fixture.nativeElement.textContent).toContain('Función de cartera');
    expect(fixture.nativeElement.textContent).not.toContain('Sin asignación operativa activa en Caja');
  });

  it('presenta identidad y emite acciones sin decidir permisos', () => {
    const fixture = TestBed.createComponent(TeamMemberProfileDialogComponent);
    fixture.componentRef.setInput('member', member);
    fixture.componentRef.setInput('canViewAudit', false);
    fixture.componentRef.setInput('canResetMfa', true);
    const resetMfa = spyOn(fixture.componentInstance.resetMfa, 'emit');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Ana Pérez');
    expect(fixture.nativeElement.textContent).not.toContain('Auditoría');

    const resetButton = Array.from(
      fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>
    ).find((button) => button.textContent?.includes('Restablecer MFA'));
    resetButton?.click();
    expect(resetMfa).toHaveBeenCalledOnceWith(member);
  });
});

describe('TeamMemberSessionsDialogComponent', () => {
  let userSessions: jasmine.Spy;
  let revokeUserSession: jasmine.Spy;
  let confirmation: jasmine.Spy;

  beforeEach(async () => {
    userSessions = jasmine.createSpy('userSessions').and.returnValue(of([activeSession]));
    revokeUserSession = jasmine.createSpy('revokeUserSession').and.returnValue(of({ revoked: true }));
    confirmation = jasmine.createSpy('ask').and.resolveTo(true);
    await TestBed.configureTestingModule({
      imports: [TeamMemberSessionsDialogComponent],
      providers: [
        { provide: AuthApiService, useValue: { userSessions, revokeUserSession } },
        { provide: ConfirmationService, useValue: { ask: confirmation } },
        { provide: ToastService, useValue: { success: jasmine.createSpy('success') } }
      ]
    }).compileComponents();
  });

  it('carga sesiones y conserva revocación como operación propia', fakeAsync(() => {
    const fixture = TestBed.createComponent(TeamMemberSessionsDialogComponent);
    fixture.componentRef.setInput('member', member);
    fixture.detectChanges();

    expect(userSessions).toHaveBeenCalledOnceWith('user-1');
    expect(fixture.nativeElement.textContent).toContain('Safari en macOS');

    void fixture.componentInstance.revoke(activeSession);
    flushMicrotasks();

    expect(confirmation).toHaveBeenCalled();
    expect(revokeUserSession).toHaveBeenCalledOnceWith('user-1', 'session-1');
    expect(fixture.componentInstance.sessions[0].status).toBe('REVOKED');
  }));
});

describe('TeamPasswordResetDialogComponent', () => {
  let resetMemberPassword: jasmine.Spy;

  beforeEach(async () => {
    resetMemberPassword = jasmine.createSpy('resetMemberPassword').and.returnValue(of({
      membershipId: 'membership-1',
      mustChangePassword: true
    }));
    await TestBed.configureTestingModule({
      imports: [TeamPasswordResetDialogComponent],
      providers: [
        { provide: SecurityApiService, useValue: { resetMemberPassword } },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } },
        { provide: ToastService, useValue: { success: jasmine.createSpy('success') } }
      ]
    }).compileComponents();
  });

  it('emite resultado solo después del restablecimiento confirmado', fakeAsync(() => {
    const fixture = TestBed.createComponent(TeamPasswordResetDialogComponent);
    fixture.componentRef.setInput('member', member);
    fixture.detectChanges();
    fixture.componentInstance.model.temporaryPassword = 'Temporal-123!';
    const completed = spyOn(fixture.componentInstance.passwordReset, 'emit');

    void fixture.componentInstance.submit(validForm());
    flushMicrotasks();

    expect(resetMemberPassword).toHaveBeenCalledOnceWith('membership-1', {
      temporaryPassword: 'Temporal-123!',
      requirePasswordChange: true
    });
    expect(completed).toHaveBeenCalledOnceWith({
      membershipId: 'membership-1',
      mustChangePassword: true
    });
  }));
});

describe('TeamMfaResetDialogComponent', () => {
  let resetMemberMfa: jasmine.Spy;

  beforeEach(async () => {
    resetMemberMfa = jasmine.createSpy('resetMemberMfa').and.returnValue(of({
      membershipId: 'membership-1',
      mfaEnabled: false
    }));
    await TestBed.configureTestingModule({
      imports: [TeamMfaResetDialogComponent],
      providers: [
        { provide: AuthApiService, useValue: { resetMemberMfa } },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } },
        { provide: ToastService, useValue: { success: jasmine.createSpy('success') } }
      ]
    }).compileComponents();
  });

  it('normaliza payload sensible y notifica finalización', fakeAsync(() => {
    const fixture = TestBed.createComponent(TeamMfaResetDialogComponent);
    fixture.componentRef.setInput('member', member);
    fixture.detectChanges();
    fixture.componentInstance.model = {
      reason: 'Pérdida del dispositivo',
      currentPassword: 'Owner-password',
      code: ''
    };
    const completed = spyOn(fixture.componentInstance.mfaReset, 'emit');

    void fixture.componentInstance.submit(validForm());
    flushMicrotasks();

    expect(resetMemberMfa).toHaveBeenCalledOnceWith('membership-1', {
      reason: 'Pérdida del dispositivo',
      currentPassword: 'Owner-password'
    });
    expect(completed).toHaveBeenCalledOnceWith('membership-1');
  }));
});
