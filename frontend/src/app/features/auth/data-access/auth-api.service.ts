import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { PasswordPolicy } from '../../../shared/security/password-policy';
import type { AuthResponse, AuthSession, DeploymentCapabilities, MfaChallenge, MfaEnrollmentView, MfaStatus, OrganizationOption, Session } from '../models/auth.models';

@Injectable({ providedIn: 'root' })
export class AuthApiService extends ApiClient {
  login(body: { identifier: string; password: string }) {
      return this.http.post<AuthResponse>(`${this.base}/auth/login`, body);
    }

  /** 178: solicita el enlace de recuperación; la respuesta no revela si el correo existe. */
  requestPasswordRecovery(email: string) {
      return this.http.post<{ message: string }>(`${this.base}/auth/password-recovery`, { email });
    }

  /** Comprueba el enlace sin consumirlo; devuelve su vencimiento y la política aplicable. */
  verifyPasswordRecovery(token: string) {
      return this.http.post<{ expiresAt: string; passwordPolicy: PasswordPolicy }>(
        `${this.base}/auth/password-recovery/verify`, { token });
    }

  /** 178: el titular fija su contraseña con el token de un solo uso recibido por correo. */
  completePasswordRecovery(token: string, password: string) {
      return this.http.post<void>(`${this.base}/auth/password-recovery/complete`, { token, password });
    }

  register(body: {
      organizationName?: string;
      name: string;
      username: string;
      email: string;
      password: string;
      /** Identidad del titular: tipo de cliente, tipo de documento y número normalizado. */
      customerType: string;
      documentType: string;
      documentNumber: string;
      firstName?: string;
      lastName?: string;
      legalName?: string;
      tradeName?: string;
      phone?: string;
    }) {
      // Solo lo que la API acepta: el modelo del formulario trae campos del login y del bootstrap.
      const picked: Record<string, string> = {};
      for (const key of ['organizationName', 'name', 'username', 'email', 'password', 'customerType', 'documentType',
        'documentNumber', 'firstName', 'lastName', 'legalName', 'tradeName', 'phone'] as const) {
        const value = body[key];
        if (value !== undefined && value !== '') picked[key] = value;
      }
      return this.http.post<Session>(`${this.base}/auth/register`, picked);
    }

  bootstrap(body: {
      name: string;
      username: string;
      email: string;
      password: string;
      setupToken: string;
    }) {
      const { name, username, email, password, setupToken } = body;
      return this.http.post<Session>(`${this.base}/auth/bootstrap`, {
        name,
        username,
        email,
        password,
        setupToken
      });
    }

  deploymentConfig() {
      return this.http.get<DeploymentCapabilities>(`${this.base}/platform/config`);
    }

  selectOrganization(body: { selectionToken: string; tenantId: string }) {
      return this.http.post<Session | MfaChallenge>(`${this.base}/auth/select-organization`, body);
    }

  organizations() {
      return this.http.get<OrganizationOption[]>(`${this.base}/auth/organizations`);
    }

  switchOrganization(tenantId: string) {
      return this.http.post<Session | MfaChallenge>(`${this.base}/auth/switch-organization`, { tenantId });
    }

  mfaPreauthSetup(preAuthToken: string) {
      return this.http.post<MfaEnrollmentView>(
        `${this.base}/auth/mfa/preauth/setup`,
        { preAuthToken }
      );
    }

  mfaPreauthVerify(
      preAuthToken: string,
      code: string,
      recoveryCode = false
    ) {
      return this.http.post<Session & { recoveryCodes?: string[] }>(
        `${this.base}/auth/mfa/preauth/verify`,
        { preAuthToken, code, recoveryCode }
      );
    }

  mfaStatus() {
      return this.http.get<MfaStatus>(`${this.base}/auth/mfa/status`);
    }

  startMfaEnrollment(currentPassword: string) {
      return this.http.post<MfaEnrollmentView>(
        `${this.base}/auth/mfa/enrollment/start`,
        { currentPassword }
      );
    }

  confirmMfaEnrollment(code: string) {
      return this.http.post<{ recoveryCodes: string[] }>(
        `${this.base}/auth/mfa/enrollment/confirm`,
        { code }
      );
    }

  disableMfa(currentPassword: string, code: string) {
      return this.http.post<{ enabled: false }>(
        `${this.base}/auth/mfa/disable`,
        { currentPassword, code }
      );
    }

  regenerateMfaRecoveryCodes(currentPassword: string, code: string) {
      return this.http.post<{ recoveryCodes: string[] }>(
        `${this.base}/auth/mfa/recovery/regenerate`,
        { currentPassword, code }
      );
    }

  startMfaReplacement(currentPassword: string, code: string) {
      return this.http.post<MfaEnrollmentView>(
        `${this.base}/auth/mfa/replacement/start`,
        { currentPassword, code }
      );
    }

  confirmMfaReplacement(code: string) {
      return this.http.post<{ recoveryCodes: string[] }>(
        `${this.base}/auth/mfa/replacement/confirm`,
        { code }
      );
    }

  updateMfaPolicy(
      requireMfaForAllUsers: boolean,
      currentPassword: string,
      code?: string
    ) {
      return this.http.patch<{ requireMfaForAllUsers: boolean }>(
        `${this.base}/auth/mfa/policy`,
        { requireMfaForAllUsers, currentPassword, ...(code ? { code } : {}) }
      );
    }

  resetMemberMfa(
      membershipId: string,
      body: { reason: string; currentPassword: string; code?: string }
    ) {
      return this.http.post<{ membershipId: string; mfaEnabled: false }>(
        `${this.base}/auth/mfa/users/${membershipId}/reset`,
        body
      );
    }

  currentSession() {
      return this.http.get<Session>(`${this.base}/auth/session`);
    }

  changePassword(body: { currentPassword: string; newPassword: string }) {
      return this.http.post<Session>(`${this.base}/auth/change-password`, body);
    }

  logout() {
      return this.http.post<void>(`${this.base}/auth/logout`, {});
    }

  activeSessions() {
      return this.http.get<AuthSession[]>(`${this.base}/auth/sessions`);
    }

  revokeSession(sessionId: string) {
      return this.http.delete<{ revokedCurrent: boolean }>(
        `${this.base}/auth/sessions/${sessionId}`
      );
    }

  revokeOtherSessions() {
      return this.http.post<{ revokedCount: number }>(
        `${this.base}/auth/sessions/revoke-others`,
        {}
      );
    }

  revokeAllSessions() {
      return this.http.post<{ revokedCount: number }>(
        `${this.base}/auth/sessions/revoke-all`,
        {}
      );
    }

  userSessions(userId: string) {
      return this.http.get<AuthSession[]>(
        `${this.base}/auth/admin/users/${userId}/sessions`
      );
    }

  revokeUserSession(userId: string, sessionId: string) {
      return this.http.delete<{ revoked: true }>(
        `${this.base}/auth/admin/users/${userId}/sessions/${sessionId}`
      );
    }
}
