import { Injectable } from '@angular/core';
import { ApiClient, type AuditFilters } from '../../../core/http/api-client';
import type { AccessSchedule, AccessScheduleException, AuditResponse, RoleDefinition, RolesResponse, TeamMember, TeamMemberCashierProfile, TeamMemberOfficerProfile, TeamMemberOperationalProfile, CashRegisterOption, BusinessOfficerCandidate, BusinessOfficerProfile, PortfolioOfficerHistoryEntry, PortfolioTransferPreview, PortfolioTransferResult } from '../models/security.models';
import type { SodResponse } from '../domain/sod-supervision.logic';
export type RolePeopleGroup = 'MEMBERS' | 'AVAILABLE' | 'ASSIGNED' | 'UNAVAILABLE';
export type TeamRosterFilter = '' | 'ACTIVE' | 'INACTIVE' | 'PENDING_PASSWORD';
export interface TeamRosterQuery { page: number; pageSize: number; search: string; filter: TeamRosterFilter }
export interface TeamRosterPage {
  items: TeamMember[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<'ALL' | 'ACTIVE' | 'INACTIVE' | 'PENDING_PASSWORD', number>;
}
export interface RolePeoplePage {
  items: TeamMember[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<Exclude<RolePeopleGroup, 'MEMBERS'>, number>;
}

export type RoleAssignmentChange = { membershipId: string } & (
  { operation: 'ADD' | 'REMOVE' | 'REPLACE'; roleIds: string[] }
  | { operation: 'TRANSFER'; fromRoleId: string; toRoleId: string }
);
export interface RoleAssignmentPreview {
  confirmation: string;
  applied: boolean;
  users: { membershipId: string; name: string; gained: string[]; lost: string[] }[];
}

export interface PermissionAuditResult {
  roles: { id: string; name: string; isOwner: boolean }[];
  users: { id: string; userId: string; name: string; username: string; active: boolean;
    requiresPasswordChange: boolean; mfaEnrollmentPending: boolean;
    scope?: string; schedule?: string | null; restrictions?: string[];
    conflicts?: Array<{ code:string; label:string; classification:'POTENTIAL'; enforcement?: 'CASE_GUARD' | 'OBSERVATION'; restriction:string|null }>;
    roles: { id: string; name: string }[]; branches: { id: string; name: string }[] }[];
  page: number;
  hasMore: boolean;
  canExport?: boolean;
}

@Injectable({ providedIn: 'root' })
export class SecurityApiService extends ApiClient {
  permissionAudit(query: { permission: string; search: string; page: number }) {
    return this.http.get<PermissionAuditResult>(`${this.base}/roles/permissions/audit`, { params: query });
  }

  exportPermissionAudit(permission: string, search: string, format: 'csv' | 'xlsx') {
    return this.http.get(`${this.base}/roles/permissions/audit`, {params:{permission,search,format},responseType:'blob'});
  }

  changeRoleAssignments(changes: RoleAssignmentChange[], confirmation?: string) {
    return this.http.post<RoleAssignmentPreview>(`${this.base}/users/role-assignments`, { changes, confirmation });
  }

  users() {
      return this.http.get<TeamMember[]>(`${this.base}/users`);
    }

  /** Página del listado de Usuarios: búsqueda, filtro y orden los resuelve el servidor. */
  teamPage(query: TeamRosterQuery) {
    return this.http.get<TeamRosterPage>(`${this.base}/users`, { params: {
      page: query.page, pageSize: query.pageSize, search: query.search.trim(), filter: query.filter
    } });
  }

  memberByUserId(userId: string) {
    return this.http.get<TeamMember[]>(`${this.base}/users`, { params: { userId } });
  }

  memberById(membershipId: string) {
    return this.http.get<TeamMember[]>(`${this.base}/users`, { params: { membershipId } });
  }

  rolePeople(roleId: string, group: RolePeopleGroup, status: string, search: string, page: number) {
    return this.http.get<RolePeoplePage>(`${this.base}/users`, { params: { roleId, group, status, search, page } });
  }

  createMember(body: Record<string, unknown>) {
      return this.http.post<TeamMember>(`${this.base}/users`, body);
    }

  updateMember(membershipId: string, body: Record<string, unknown>) {
      return this.http.patch<TeamMember>(`${this.base}/users/${membershipId}`, body);
    }

  changeMemberRole(membershipId: string, roleId: string, remove = false) {
    const url = `${this.base}/users/${membershipId}/roles/${roleId}`;
    return remove ? this.http.delete<TeamMember>(url) : this.http.put<TeamMember>(url, {});
  }

  transferOwnership(targetMembershipId: string) {
      return this.http.post<{
        previousOwnerMembershipId: string;
        newOwnerMembershipId: string;
        newOwnerName: string;
        newOwnerEmail: string;
      }>(`${this.base}/users/transfer-ownership`, { targetMembershipId });
    }

  resetMemberPassword(
      membershipId: string,
      body: { temporaryPassword: string; requirePasswordChange: boolean }
    ) {
      return this.http.post<{ membershipId: string; mustChangePassword: boolean }>(
        `${this.base}/users/${membershipId}/reset-password`,
        body
      );
    }

  accessSchedules() {
      return this.http.get<AccessSchedule[]>(`${this.base}/access-schedules`);
    }

  createAccessSchedule(body: Record<string, unknown>) {
      return this.http.post<AccessSchedule>(`${this.base}/access-schedules`, body);
    }

  updateAccessSchedule(scheduleId: string, body: Record<string, unknown>) {
      return this.http.patch<AccessSchedule>(
        `${this.base}/access-schedules/${scheduleId}`,
        body
      );
    }

  setDefaultAccessSchedule(scheduleId: string) {
      return this.http.post<{ scheduleId: string }>(
        `${this.base}/access-schedules/${scheduleId}/default`,
        {}
      );
    }

  deactivateAccessSchedule(scheduleId: string) {
      return this.http.delete<void>(`${this.base}/access-schedules/${scheduleId}`);
    }

  activateAccessSchedule(scheduleId: string) {
      return this.http.post<void>(
        `${this.base}/access-schedules/${scheduleId}/activate`,
        {}
      );
    }

  assignMemberAccessSchedule(
      membershipId: string,
      accessScheduleId: string | null
    ) {
      return this.http.patch<{
        membershipId: string;
        accessScheduleId?: string;
        accessScheduleName?: string;
      }>(
        `${this.base}/users/${membershipId}/access-schedule`,
        { accessScheduleId }
      );
    }

  setMemberScheduleBypass(
      membershipId: string,
      bypassScheduleRestrictions: boolean,
      ownerManagedSchedule?: boolean
    ) {
      return this.http.patch<{
        membershipId: string;
        bypassScheduleRestrictions: boolean;
        ownerManagedSchedule: boolean;
      }>(
        `${this.base}/users/${membershipId}/schedule-bypass`,
        { bypassScheduleRestrictions, ownerManagedSchedule }
      );
    }

  scheduleExceptions(membershipId: string) {
      return this.http.get<AccessScheduleException[]>(
        `${this.base}/users/${membershipId}/schedule-exceptions`
      );
    }

  createScheduleException(
      membershipId: string,
      body: Record<string, unknown>
    ) {
      return this.http.post<AccessScheduleException>(
        `${this.base}/users/${membershipId}/schedule-exceptions`,
        body
      );
    }

  updateScheduleException(
      membershipId: string,
      exceptionId: string,
      body: Record<string, unknown>
    ) {
      return this.http.patch<AccessScheduleException>(
        `${this.base}/users/${membershipId}/schedule-exceptions/${exceptionId}`,
        body
      );
    }

  deactivateScheduleException(membershipId: string, exceptionId: string) {
      return this.http.delete<void>(
        `${this.base}/users/${membershipId}/schedule-exceptions/${exceptionId}`
      );
    }

  roles() {
      return this.http.get<RolesResponse>(`${this.base}/roles`);
    }

  createRole(body: { name: string; description: string; permissions: string[] }) {
      return this.http.post<RoleDefinition>(`${this.base}/roles`, body);
    }

  updateRole(roleId: string, body: { name: string; description: string; permissions: string[] }) {
      return this.http.patch<RoleDefinition>(`${this.base}/roles/${roleId}`, body);
    }

  deleteRole(roleId: string) {
      return this.http.delete<void>(`${this.base}/roles/${roleId}`);
    }

  auditLogs(filters: AuditFilters) {
      return this.http.get<AuditResponse>(`${this.base}/audit-logs`, {
        params: this.auditParams(filters)
      });
    }

  exportAuditLogs(filters: AuditFilters, format: 'pdf' | 'xlsx' | 'csv') {
    return this.http.get(`${this.base}/audit-logs/export`, {
      params: this.auditParams(filters).set('format', format),
      responseType: 'blob'
    });
  }

  userAuditLogs(userId: string, filters: Omit<AuditFilters, 'actorId'>) {
      return this.http.get<AuditResponse>(
        `${this.base}/users/${userId}/audit-logs`,
        { params: this.auditParams(filters) }
      );
    }

  /**
   * Los siguientes dos métodos son pasarelas delgadas hacia los endpoints
   * de perfil operativo de Caja. Se implementan aquí (en vez de inyectar
   * CashApiService) para que el feature `security` no dependa de `cash`:
   * Caja ya depende de Seguridad (usuarios, permisos), así que la relación
   * inversa crearía un ciclo entre features.
   */
  cashierOperationalProfile(userId: string) {
      return this.http.get<TeamMemberCashierProfile>(`${this.base}/cash/cashiers/${userId}/profile`);
    }

  officerOperationalProfile(userId: string) {
      return this.http.get<TeamMemberOfficerProfile>(`${this.base}/cash/officers/${userId}/profile`);
    }

  /**
   * Perfil operativo completo del usuario (tipo, asignaciones con historial,
   * secuencias y roles) para la pantalla de edición.
   */
  memberOperationalProfile(membershipId: string) {
      return this.http.get<TeamMemberOperationalProfile>(
        `${this.base}/users/${membershipId}/profile`
      );
  }

  /** Cambio atómico de función; el backend conserva historial e identidad CJ. */
  changeOperationalFunction(membershipId: string, body: {
    functionCode: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';
    branchId?: string | null;
    effectiveFrom: string;
    effectiveUntil?: string | null;
    reason: string;
  }) {
    return this.http.patch<{ cashierCode?: string | null }>(
      `${this.base}/users/${membershipId}/operational-function`, body
    );
  }

  /**
   * Cambios de perfil operativo. Se delegan a los endpoints de Caja, que son
   * la única autoridad: validan sucursal, bóveda, exclusión Cajero/Oficial y
   * el estado operativo pendiente antes de permitir un retiro.
   */
  cashRegisters() {
      return this.http.get<CashRegisterOption[]>(`${this.base}/cash/registers`);
    }

  /**
   * El cajero se asigna a una sucursal: la caja la resuelve el backend, así
   * que esta pantalla nunca crea ni elige "Caja-1".
   */
  assignCashierProfile(body: {
      branchId: string;
      cashierUserId: string;
      reason: string;
      effectiveFrom?: string;
      effectiveUntil?: string;
    }) {
      return this.http.post(`${this.base}/cash/cashiers`, body);
    }

  /**
   * Cambia el código administrativo del cajero. No numera operaciones: los
   * ingresos (CJ) y egresos (EG) son series de la empresa en Numeraciones.
   */
  updateCashierCode(cashierUserId: string, body: { code: string; reason: string }) {
      return this.http.patch<{
        cashierUserId: string;
        cashierCode: string;
        previousCode: string;
        changed: boolean;
      }>(`${this.base}/cash/cashiers/${cashierUserId}/code`, body);
    }

  changeCashierProfileStatus(
      assignmentId: string,
      action: 'ENABLE' | 'DISABLE',
      reason: string
    ) {
      return this.http.post(
        `${this.base}/cash/cashiers/${assignmentId}/status`,
        { action, reason }
      );
    }

  assignOfficerProfile(body: {
      branchId: string;
      currency: string;
      officerUserId: string;
      reason: string;
      effectiveFrom?: string;
      effectiveUntil?: string;
    }) {
      return this.http.post(`${this.base}/cash/officers`, body);
    }

  changeOfficerProfileStatus(
      assignmentId: string,
      action: 'ENABLE' | 'DISABLE',
      reason: string
    ) {
      return this.http.post(
        `${this.base}/cash/officers/${assignmentId}/status`,
        { action, reason }
      );
    }

  // --- Oficial de negocios -------------------------------------------------
  // Función operativa, no permiso: decide de quién es responsable un cliente
  // o un préstamo. Se administra desde Seguridad → Usuarios.

  eligibleBusinessOfficers(branchId?: string) {
      const query = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
      return this.http.get<BusinessOfficerCandidate[]>(
        `${this.base}/business-officers${query}`
      );
    }

  businessOfficerProfile(userId: string) {
      return this.http.get<BusinessOfficerProfile>(
        `${this.base}/business-officers/${userId}`
      );
    }

  assignBusinessOfficer(body: {
      userId: string;
      reason: string;
      effectiveFrom?: string;
      effectiveUntil?: string;
    }) {
      return this.http.post<{ id: string; userId: string; name: string }>(
        `${this.base}/business-officers`,
        body
      );
    }

  withdrawBusinessOfficer(userId: string, reason: string) {
      return this.http.post<{ id: string; userId: string; name: string }>(
        `${this.base}/business-officers/${userId}/withdrawal`,
        { reason }
      );
    }

  previewPortfolioTransfer(body: {
      sourceUserId: string;
      targetUserId?: string;
      scope: 'ALL' | 'BRANCH' | 'SELECTION';
      branchIds?: string[];
      clientIds?: string[];
      loanIds?: string[];
    }) {
      return this.http.post<PortfolioTransferPreview>(
        `${this.base}/portfolio-transfers/preview`,
        body
      );
    }

  transferPortfolio(body: {
      sourceUserId: string;
      targetUserId: string;
      scope: 'ALL' | 'BRANCH' | 'SELECTION';
      branchIds?: string[];
      clientIds?: string[];
      loanIds?: string[];
      reason: string;
      idempotencyKey: string;
    }) {
      return this.http.post<PortfolioTransferResult>(
        `${this.base}/portfolio-transfers`,
        body
      );
    }

  portfolioOfficerHistory(entityKind: 'CLIENT' | 'LOAN', entityId: string) {
      return this.http.get<PortfolioOfficerHistoryEntry[]>(
        `${this.base}/portfolio-officer-history/${entityKind.toLowerCase()}/${entityId}`
      );
    }

  /** Supervisión de segregación de funciones (C-07): solo lectura, todo el filtrado y la paginación en el servidor. */
  sodOperations(params: Record<string, string>) {
    return this.http.get<SodResponse>(`${this.base}/sod-supervision`, { params });
  }

  /** Todo el resultado filtrado en CSV; el servidor lo rechaza si es demasiado grande. */
  sodOperationsReport(params: Record<string, string>, format: 'pdf' | 'xlsx') {
    return this.http.get(`${this.base}/sod-supervision/export/report`, {
      params: { ...params, format }, responseType: 'blob'
    });
  }

  sodOperationsCsv(params: Record<string, string>) {
    return this.http.get(`${this.base}/sod-supervision/export`, { params, responseType: 'blob' });
  }
}
