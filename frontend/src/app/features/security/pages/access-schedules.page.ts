import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize, forkJoin, type Subscription } from 'rxjs';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  LucideCalendarClock as CalendarClock,
  LucideCheck as Check,
  LucideClock3 as Clock3,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucidePower as Power,
  LucideSearch as Search,
  LucideShieldCheck as ShieldCheck,
  LucideSparkles as Sparkles,
  LucideX as X
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import type { AccessSchedule, AccessScheduleException, TeamMember } from '../models/security.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { SecurityApiService } from '../data-access/security-api.service';
import {
  createAccessScheduleExceptionForm,
  createAccessScheduleForm,
  createEmptyAccessScheduleExceptionForm,
  createEmptyAccessScheduleForm
} from '../domain/access-schedules-page.factories';
import {
  ACCESS_SCHEDULE_WEEK_DAYS,
  accessScheduleDaysLabel,
  accessScheduleMemberInitials
} from '../domain/access-schedules-page.labels';
import {
  accessScheduleApiErrorMessage,
  accessScheduleAssignmentId,
  accessScheduleById,
  accessScheduleExceptionPayload,
  accessScheduleExceptionsAfterSave,
  accessSchedulePayload,
  activeAccessSchedules,
  toggleAccessScheduleDay
} from '../domain/access-schedules-page.mappers';
import type {
  AccessScheduleExceptionForm,
  AccessScheduleForm
} from '../domain/access-schedules-page.types';
import {
  accessScheduleExceptionFormRequirement,
  accessScheduleFormRequirement,
  canAssignAccessSchedule,
  canManageAccessScheduleExceptions
} from '../domain/access-schedules-page.validators';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [PaginationBarComponent, AppDatePipe, PageHeaderComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './access-schedules.page.html',
  styleUrl: './access-schedules.page.scss'
})
export class AccessSchedulesPage implements OnInit, OnDestroy {
  private readonly securityApi = inject(SecurityApiService);
  readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { CalendarClock, Check, Clock3, Pencil, Plus, Power, Search, ShieldCheck, Sparkles, X };
  readonly weekDays = ACCESS_SCHEDULE_WEEK_DAYS;
  schedules: AccessSchedule[] = [];
  /** Página vigente de la asignación por usuario; se busca y pagina en el servidor. */
  members: TeamMember[] = [];
  readonly memberPageSize = 25;
  memberPage = 1;
  memberTotal = 0;
  memberSearch = '';
  membersLoading = false;
  membersError = '';
  private membersRequest?: Subscription;
  private memberSearchTimer?: ReturnType<typeof setTimeout>;
  loading = true;
  loadError = '';
  showScheduleModal = false;
  editingSchedule: AccessSchedule | null = null;
  savingSchedule = false;
  scheduleError = '';
  scheduleModel: AccessScheduleForm = createEmptyAccessScheduleForm();
  exceptionMember: TeamMember | null = null;
  exceptions: AccessScheduleException[] = [];
  editingException: AccessScheduleException | null = null;
  loadingExceptions = false;
  savingException = false;
  exceptionError = '';
  exceptionModel: AccessScheduleExceptionForm =
    createEmptyAccessScheduleExceptionForm();

  ngOnInit(): void { this.load(); }
  get canManage(): boolean { return this.session.hasPermission('team.manage'); }
  get isOwner(): boolean { return this.session.session()?.isTenantOwner === true; }
  get timezone(): string { return this.session.session()?.organization?.timezone ?? 'zona horaria de la empresa'; }
  get activeSchedules(): AccessSchedule[] {
    return activeAccessSchedules(this.schedules);
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.membersRequest?.unsubscribe();
    forkJoin({
      schedules: this.securityApi.accessSchedules(),
      members: this.membersQuery()
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: ({ schedules, members }) => {
        this.schedules = schedules;
        this.members = members.items;
        this.memberTotal = members.total;
      },
      error: (error) => {
        this.loadError = accessScheduleApiErrorMessage(
          error,
          'No pudimos cargar los horarios.'
        );
      }
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.memberSearchTimer);
    this.membersRequest?.unsubscribe();
  }

  get memberTotalPages(): number { return Math.max(1, Math.ceil(this.memberTotal / this.memberPageSize)); }

  private membersQuery() {
    return this.securityApi.teamPage({
      page: this.memberPage, pageSize: this.memberPageSize, search: this.memberSearch, filter: ''
    });
  }

  onMemberSearch(value: string): void {
    this.memberSearch = value.slice(0, 120);
    clearTimeout(this.memberSearchTimer);
    this.memberSearchTimer = setTimeout(() => { this.memberPage = 1; this.loadMembers(); }, 300);
  }

  setMemberPage(page: number): void {
    if (page < 1 || page > this.memberTotalPages || page === this.memberPage) return;
    this.memberPage = page;
    this.loadMembers();
  }

  /** Cada consulta cancela la anterior: una respuesta tardía no pinta otra búsqueda. */
  loadMembers(): void {
    clearTimeout(this.memberSearchTimer);
    this.membersRequest?.unsubscribe();
    this.membersLoading = true;
    this.membersError = '';
    this.cdr.markForCheck();
    this.membersRequest = this.membersQuery().pipe(finalize(() => {
      this.membersLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: page => {
        this.members = page.items;
        this.memberTotal = page.total;
        if (!page.items.length && page.total > 0 && this.memberPage > 1) {
          this.memberPage = this.memberTotalPages;
          this.loadMembers();
        }
      },
      error: error => {
        this.membersError = accessScheduleApiErrorMessage(error, 'No pudimos cargar los usuarios.');
      }
    });
  }

  openSchedule(schedule?: AccessSchedule): void {
    if (!this.canManage) return;
    this.editingSchedule = schedule ?? null;
    this.scheduleModel = schedule
      ? createAccessScheduleForm(schedule)
      : createEmptyAccessScheduleForm();
    this.scheduleError = '';
    this.showScheduleModal = true;
  }

  closeSchedule(): void {
    if (this.savingSchedule) return;
    this.showScheduleModal = false;
    this.editingSchedule = null;
    this.scheduleError = '';
  }

  saveSchedule(form: NgForm): void {
    if (form.invalid || this.savingSchedule) {
      form.control.markAllAsTouched();
      return;
    }
    const requirement = accessScheduleFormRequirement(this.scheduleModel);
    if (requirement) {
      this.scheduleError = requirement;
      return;
    }
    const body = accessSchedulePayload(this.scheduleModel);
    const request = this.editingSchedule
      ? this.securityApi.updateAccessSchedule(this.editingSchedule.id, body)
      : this.securityApi.createAccessSchedule(body);
    this.savingSchedule = true;
    this.scheduleError = '';
    request.pipe(finalize(() => {
      this.savingSchedule = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.showScheduleModal = false;
        this.editingSchedule = null;
        this.scheduleError = '';
        this.toast.success('Horario guardado. Los usuarios asociados usarán la nueva configuración.');
        this.load();
      },
      error: (error) => {
        this.scheduleError = accessScheduleApiErrorMessage(
          error,
          'No pudimos guardar el horario.'
        );
      }
    });
  }

  async makeDefault(schedule: AccessSchedule): Promise<void> {
    const confirmed = await this.confirmation.ask({
      title: 'Cambiar horario predeterminado',
      message: `${schedule.name} se utilizará para quienes no tengan una asignación específica.`,
      confirmLabel: 'Usar por defecto'
    });
    if (!confirmed) return;
    this.securityApi.setDefaultAccessSchedule(schedule.id).subscribe({
      next: () => {
        this.toast.success('Horario predeterminado actualizado.');
        this.load();
      },
      error: (error) => this.toast.error(accessScheduleApiErrorMessage(
        error,
        'No pudimos cambiar el horario.'
      ))
    });
  }

  async deactivateSchedule(schedule: AccessSchedule): Promise<void> {
    const confirmed = await this.confirmation.ask({
      title: 'Desactivar horario',
      message: `Los usuarios asignados a ${schedule.name} pasarán a usar el horario predeterminado.`,
      confirmLabel: 'Desactivar',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.securityApi.deactivateAccessSchedule(schedule.id).subscribe({
      next: () => {
        this.toast.success('Horario desactivado sin eliminar su historial.');
        this.load();
      },
      error: (error) => this.toast.error(accessScheduleApiErrorMessage(
        error,
        'No pudimos desactivar el horario.'
      ))
    });
  }

  async activateSchedule(schedule: AccessSchedule): Promise<void> {
    const confirmed = await this.confirmation.ask({
      title: 'Reactivar horario',
      message: `${schedule.name} volverá a aplicarse a sus usuarios asociados.`,
      confirmLabel: 'Reactivar'
    });
    if (!confirmed) return;
    this.securityApi.activateAccessSchedule(schedule.id).subscribe({
      next: () => {
        this.toast.success('Horario reactivado.');
        this.load();
      },
      error: (error) => this.toast.error(accessScheduleApiErrorMessage(
        error,
        'No pudimos reactivar el horario.'
      ))
    });
  }

  async assignSchedule(
    member: TeamMember,
    value: string,
    select: HTMLSelectElement
  ): Promise<void> {
    const previous = member.accessScheduleId ?? '';
    const schedule = accessScheduleById(this.schedules, value);
    const confirmed = await this.confirmation.ask({
      title: 'Cambiar horario del usuario',
      message: `${member.name} utilizará ${schedule?.name ?? 'el horario predeterminado'}.`,
      confirmLabel: 'Cambiar horario'
    });
    if (!confirmed) {
      select.value = previous;
      return;
    }
    this.securityApi.assignMemberAccessSchedule(
      member.id,
      accessScheduleAssignmentId(value)
    ).subscribe({
      next: (result) => {
        member.accessScheduleId = result.accessScheduleId;
        member.accessScheduleName = result.accessScheduleName;
        this.toast.success('Horario del usuario actualizado.');
        this.load();
      },
      error: (error) => {
        select.value = previous;
        this.toast.error(accessScheduleApiErrorMessage(
          error,
          'No pudimos asignar el horario.'
        ));
      }
    });
  }

  async changeBypass(member: TeamMember, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = !enabled;
    const confirmed = await this.confirmation.ask({
      title: enabled ? 'Permitir acceso fuera de horario' : 'Restringir al horario asignado',
      message: enabled
        ? `${member.name} podrá entrar fuera de su horario hasta que se retire esta excepción.`
        : `${member.name} volverá a respetar su horario efectivo.`,
      detail: 'Este permiso solo omite el horario; no agrega permisos operativos.',
      confirmLabel: enabled ? 'Permitir acceso' : 'Aplicar horario',
      tone: enabled ? 'danger' : 'primary'
    });
    if (!confirmed) return;
    this.securityApi.setMemberScheduleBypass(member.id, enabled).subscribe({
      next: () => {
        member.bypassScheduleRestrictions = enabled;
        input.checked = enabled;
        this.toast.success('Bypass de horario actualizado.');
      },
      error: (error) => {
        input.checked = member.bypassScheduleRestrictions;
        this.toast.error(accessScheduleApiErrorMessage(
          error,
          'No pudimos actualizar la excepción de horario.'
        ));
      }
    });
  }

  async changeScheduleAuthority(member: TeamMember): Promise<void> {
    const reserve = !member.ownerManagedSchedule;
    const action = reserve ? 'Reservar horario al propietario' : 'Retirar reserva de horario';
    if (!await this.confirmation.ask({
      title: action,
      message: reserve
        ? 'Solo el propietario podrá modificar el horario de este usuario.'
        : 'Se retirará la reserva y se aplicará el horario asignado.',
      confirmLabel: action
    })) return;
    this.securityApi.setMemberScheduleBypass(member.id, false, reserve).subscribe({
      next: result => {
        member.ownerManagedSchedule = result.ownerManagedSchedule;
        member.bypassScheduleRestrictions = result.bypassScheduleRestrictions;
        this.toast.success('Política de horario actualizada.');
      },
      error: error => this.toast.error(accessScheduleApiErrorMessage(error, 'No pudimos actualizar la política de horario.'))
    });
  }

  canManageExceptions(member: TeamMember): boolean {
    return canManageAccessScheduleExceptions(
      member,
      this.canManage,
      this.isOwner,
      this.session.session()?.membershipId
    );
  }

  canAssignSchedule(member: TeamMember): boolean {
    return canAssignAccessSchedule(member, this.canManage, this.isOwner);
  }

  openExceptions(member: TeamMember): void {
    if (!this.canManageExceptions(member)) return;
    this.exceptionMember = member;
    this.exceptions = [];
    this.resetExceptionForm();
    this.loadingExceptions = true;
    this.securityApi.scheduleExceptions(member.id).pipe(finalize(() => {
      this.loadingExceptions = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (items) => this.exceptions = items,
      error: (error) => {
        this.exceptionError = accessScheduleApiErrorMessage(
          error,
          'No pudimos cargar las excepciones.'
        );
      }
    });
  }

  closeExceptions(): void {
    if (this.savingException) return;
    this.exceptionMember = null;
    this.exceptions = [];
    this.resetExceptionForm();
  }

  editException(item: AccessScheduleException): void {
    this.editingException = item;
    this.exceptionModel = createAccessScheduleExceptionForm(item);
    this.exceptionError = '';
  }

  resetExceptionForm(): void {
    this.editingException = null;
    this.exceptionModel = createEmptyAccessScheduleExceptionForm();
    this.exceptionError = '';
  }

  saveException(form: NgForm): void {
    if (!this.exceptionMember || form.invalid || this.savingException) {
      form.control.markAllAsTouched();
      return;
    }
    const requirement = accessScheduleExceptionFormRequirement(
      this.exceptionModel
    );
    if (requirement) {
      this.exceptionError = requirement;
      return;
    }
    const memberId = this.exceptionMember.id;
    const body = accessScheduleExceptionPayload(this.exceptionModel);
    const request = this.editingException
      ? this.securityApi.updateScheduleException(memberId, this.editingException.id, body)
      : this.securityApi.createScheduleException(memberId, body);
    this.savingException = true;
    this.exceptionError = '';
    request.pipe(finalize(() => {
      this.savingException = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (saved) => {
        this.exceptions = accessScheduleExceptionsAfterSave(
          this.exceptions,
          saved,
          Boolean(this.editingException)
        );
        this.resetExceptionForm();
        this.toast.success('Excepción temporal guardada.');
      },
      error: (error) => {
        this.exceptionError = accessScheduleApiErrorMessage(
          error,
          'No pudimos guardar la excepción.'
        );
      }
    });
  }

  async deactivateException(item: AccessScheduleException): Promise<void> {
    if (!this.exceptionMember) return;
    const confirmed = await this.confirmation.ask({
      title: 'Desactivar excepción',
      message: `${item.name} dejará de aplicarse y el usuario volverá a su horario general.`,
      confirmLabel: 'Desactivar',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.securityApi.deactivateScheduleException(this.exceptionMember.id, item.id).subscribe({
      next: () => {
        item.isActive = false;
        this.toast.success('Excepción desactivada.');
      },
      error: (error) => this.toast.error(accessScheduleApiErrorMessage(
        error,
        'No pudimos desactivar la excepción.'
      ))
    });
  }

  toggleDay(target: number[], day: number, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const next = toggleAccessScheduleDay(target, day, checked);
    target.splice(0, target.length, ...next);
  }

  daysLabel(days: number[]): string {
    return accessScheduleDaysLabel(days);
  }

  initials(name: string): string {
    return accessScheduleMemberInitials(name);
  }

  backdrop(event: MouseEvent): void {
    if (!(event.target as HTMLElement).classList.contains('modal-backdrop')) return;
    this.closeSchedule();
    this.closeExceptions();
  }
}
