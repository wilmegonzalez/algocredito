import { ROLE_LABELS } from './role-labels';
import { Pipe, PipeTransform } from '@angular/core';
import { REQUEST_LABELS, STATUS_LABELS, formatDateTime } from './format';

/** Presentación exclusivamente: los códigos y contratos enviados al API se conservan. */
export const LABELS: Record<string, string> = {
  ...REQUEST_LABELS, ...STATUS_LABELS,
  ...ROLE_LABELS,
  OWNER:'Propietario', ADMIN:'Administrador', USER:'Usuario', MANAGER:'Gerente', CASHIER:'Cajero', CASH_OFFICER:'Encargado de caja', BUSINESS_OFFICER:'Oficial de negocios', GENERAL:'General',
  SUCCESS:'Completado', DENIED:'Denegado', FAILURE:'Fallido', OK:'Disponible', UNAVAILABLE:'No disponible', MFA_PENDING:'Verificación pendiente',
  PASSWORD_TOTP:'Contraseña y código autenticador', PASSKEY:'Llave de acceso', disabled:'Deshabilitado', smtp:'Correo configurado', spool:'Buzón de pruebas local',
  local:'Local', private:'Red privada', NOT_PROBED_BY_DESIGN:'Sin comprobación desde este panel', PERSON:'Persona', COMPANY:'Empresa',
  SELF:'Propia', REPRESENTED:'Representada', SELF_OPERATED:'Operación propia', REPRESENTED_INSTITUTION:'Institución representada',
  SUBSCRIBER:'Titular de la suscripción', ALGOCREDITO:'AlgoCrédito', ALGOBACK:'AlgoBack', LOCAL:'Local', MONTHLY:'Mensual', YEARLY:'Anual', monthly:'Mensual', yearly:'Anual',
  VIDEO_CALL_WITH_ID:'Videollamada con documento', IN_PERSON_ID:'Presencial con documento', CALLBACK_REGISTERED_PHONE:'Llamada al teléfono registrado', TENANT_OWNER_CONFIRMATION:'Confirmación del propietario',
  INITIAL:'Prueba inicial', EXTENSION:'Extensión', ADMIN_GRANT:'Prueba concedida', ADMIN_EXTENSION:'Extensión administrativa', GRANT:'Prueba concedida',
  platform_admin:'Administrador', platform_admin_session:'Sesión del panel', admin_request:'Solicitud', user:'Usuario', tenant:'Empresa', passkey:'Llave de acceso',
  ADMIN_INTEGRATION_SUBMITTED:'Acción enviada a la aplicación', ADMIN_STATUS_CHANGED:'Estado de administrador actualizado',
  ADMIN_LOGIN:'Inicio de sesión', ADMIN_LOGIN_PASSWORD_ACCEPTED:'Contraseña verificada', ADMIN_MFA:'Verificación del autenticador', ADMIN_LOGOUT:'Cierre de sesión',
  ADMIN_ACCOUNT_LOCKED:'Cuenta bloqueada', ADMIN_ACCOUNT_CREATED:'Administrador creado', ADMIN_ACCOUNT_ACTIVATED:'Cuenta activada', ADMIN_ACCOUNT_DISABLED:'Cuenta desactivada', ADMIN_ACCOUNT_ENABLED:'Cuenta habilitada',
  ADMIN_ROLE_GRANTED:'Rol concedido', ADMIN_ROLE_REVOKED:'Rol retirado', ADMIN_SESSION_REVOKED:'Sesión revocada', ADMIN_REAUTHENTICATION:'Confirmación de identidad',
  ADMIN_PERMISSION_DENIED:'Permiso denegado', ADMIN_NETWORK_DENIED:'Acceso de red denegado', ADMIN_REQUEST_CREATED:'Solicitud creada', ADMIN_REQUEST_EXECUTED:'Solicitud ejecutada',
  ADMIN_REQUEST_START_REVIEW:'Revisión iniciada', ADMIN_REQUEST_REQUEST_INFO:'Información solicitada', ADMIN_REQUEST_PROVIDE_INFO:'Información aportada', ADMIN_REQUEST_APPROVE:'Solicitud aprobada',
  ADMIN_REQUEST_REJECT:'Solicitud rechazada', ADMIN_REQUEST_CANCEL:'Solicitud cancelada', ADMIN_REQUEST_VERIFY_IDENTITY:'Identidad verificada',
  ADMIN_PASSKEY_REGISTERED:'Llave de acceso registrada', ADMIN_PASSKEY_RENAMED:'Llave de acceso renombrada', ADMIN_PASSKEY_REVOKED:'Llave de acceso revocada', ADMIN_PASSKEY_LOGIN:'Ingreso con llave de acceso',
  ADMIN_PASSKEY_REAUTHENTICATED:'Identidad confirmada con llave de acceso', ADMIN_PASSKEY_COUNTER_ANOMALY:'Revisión de llave sincronizada', ADMIN_MFA_RECOVERED_LOCAL:'Autenticador recuperado localmente',
  status:'Estado', database:'Base administrativa', integration:'Conexión con la aplicación', pool:'Conexiones del panel', process:'Servicio administrativo', mail:'Correo', publicApi:'Aplicación principal',
  appliedSchema:'Versión de estructura instalada', expectedSchema:'Versión de estructura requerida', schemaMatches:'Estructura actualizada', role:'Rol técnico', bypassRls:'Acceso sin restricciones de filas', latencyMs:'Respuesta (ms)',
  total:'Total', idle:'Disponibles', waiting:'En espera', uptimeSeconds:'Tiempo en servicio (segundos)', rssMiB:'Memoria usada (MiB)', node:'Versión del motor',
  billingAuthority:'Gestión de suscripción', trialEndsAt:'Fin de la prueba', currentPeriodEndsAt:'Fin del período actual', billingCycle:'Frecuencia de pago', autoRenew:'Renovación automática', cancelAtPeriodEnd:'Cancelación al finalizar',
  localPlanCode:'Referencia del plan local', localPlanName:'Plan local', planCode:'Referencia del plan', planName:'Plan', externalStatus:'Estado confirmado', priceMonthly:'Precio mensual', priceYearly:'Precio anual', currency:'Moneda',
  maxUsers:'Usuarios permitidos', maxActiveLoans:'Préstamos activos permitidos', maxClients:'Clientes permitidos', maxBranches:'Sucursales permitidas', enabledModules:'Módulos incluidos', confirmedAt:'Última confirmación',
  days:'Días', extensionDays:'Días de extensión', endsAt:'Fecha de finalización', startsAt:'Fecha de inicio', reason:'Motivo', tenantId:'Referencia de empresa', userId:'Referencia de usuario',
  revokedSessions:'Sesiones cerradas', sessionsRevoked:'Sesiones cerradas', passkeysRevoked:'Llaves de acceso revocadas', resetMfa:'Autenticador restablecido', mfaReset:'Autenticador restablecido',
  authVersion:'Versión de acceso', unlocked:'Acceso desbloqueado', suspended:'Empresa suspendida', reactivated:'Empresa reactivada', applied:'Cambio aplicado', recovered:'Recuperado',
  loans:'Préstamos', payments:'Pagos', cash:'Caja', accounting:'Contabilidad', clients:'Clientes', collections:'Cobranza', reports:'Reportes', payroll:'Nómina', expenses:'Gastos',
  TRIAL:'Prueba gratuita',
  VIEWER:'Consulta', LOCAL_LEGACY:'Gestión local', INITIAL_REGISTRATION:'Registro inicial', PLATFORM_EXTENSION:'Extensión de la plataforma', PLATFORM_GRANT:'Prueba concedida por la plataforma',
  ADMIN_BOOTSTRAP:'Primer administrador creado', ADMIN_UNLOCKED_LOCALLY:'Cuenta desbloqueada localmente', ADMIN_MFA_RECOVERED_LOCALLY:'Autenticador recuperado localmente', ADMIN_USER:'Administrador',
  USER_SESSIONS_REVOKED:'Sesiones de usuario cerradas', USER_PASSWORD_RECOVERY_INITIATED:'Recuperación de contraseña enviada', institution_link:'Vinculación institucional',
  INSTITUTION_LINK_APPROVE:'Vinculación aprobada', INSTITUTION_LINK_REJECT:'Vinculación rechazada', INSTITUTION_LINK_REVOKE:'Vinculación revocada',
  INSTITUTION_EVIDENCE_REQUESTED:'Consulta documental solicitada', INSTITUTION_EVIDENCE_DOWNLOADED:'Evidencia descargada y verificada', INSTITUTION_EVIDENCE_DELIVERED:'Evidencia entregada por el custodio',
  INSTITUTION_EVIDENCE_REVIEWED:'Revisión jurídica registrada', INSTITUTION_EVIDENCE_INVALIDATED:'Revisión invalidada; requiere nuevo examen', INSTITUTION_EVIDENCE_DENIED:'Consulta documental denegada',
  INSTITUTION_DECISION_REQUESTED:'Decisión institucional solicitada', INSTITUTION_OPERATION_DENIED:'Operación institucional denegada',
  REPRESENTATION:'Representación jurídica', ACCEPTED:'Revisión satisfactoria', NEEDS_CORRECTION:'Requiere correcciones', LEGAL_REVIEW:'Revisión jurídica', CAPABILITY:'Comprobación del custodio', VERIFIED:'Integridad verificada', NOT_VERIFIED:'Sin verificar',
  HUMAN_LEGAL_REVIEW_NOT_HASH_AUTHENTICITY:'Examen jurídico humano; la huella solo acredita integridad',
  documentId:'Referencia documental', linkId:'Referencia de representación', sessionId:'Referencia de sesión', reviewId:'Constancia de revisión', commandId:'Referencia de ejecución', expectedVersion:'Versión examinada', version:'Versión', fingerprint:'Huella del conjunto revisado', sha256:'Huella de integridad', documents:'Evidencias', accesses:'Descargas verificadas', result:'Resultado', attestation:'Constancia', purpose:'Finalidad', integrity:'Integridad', byteSize:'Tamaño en bytes', mimeType:'Tipo de archivo', createdAt:'Fecha de registro', kind:'Tipo de documento', review:'Revisión documental',
  PLATFORM_USER_MFA_RESET:'Autenticador de usuario restablecido', PLATFORM_USER_ACCESS_UNLOCK:'Acceso de usuario desbloqueado', PLATFORM_TENANT_SUSPEND:'Empresa suspendida', PLATFORM_TENANT_REACTIVATE:'Empresa reactivada', PLATFORM_TRIAL_EXTEND:'Período de prueba ampliado', PLATFORM_TRIAL_GRANT_14_DAYS:'Nueva prueba concedida', PLATFORM_SAVINGS_ELIGIBILITY_GRANT:'Elegibilidad de ahorro concedida', PLATFORM_SAVINGS_ELIGIBILITY_SUSPEND:'Elegibilidad de ahorro suspendida', PLATFORM_SAVINGS_ELIGIBILITY_REVOKE:'Elegibilidad de ahorro revocada',
  PLATFORM_ACCOUNT_INSTITUTION_LINK_APPROVED:'Representación institucional aprobada', PLATFORM_ACCOUNT_INSTITUTION_LINK_REJECTED:'Representación institucional rechazada', PLATFORM_ACCOUNT_INSTITUTION_LINK_REVOKED:'Representación institucional revocada',
  memberships:'Accesos afectados', membershipsUnlocked:'Accesos desbloqueados', cause:'Causa', reenrollment:'Nueva inscripción del autenticador', REQUIRED_BY_TENANT_POLICY:'Según la política de la empresa', MFA_FAILED_ATTEMPTS:'Intentos incorrectos de verificación', revokePasskeys:'Revocar llaves de acceso', grantType:'Tipo de prueba',
  UNKNOWN_ACCOUNT:'Cuenta no disponible', ACCOUNT_NOT_ACTIVE:'Cuenta inactiva', ACCOUNT_LOCKED:'Cuenta bloqueada', INVALID_PASSWORD:'Contraseña incorrecta', INVALID_CODE:'Código incorrecto',
  MFA_ATTEMPTS_EXHAUSTED:'Límite de códigos alcanzado', ADMIN_EFFECT_RECONCILIATION_REQUIRED:'Se requiere revisar la confirmación del cambio',
  // Valores reales de sesiones, recuperación, integración e identidad operadora.
  COLLECTOR:'Gestor de cobros', CUSTOM:'Rol personalizado',
  LEGACY:'Acceso anterior', PASSWORD:'Contraseña', PASSWORD_RECOVERY_CODE:'Contraseña y código de recuperación',
  SENT:'Enviado', SPOOLED:'Guardado en el buzón de pruebas', FAILED:'Fallido', QUEUED:'Pendiente de envío',
  DIRECT:'Operación propia', HISTORICAL:'Registro histórico', FIRST_OPERATION:'Primera operación', APPROVED_LINK:'Representación aprobada', NAME_UPDATE:'Actualización de nombre',
  LOGIN_SUCCESS:'Ingreso correcto', LOGIN_FAILED:'Intento de ingreso rechazado', LOGOUT:'Cierre de sesión',
  MFA_RESET:'Autenticador restablecido', MFA_FACTOR_REPLACED:'Autenticador reemplazado', MEMBER_PASSWORD_RESET:'Contraseña restablecida por la empresa',
  PASSWORD_CHANGED:'Contraseña actualizada', PASSWORD_RECOVERY_COMPLETED:'Recuperación de contraseña completada', PASSKEY_LOGIN_SUCCESS:'Ingreso con llave de acceso',
  PASSWORD_RECOVERED:'Contraseña recuperada', PASSWORD_RESET:'Contraseña restablecida', USER_LOGOUT:'Cierre de sesión del usuario',
  REFRESH_REUSE:'Reutilización de sesión detectada', REFRESH_TOKEN_REUSE_DETECTED:'Reutilización de sesión detectada',
  SESSION_REPLACED:'Sesión reemplazada', SESSION_EXPIRED:'Sesión vencida', SESSION_COMPROMISED:'Sesión protegida por actividad sospechosa',
  MFA_DISABLED:'Autenticador desactivado', MFA_POLICY_ENABLED:'Política de autenticación actualizada', MFA_PLATFORM_RESET:'Autenticador restablecido por soporte',
  PLATFORM_ADMIN_REVOKED:'Sesiones cerradas por soporte', PASSKEY_REVOKED:'Llave de acceso revocada', LOCAL_MFA_RECOVERY:'Autenticador recuperado localmente',
  SUPERSEDED:'Reemplazada por una solicitud posterior', PLATFORM_ADMIN:'Soporte de plataforma', integration_command:'Acción de integración',
  tenantStatus:'Estado de la empresa', suspendedAt:'Fecha de suspensión', trialStartsAt:'Inicio de la prueba', daysAdded:'Días agregados',
  PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED:'Autorización institucional incorporada', PLATFORM_ALGOBACK_SUBSCRIPTION_LINKED:'Suscripción vinculada con AlgoBack',
  PLATFORM_OPERATIONS_COMPONENT_VIEWED:'Componente operativo consultado', PLATFORM_OPERATIONS_HEALTH_VIEWED:'Salud operativa consultada',
  PLATFORM_SUBSCRIPTION_EXTENDED:'Suscripción ampliada', PLATFORM_SUBSCRIPTION_PLAN_CHANGED:'Plan de suscripción actualizado', PLATFORM_SUBSCRIPTION_VIEWED:'Suscripción consultada',
  PLATFORM_TENANTS_LISTED:'Listado de empresas consultado', PLATFORM_TENANT_OVERVIEW_VIEWED:'Resumen de empresa consultado',
  PLATFORM_TENANT_REACTIVATED:'Empresa reactivada', PLATFORM_TENANT_SUSPENDED:'Empresa suspendida', PLATFORM_TENANT_VIEWED:'Empresa consultada',
  PLATFORM_TRIAL_EXTENDED:'Período de prueba ampliado', PLATFORM_TRIAL_GRANTED:'Período de prueba concedido',
  FINANCE:'Finanzas', SUPPORT:'Soporte', OPERATOR:'Operador', READ_ONLY:'Solo consulta',
  AUTHORIZATION:'Autorización', POWER_OF_ATTORNEY:'Poder de representación', IDENTITY:'Identificación', OTHER:'Otro documento',
  CONTROL_PLANE_REGRANT:'Nueva prueba autorizada por la plataforma',
  TRIAL_EXTENSION_LIMIT:'La extensión supera los días permitidos', TRIAL_GRANT_LIMIT:'La empresa alcanzó el máximo de pruebas', ACTIVE_TRIAL_REQUIRED:'La empresa necesita una prueba activa', ACTIVE_SUBSCRIPTION_EXISTS:'La empresa ya tiene una suscripción activa', REQUEST_NOT_APPROVED:'La solicitud necesita aprobación', REQUEST_STALE:'La solicitud cambió; vuelve a consultarla', TAKEOVER_SEGREGATION:'La operación requiere revisión por otra persona',
  DOP:'Pesos dominicanos (DOP)', USD:'Dólares estadounidenses (USD)',

};
export function label(value: string | null | undefined): string {
  if (!value) return '—';
  return LABELS[value] ?? 'Sin descripción disponible';
}
export function fieldLabel(key: string): string { return LABELS[key] ?? 'Información adicional'; }
/** Motivos/cargos declarados por personas no son enumeraciones: conservar el texto literal. */
export function textValue(value: string): string { return LABELS[value] ?? value; }
export function deliveryLabel(value: string): string {
  return ({SENT:'Enviado por correo',SPOOLED:'Guardado en el buzón de pruebas',DISABLED:'Entrega de correo deshabilitada',FAILED:'No se pudo enviar',PENDING:'Pendiente de envío'} as Record<string,string>)[value] ?? 'Estado de entrega no disponible';
}
const TEXT_FIELDS = new Set(['name','displayName','legalName','planName','localPlanName','reference','reason','note','reviewNote','email','username']);
const CODE_FIELDS = new Set(['status','externalStatus','tenantStatus','billingAuthority','authMethod','revokedReason','deliveryStatus','grantType','source','auth_method','revoked_reason','delivery_status','reenrollment','cause','enabledModules']);
export function isUntranslatedCode(value: unknown, key = ''): boolean {
  if (TEXT_FIELDS.has(key)) return false;
  if (Array.isArray(value)) return value.some(item => isUntranslatedCode(item,key));
  return typeof value === 'string' && !LABELS[value] && (CODE_FIELDS.has(key) || /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value));
}
export function displayValue(value: unknown, key = ''): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' && TEXT_FIELDS.has(key)) return value;
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (Array.isArray(value)) return value.map(v=>displayValue(v,key)).join(' · ') || 'Ninguno';
  if (typeof value === 'object') return Object.entries(value).map(([k,v])=>`${fieldLabel(k)}: ${displayValue(v,k)}`).join(' · ') || 'Sin detalles adicionales';
  if (typeof value === 'number') return new Intl.NumberFormat('es-DO',{maximumFractionDigits:2}).format(value);
  if (/(At|Until)$/.test(key) && /^\d{4}-\d\d-\d\d/.test(String(value))) return formatDateTime(String(value));
  return LABELS[String(value)] ?? (isUntranslatedCode(value,key) ? 'Sin descripción disponible' : String(value));
}
@Pipe({name:'friendly',standalone:true})
export class FriendlyPipe implements PipeTransform { transform(value: string | null | undefined): string { return label(value); } }
