import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  Input,
  OnInit
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { AuditFilters } from '../../../core/http/api-client';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import {
  LucideActivity as Activity,
  LucideChevronDown as ChevronDown,
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideHistory as History,
  LucideLogIn as LogIn,
  LucideRotateCcw as RotateCcw,
  LucideSearch as Search,
  LucideShieldCheck as ShieldCheck,
  LucideBanknote as Banknote,
  LucideSettings as Settings,
  LucideServer as Server,
  LucideArrowRight as ArrowRight,
  LucideBuilding as Building
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { AuditLog, AuditResponse,
  AuditGroup, AuditSection
} from '../models/security.models';
import { SessionService } from '../../../core/session.service';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { sodScopeAvailable } from '../domain/sod-supervision.logic';
import { SecurityApiService } from '../data-access/security-api.service';
import {
  auditActionLabel,
  displayValue,
  entityLabel,
  fieldLabel,
} from '../../../shared/utils/ui-language';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { money } from '../../../shared/format/number-format';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  selector: 'app-audit-log-view',
  standalone: true,
  imports: [PaginationBarComponent, PageHeaderComponent, CommonModule, FormsModule, IconComponent, RouterLink],
  templateUrl: './audit.page.html',
  styleUrl: './audit.page.scss'
})
export class AuditPage implements OnInit {
  private readonly life = inject(DestroyRef);
  private readonly files = inject(BrowserFileService);
  private appliedFilters?: AuditFilters;
  private readonly securityApi = inject(SecurityApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(SessionService);
  private readonly branchSelection = inject(BranchSelectionService);
  @Input() actorId = '';
  @Input() actorName = '';
  @Input() embedded = false;
  readonly icons = {
    Activity, ChevronDown, ChevronLeft, ChevronRight, History,
    LogIn, RotateCcw, Search, ShieldCheck,
    Banknote, Settings, Server, ArrowRight, Building
  };

  /*
   * Las cuatro revisiones. Cada una responde una pregunta distinta, y por eso
   * son pestañas y no un filtro más: quien revisa desembolsos y quien
   * investiga un acceso no vienen a la misma pantalla.
   */
  readonly sectionCatalog: ReadonlyArray<{
    value: AuditSection; label: string; hint: string; icon: keyof AuditPage['icons'];
  }> = [
    {
      value: 'INTERNAL', label: 'Auditoría interna', icon: 'Banknote',
      hint: 'Préstamos, pagos, desembolsos, reversos, caja y contabilidad'
    },
    {
      value: 'SECURITY', label: 'Seguridad', icon: 'ShieldCheck',
      hint: 'Accesos, sesiones, MFA, contraseñas y consultas a datos sensibles'
    },
    {
      value: 'ADMIN', label: 'Administración', icon: 'Settings',
      hint: 'Usuarios, roles, sucursales, productos, límites y políticas'
    },
    {
      value: 'SYSTEM', label: 'Actividad del sistema', icon: 'Server',
      hint: 'Procesos internos de la plataforma, para soporte avanzado'
    }
  ];
  response: AuditResponse | null = null;
  loading = true;
  loadError = '';
  exportError = '';
  expandedId = '';
  private readonly listState = inject(ListStateService);
  filters = this.emptyFilters();

  ngOnInit(): void {
    if (!this.actorId) {
      this.actorId = this.route.snapshot.queryParamMap.get('actorId') ?? '';
    }
    this.filters.actorId = this.actorId;
    // La supervisión de funciones enlaza aquí con el identificador de la operación.
    if (!this.embedded) this.filters.search = this.route.snapshot.queryParamMap.get('search') ?? '';
    /*
     * La sección de partida se decide antes de la primera consulta, con los
     * permisos que ya tiene la sesión. Decidirla con la respuesta obligaría a
     * pedir dos veces, y la primera devolvería la lista indistinta de antes,
     * que es justo lo que se viene a arreglar.
     *
     * Es una preferencia de presentación: quién puede ver qué lo sigue
     * resolviendo el servidor en cada consulta.
     */
    this.filters.section = this.availableSections[0]?.value ?? 'INTERNAL';
    // La bitácora general recuerda su consulta al volver; la de un usuario o un enlace con búsqueda no.
    if (this.remembers) {
      const saved = pickListState({
        search: '', action: '', entityType: '', result: '', from: '', to: '', group: '', section: '', page: 1
      }, this.listState.restore('audit'));
      const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
      const token = (value: string) => /^[A-Za-z0-9_.:-]{0,80}$/.test(value) ? value : '';
      this.filters.search = saved.search.slice(0, 120);
      this.filters.action = token(saved.action);
      this.filters.entityType = token(saved.entityType);
      this.filters.result = (['', 'SUCCESS', 'DENIED'] as const).find(value => value === saved.result) ?? '';
      this.filters.from = date(saved.from);
      this.filters.to = date(saved.to);
      this.filters.group = (['', 'LAST_24H', 'ACCESS', 'SECURITY'] as const).find(value => value === saved.group) ?? '';
      // Solo una sección que la sesión actual puede abrir; los permisos pudieron cambiar.
      const section = this.availableSections.find(option => option.value === saved.section);
      if (section) this.filters.section = section.value;
      this.load(Math.max(1, Math.trunc(saved.page)));
      return;
    }
    this.load();
  }

  /** Solo la bitácora general, sin usuario ni búsqueda pedidos por enlace, recuerda su consulta. */
  private get remembers(): boolean {
    return !this.embedded && !this.actorId && !this.route.snapshot.queryParamMap.get('search');
  }

  /**
   * Enlace a la supervisión de funciones: es de toda la empresa, así que solo se ofrece con acceso a todas las
   * sucursales y sin límite de cartera. El servidor lo vuelve a comprobar.
   */
  get canSeeSod(): boolean {
    const session = this.session.session();
    return sodScopeAvailable({
      roleCode: session?.roleCode, permissions: session?.permissions, canViewAll: this.branchSelection.context()?.canViewAll
    });
  }

  /** Secciones que esta sesión puede abrir, en orden de lectura. */
  get availableSections() {
    return this.sectionCatalog.filter(
      (section) => this.session.hasPermission(this.sectionPermission(section.value))
    );
  }

  private sectionPermission(section: AuditSection): string {
    if (section === 'SECURITY') return 'audit.security.view';
    if (section === 'SYSTEM') return 'audit.system.view';
    return 'audit.view';
  }

  /**
   * Cambia de revisión.
   *
   * Se limpian acción y módulo porque pertenecen a la sección que se deja:
   * conservarlos dejaba la pantalla vacía con un filtro invisible puesto.
   */
  selectSection(section: AuditSection): void {
    if (section === this.filters.section) return;
    this.filters.section = section;
    this.filters.action = '';
    this.filters.entityType = '';
    this.filters.group = '';
    this.load(1);
  }

  sectionCount(section: AuditSection): number {
    const resumen = this.summary;
    if (section === 'INTERNAL') return resumen.internalEvents ?? 0;
    if (section === 'SECURITY') return resumen.securitySectionEvents ?? 0;
    if (section === 'ADMIN') return resumen.adminEvents ?? 0;
    return resumen.systemEvents ?? 0;
  }

  get items(): AuditLog[] { return this.response?.items ?? []; }
  get actions(): string[] { return this.response?.options.actions ?? []; }
  get entityTypes(): string[] { return this.response?.options.entityTypes ?? []; }
  get actors() { return this.response?.options.actors ?? []; }
  get branches() { return this.response?.options.branches ?? []; }
  get summary() {
    return this.response?.summary ?? {
      total: 0, last24Hours: 0, accessEvents: 0, securityEvents: 0,
      internalEvents: 0, securitySectionEvents: 0, adminEvents: 0,
      systemEvents: 0
    };
  }
  get pagination() {
    return this.response?.pagination ?? {
      page: 1, limit: 25, total: 0, totalPages: 1
    };
  }

  load(page = this.pagination.page): void {
    this.loading = true;
    this.loadError = '';
    this.expandedId = '';
    const from = this.filters.from
      ? new Date(`${this.filters.from}T00:00:00`).toISOString()
      : '';
    const to = this.filters.to
      ? new Date(new Date(`${this.filters.to}T00:00:00`).getTime() + 86_400_000).toISOString()
      : '';
    const filters = {
      page,
      limit: 25,
      search: this.filters.search.trim(),
      action: this.filters.action,
      entityType: this.filters.entityType,
      result: this.filters.result,
      group: this.filters.group,
      section: this.filters.section,
      branchId: this.filters.branchId,
      from,
      to
    };
    if (this.remembers) {
      // Sin sucursal: un filtro de sucursal no se restaura porque el alcance pudo cambiar.
      const { search, action, entityType, result, from: fromDate, to: toDate, group, section } = this.filters;
      this.listState.remember('audit', {
        search, action, entityType, result, from: fromDate, to: toDate, group, section, page
      });
    }
    const applied = { ...filters, actorId: this.actorId || this.filters.actorId };
    const request = this.actorId
      ? this.securityApi.userAuditLogs(this.actorId, filters)
      : this.securityApi.auditLogs(applied);
    request.pipe(
      takeUntilDestroyed(this.life),
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.appliedFilters = applied;
        this.response = response;
        if (!this.actorName && response.actor) {
          this.actorName = response.actor.name;
        }
      },
      error: (error) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar la auditoría.');
      }
    });
  }

  get canExportAudit(): boolean {
    return !this.embedded && this.session.hasPermission('reports.export');
  }

  downloadAudit(format: 'pdf' | 'xlsx' | 'csv'): void {
    if (!this.canExportAudit || !this.appliedFilters || this.loading || this.loadError) return;
    this.exportError = '';
    this.securityApi.exportAuditLogs(this.appliedFilters, format).pipe(takeUntilDestroyed(this.life)).subscribe({
      next: blob => this.files.download(blob, `auditoria-interna.${format}`),
      error: (error: unknown) => {
        this.exportError = apiErrorMessage(error, 'No pudimos exportar la auditoría.');
        this.cdr.markForCheck();
      }
    });
  }

  applyFilters(): void { this.load(1); }

  resetFilters(): void {
    const seccion = this.filters.section;
    this.filters = this.emptyFilters();
    this.filters.actorId = this.actorId;
    // Limpiar filtros no cambia de revisión: se sigue donde se estaba.
    this.filters.section = seccion;
    this.load(1);
  }
  goToPage(page: number): void {
    if (page < 1 || page > this.pagination.totalPages || page === this.pagination.page) return;
    this.load(page);
  }
  toggle(id: string): void { this.expandedId = this.expandedId === id ? '' : id; }

  actionLabel(action: string): string {
    return auditActionLabel(action);
  }

  actionDescription(item: AuditLog): string {
    /*
     * Si se sabe sobre qué fue, eso es lo que hay que decir. «Cambio sobre
     * préstamo» no distingue un desembolso de otro.
     */
    if (item.subject?.reference) return this.subjectReference(item);
    return this.actionDescriptionFallback(item);
  }

  private actionDescriptionFallback(item: AuditLog): string {
    if (
      item.action === 'LOGIN_FAILED'
      && item.metadata?.['reason'] === 'OUTSIDE_ACCESS_SCHEDULE'
    ) return 'Acceso rechazado fuera del horario empresarial';
    if (item.action === 'LOGIN_FAILED') return 'Credenciales rechazadas';
    if (item.action === 'LOGIN_SUCCESS') return 'Acceso concedido';
    if (item.action === 'ACCESS_BLOCKED_BY_SCHEDULE') return 'Sesión revocada fuera del horario efectivo';
    if (item.action === 'MEMBER_SCHEDULE_BYPASS_CHANGED') return 'Excepción permanente autorizada exclusivamente por el propietario';
    if (item.action === 'CLIENT_AUTO_APPROVED') return 'Aprobación automática realizada por el propietario';
    if (item.action === 'CLIENT_SUBMITTED_FOR_APPROVAL') return 'Pendiente de decisión por un aprobador';
    if (item.action === 'CLIENT_APPROVED') return 'Cliente habilitado para préstamos';
    if (item.action === 'CLIENT_REJECTED') return 'Solicitud de cliente rechazada';
    if (item.action === 'CLIENT_RETURNED_FOR_CORRECTION') return 'Datos enviados nuevamente al creador';
    if (item.action === 'SESSION_REVOKED') return 'Acceso de un dispositivo revocado';
    if (item.action === 'OTHER_SESSIONS_REVOKED') return 'Acceso de otros dispositivos revocado';
    if (item.action === 'PRINCIPAL_PREPAYMENT') return 'Capital y calendario recalculados';
    if (item.action === 'GEOLOCATION_CAPTURED') return 'Evidencia complementaria capturada desde un dispositivo autorizado';
    if (item.action === 'GEOLOCATION_CORRECTED') return 'Nueva versión registrada sin borrar la ubicación anterior';
    if (item.action === 'GEOLOCATION_REVIEWED') return 'Resultado de la revisión presencial actualizado';
    if (item.action === 'GEOLOCATION_SETTINGS_UPDATED') return 'Finalidad, conservación o controles de precisión modificados';
    if (item.action === 'GEOLOCATION_RECORDS_VIEWED') return 'Consulta de ubicaciones autorizada y registrada';
    if (item.action === 'GEOLOCATION_RETENTION_PURGED') return 'Registros vencidos eliminados según la política de conservación';
    if (item.action === 'CASH_SESSION_OWNER_DIRECT_CLOSED') return 'Cierre directo del propietario, sin revisión ni autoaprobación';
    if (item.action === 'SESSION_REFRESHED') return 'Renovación automática de la sesión';
    if (item.action === 'DPOP_PROOF_REJECTED') return 'Reintento del saludo de sesión, sin acceso concedido';
    if (item.action === 'LOAN_LATE_FEE_WAIVED') return 'Mora perdonada sobre una cuota vencida';
    if (item.action === 'LOAN_DISBURSEMENT_REVERSED') return 'Desembolso revertido: el dinero vuelve a la caja';
    if (item.action.endsWith('_DOWNLOADED')) return 'Descarga registrada con su responsable';
    if (item.action.endsWith('_VIEWED')) return 'Consulta de información sensible';
    return `Cambio sobre ${this.entityLabel(item.entityType).toLowerCase()}`;
  }

  actionTone(action: string): string {
    if (action === 'LOGIN_FAILED' || action === 'ACCESS_BLOCKED_BY_SCHEDULE') return 'warning';
    if (['LOGIN_SUCCESS', 'LOGOUT', 'ORGANIZATION_SWITCHED'].includes(action)) return 'access';
    if (
      action.includes('ROLE')
      || action.includes('MEMBER')
      || action.includes('PASSWORD')
      || action.includes('SESSION')
      || action.includes('CLIENT_APPROV')
      || action.includes('CLIENT_REJECT')
      || action.includes('CLIENT_RETURN')
      || action.includes('CLIENT_ASSIGN')
      || action === 'PROFILE_UPDATED'
      || action === 'SESSION_PREFERENCE_UPDATED'
      || action === 'ORGANIZATION_SETTINGS_UPDATED'
      || action === 'OWNERSHIP_TRANSFERRED'
    ) return 'security';
    return 'operation';
  }

  resultLabel(result: AuditLog['result']): string {
    return result === 'DENIED' ? 'DENEGADO' : 'EXITOSO';
  }

  entityLabel(value: string): string {
    return entityLabel(value);
  }

  metadataLabel(value: string): string {
    return fieldLabel(value);
  }
  get canViewTechnicalDetails(): boolean {
    return this.session.session()?.isTenantOwner === true;
  }
  /*
   * Claves que no son «información del cambio» sino tubería: identificadores
   * internos, contadores de la propia consulta y datos del cliente HTTP. Se
   * siguen guardando y se siguen pudiendo leer, pero en el detalle técnico.
   */
  private readonly TECHNICAL_KEYS = new Set([
    'requestId', 'idempotencyKey', 'clientType', 'count', 'includeHistory',
    'code', 'method', 'resultCount', 'userAgent', 'ip', 'traceId',
    'correlationId', 'schemaVersion', 'durationMs', 'attempt',
    /*
     * Huellas y volcados: sirven para demostrar que algo no cambió, no para
     * leer qué pasó. La ficha de condiciones del producto ocupaba media
     * pantalla con veinte campos en inglés.
     */
    'policyHash', 'productSnapshot', 'technicalCreatedAtSource',
    'technicalDisbursedAt', 'schemaHash', 'signature'
  ]);

  /** Claves que ya se enseñan aparte y no deben repetirse en la lista. */
  private readonly PROMOTED_KEYS = new Set([
    'reason', 'previousStatus', 'newStatus', 'previousValue', 'newValue'
  ]);

  private readonly UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  private readonly HASH = /^[0-9a-f]{32,}$/i;
  private readonly MONEY_KEYS = /(amount|principal|balance|lateFee|outstanding|accrued|salary|total)/i;
  private readonly DATE_KEYS = /(date|at)$/i;
  private readonly RATE_KEYS = /(rate|percent)$/i;

  /**
   * Un identificador interno no es información del cambio.
   *
   * `originBranchId: 54634b7c-2d11-…` ocupaba el mismo sitio y el mismo peso
   * que el capital del préstamo. No se pierde —baja al detalle técnico— pero
   * deja de competir con lo que sí se lee.
   */
  private isTechnical(key: string, value: unknown): boolean {
    if (this.TECHNICAL_KEYS.has(key)) return true;
    if (typeof value !== 'string') return false;
    return this.UUID.test(value) || this.HASH.test(value);
  }

  /** Lo que se enseña como cambio: negocio, sin tubería ni repeticiones. */
  metadataEntries(item: AuditLog): [string, unknown][] {
    return Object.entries(item.metadata ?? {}).filter(
      ([key, value]) => value !== undefined && value !== null
        && !this.PROMOTED_KEYS.has(key)
        && !this.isTechnical(key, value)
    );
  }

  /** Lo que se aparta al detalle técnico, sin perderse. */
  technicalEntries(item: AuditLog): [string, unknown][] {
    return Object.entries(item.metadata ?? {}).filter(
      ([key, value]) => value !== undefined && value !== null
        && this.isTechnical(key, value)
    );
  }

  /**
   * El valor, con las unidades que tiene.
   *
   * `principal: 100000` no es cien mil: son cien mil pesos, y leerlo sin
   * moneda invita a confundirlo con el número de cuotas de al lado.
   * `2026-09-04T02:14:04.221Z` tampoco es una fecha para nadie.
   */
  metadataValue(value: unknown, key = '', currency = this.currency): string {
    /*
     * Un identificador de sucursal se puede resolver: la respuesta ya trae la
     * lista. Enseñar el nombre cuesta lo mismo que enseñar el UUID y se
     * entiende sin salir de la pantalla.
     */
    if (typeof value === 'string' && this.UUID.test(value)) {
      const sucursal = this.branches.find((item) => item.id === value);
      if (sucursal) return sucursal.name;
    }
    if (typeof value === 'number' && this.MONEY_KEYS.test(key)) {
      // Los importes en unidades menores llevan el sufijo en su nombre.
      const pesos = /minor$/i.test(key) ? value / 100 : value;
      return money(pesos, currency);
    }
    if (typeof value === 'number' && this.RATE_KEYS.test(key)) {
      return `${value}%`;
    }
    if (typeof value === 'string' && this.DATE_KEYS.test(key)) {
      const fecha = this.formatIfDate(value);
      if (fecha) return fecha;
    }
    return displayValue(value);
  }

  private formatIfDate(value: string): string | null {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return new Intl.DateTimeFormat('es-DO', {
        day: '2-digit', month: 'short', year: 'numeric'
      }).format(new Date(`${value}T12:00:00`));
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return this.dateTime(value);
    return null;
  }

  /**
   * La moneda en la que se leen los importes de un evento: la de su hecho
   * cuando el evento la registra. Un préstamo en dólares de una empresa en
   * pesos no es «RD$». Los eventos anteriores sin moneda conservan la de la
   * empresa, como antes; la auditoría no se reescribe.
   */
  eventCurrency(item: AuditLog): string {
    const currency = item.metadata?.['currency'];
    return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : this.currency;
  }

  private get currency(): string {
    return this.session.session()?.organization?.currency ?? 'DOP';
  }

  /**
   * Cómo se llama la cosa sobre la que se actuó.
   *
   * «Préstamo PRE-2026-814E0AB5B5 · Cliente Moroso 22bd76» en vez de un UUID
   * o, peor, de nada: la primera pregunta de quien audita un desembolso es
   * cuál, y la pantalla no la respondía.
   */
  subjectLine(item: AuditLog): string {
    const recurso = this.entityLabel(item.entityType);
    const referencia = this.subjectReference(item, false);
    return referencia ? `${recurso} ${referencia}` : recurso;
  }

  /**
   * La referencia tal como se enseña.
   *
   * Pasa por el diccionario porque no siempre es un número: el asiento
   * contable se identifica por su tipo de operación, y `LOAN_DISBURSEMENT` en
   * mayúsculas es justo lo que se venía a quitar de esta pantalla.
   */
  subjectReference(item: AuditLog, conRespaldo = true): string {
    const referencia = item.subject?.reference;
    if (!referencia) return conRespaldo ? this.actionDescriptionFallback(item) : '';
    const nombre = displayValue(referencia);
    const titular = item.subject?.holder;
    return titular && titular !== nombre ? `${nombre} · ${titular}` : nombre;
  }

  /**
   * El antes y el después de un cambio, cuando el evento los trae.
   *
   * Es la pregunta que se le hace a una auditoría —«qué cambió»— y estaba
   * enterrada entre las demás claves del metadato, en el mismo tamaño y sin
   * orden, de modo que había que buscarla.
   */
  changePair(item: AuditLog): { before: string; after: string } | null {
    const antes = item.metadata?.['previousStatus'] ?? item.metadata?.['previousValue'];
    const despues = item.metadata?.['newStatus'] ?? item.metadata?.['newValue'];
    if (antes === undefined && despues === undefined) return null;
    return {
      before: displayValue(antes),
      after: displayValue(despues)
    };
  }

  /**
   * El evento contado como se lo contaría una persona a otra.
   *
   * «Wilme González cambió el estado del préstamo de Pendiente a Aprobado el
   * 4 de septiembre» dice en una línea lo que antes había que reconstruir
   * leyendo una acción en mayúsculas, un tipo interno y un identificador.
   */
  eventSummary(item: AuditLog): string {
    const actor = item.actorName || 'El sistema';
    const accion = this.actionLabel(item.action);
    const recurso = this.entityLabel(item.entityType);
    /*
     * «Préstamo desembolsado sobre préstamo» sobra. Cuando el nombre de la
     * acción ya dice sobre qué recurso ocurre, repetirlo estorba en vez de
     * aclarar.
     */
    const repite = accion.toLowerCase().includes(recurso.toLowerCase());
    const referencia = item.subject?.reference
      ? displayValue(item.subject.reference) : '';
    const sobre = referencia
      ? ` ${referencia}${item.subject?.holder ? ` (${item.subject.holder})` : ''}`
      : (repite ? '' : ` sobre ${recurso.toLowerCase()}`);
    const cambio = this.changePair(item);
    const transicion = cambio && cambio.before !== 'No disponible'
      ? ` de “${cambio.before}” a “${cambio.after}”`
      : '';
    const sucursal = item.branchName ? ` en ${item.branchName}` : '';
    const motivoTexto = item.metadata?.['reason']
      ? displayValue(item.metadata['reason']).trim()
      : '';
    // El motivo suele venir con su punto final: añadir otro deja dos.
    const motivo = motivoTexto
      ? ` Motivo: ${motivoTexto}${motivoTexto.endsWith('.') ? '' : '.'}`
      : '';
    const resultado = item.result === 'DENIED' ? ' El intento fue rechazado.' : '';
    /*
     * La fecha en español termina en «p. m.», así que añadir otro punto deja
     * dos seguidos.
     */
    const fecha = this.dateTime(item.createdAt);
    const cierre = fecha.endsWith('.') ? '' : '.';
    return `${actor}: ${accion}${sobre}${transicion}${sucursal},`
      + ` el ${fecha}${cierre}${motivo}${resultado}`;
  }

  browserLabel(userAgent?: string): string {
    if (!userAgent) return 'Sin navegador';
    if (userAgent.includes('Edg/')) return 'Microsoft Edge';
    if (userAgent.includes('Chrome/')) return 'Chrome';
    if (userAgent.includes('Safari/') && !userAgent.includes('Chrome/')) return 'Safari';
    if (userAgent.includes('Firefox/')) return 'Firefox';
    return 'Cliente API';
  }
  initials(name: string): string {
    return name.split(' ').slice(0, 2).map((part) => part[0] ?? '').join('').toUpperCase();
  }
  dateTime(value: string): string {
    return new Intl.DateTimeFormat('es-DO', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit'
    }).format(new Date(value));
  }
  private emptyFilters() {
    return {
      search: '',
      action: '',
      actorId: '',
      entityType: '',
      result: '' as '' | 'SUCCESS' | 'DENIED',
      from: '',
      to: '',
      /** Familia de eventos seleccionada desde las tarjetas del resumen. */
      group: '' as AuditGroup,
      /** Revisión abierta. Vacío solo mientras no se sabe cuáles hay. */
      section: '' as AuditSection | '',
      branchId: ''
    };
  }
}
