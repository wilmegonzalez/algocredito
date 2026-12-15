import type { Request } from 'express';

export type Role = 'OWNER' | 'ADMIN' | 'COLLECTOR' | 'VIEWER' | 'CUSTOM';

export interface SessionUser {
  userId: string;
  tenantId: string;
  membershipId: string;
  sessionId: string;
  role: Role;
  roleId: string;
  roleCode: string;
  roleName: string;
  roleIds?: string[];
  isTenantOwner?: boolean;
  assignedPortfolioScope?: boolean;
  permissions: string[];
  authVersion: number;
  requiresPasswordChange: boolean;
  username: string;
  email: string;
  sessionDurationMinutes: number;
  // Determina el canal de entrega del refresh token en sendSession(): 'web'
  // usa la cookie HttpOnly, 'mobile' lo devuelve en el cuerpo JSON para que
  // el cliente nativo lo guarde en Keychain/Keystore. Viaja firmado dentro
  // del access token, así que no requiere una consulta aparte salvo en
  // /api/auth/refresh, donde se lee de auth_sessions.client_type.
  clientType?: 'web' | 'mobile';
  cnf: { jkt: string; };
  dpopPublicJwk?: {
    kty: 'EC';
    crv: 'P-256';
    x: string;
    y: string;
  };
  iat?: number;
  exp?: number;
  jti?: string;
}

export interface BranchContext {
  mode: 'ALL' | 'BRANCH';
  branchId: string | null;
  canViewAll: boolean;
  allowedBranchIds: string[];
  branches: Array<{
    id: string;
    code: string;
    name: string;
    isMain: boolean;
    isPrimary: boolean;
  }>;
}

export interface OrganizationOption {
  id: string;
  membershipId: string;
  name: string;
  slug: string;
  currency: string;
  role: Role;
}

export interface AuthenticatedRequest extends Request {
  auth: SessionUser;
  branchContext: BranchContext;
}
