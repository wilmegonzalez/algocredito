export const ROLE_LABELS: Record<string,string> = {
 SUPERADMIN:'Superadministración', SECURITY_ADMIN:'Administración de seguridad', SUPPORT_OPERATOR:'Soporte', COMMERCIAL_ADMIN:'Administración comercial', AUDITOR:'Auditoría'
};
export function roleLabel(role:string):string{return ROLE_LABELS[role]??'Administrador';}
