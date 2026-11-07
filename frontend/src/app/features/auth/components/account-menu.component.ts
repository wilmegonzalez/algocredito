import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnInit,
  ViewChild,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import {
  LucideChevronDown as ChevronDown,
  LucideLogOut as LogOut,
  LucideUserRound as UserRound
} from '@lucide/angular';
import { finalize } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { DpopService } from '../../../core/dpop.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { accessRoleLabel, initials } from '../../../shared/utils/person';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../data-access/auth-api.service';
import type { OrganizationOption } from '../models/auth.models';

@Component({
  selector: 'app-account-menu',
  standalone: true,
  imports: [RouterLink, IconComponent],
  templateUrl: './account-menu.component.html',
  styleUrl: './account-menu.component.scss'
})
export class AccountMenuComponent implements OnInit {
  readonly session = inject(SessionService);
  private readonly authApi = inject(AuthApiService);
  private readonly branchStore = inject(BranchSelectionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly dpop = inject(DpopService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = { ChevronDown, LogOut, UserRound };
  open = false;
  switchingTenant = false;
  loggingOut = false;
  organizations: OrganizationOption[] = [];
  /** La lista de empresas no se pudo leer: se dice en el menú y se vuelve a pedir al abrirlo. */
  organizationsUnavailable = false;

  @ViewChild('picker') private picker?: ElementRef<HTMLElement>;

  ngOnInit(): void {
    this.loadOrganizations();
  }

  /**
   * Lista de empresas para cambiar de una a otra (2H-09). Antes no tenía manejador de error: si el navegador
   * abortaba la petición (WebKit lo hace al cambiar de documento) quedaba un error sin manejar en la consola.
   * Se cancela con el componente y un fallo real se informa dentro del menú, sin bloquear nada.
   */
  loadOrganizations(): void {
    if (!this.session.session()?.deployment?.organizationSelectionEnabled) return;
    this.authApi.organizations().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (organizations) => { this.organizations = organizations; this.organizationsUnavailable = false; },
      error: () => { this.organizationsUnavailable = true; }
    });
  }

  toggle(): void {
    this.open = !this.open;
    if (this.open && this.organizationsUnavailable) this.loadOrganizations();
  }

  get userInitials(): string {
    return initials(this.session.session()?.user?.name ?? 'U');
  }

  get organizationInitial(): string {
    return (this.session.session()?.organization?.name ?? 'P')
      .slice(0, 1)
      .toUpperCase();
  }

  get roleLabel(): string {
    return this.session.session()?.roleName ?? '';
  }

  @HostListener('document:click', ['$event'])
  closeOnOutsideClick(event: MouseEvent): void {
    const target = event.target;
    if (
      this.open
      && target instanceof Node
      && !this.picker?.nativeElement.contains(target)
    ) {
      this.open = false;
    }
  }

  @HostListener('document:keydown.escape')
  closeOnEscape(): void {
    this.open = false;
  }

  roleName(role: string): string {
    return accessRoleLabel(role);
  }

  switchTenant(organization: OrganizationOption): void {
    if (
      this.switchingTenant
      || organization.id === this.session.session()?.organization?.id
    ) return;
    this.open = false;
    this.branchStore.clearSelection();
    this.switchingTenant = true;
    this.authApi.switchOrganization(organization.id).subscribe({
      next: (session) => {
        if ('requiresMfa' in session) {
          this.session.clear();
          this.session.setPendingMfaChallenge(session);
          this.switchingTenant = false;
          void this.router.navigate(['/acceso']);
          return;
        }
        this.session.save(session);
        this.toast.success(`Ahora trabajas en ${organization.name}.`);
        // Navegar cancelaría la escritura pendiente y el documento nuevo renovaría con el nonce anterior.
        void this.dpop.setNonce(session.dpopNonce)
          .catch(() => undefined)
          .finally(() => this.enterOrganizationHome());
      },
      error: (error) => {
        this.switchingTenant = false;
        this.toast.error(apiErrorMessage(error, 'No pudimos cambiar de empresa.'));
      }
    });
  }

  /** Carga un documento nuevo: nada de la empresa anterior queda en memoria. */
  protected enterOrganizationHome(): void {
    window.location.assign('/inicio');
  }

  async logout(): Promise<void> {
    if (this.loggingOut) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Cerrar sesión?',
      message: 'Cerrarás la sesión en este dispositivo.',
      detail: 'Los cambios guardados permanecerán en tu cuenta.',
      confirmLabel: 'Cerrar sesión',
      cancelLabel: 'Seguir trabajando',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.session.clearSensitiveData();
    this.loggingOut = true;
    this.authApi.logout().pipe(
      finalize(() => {
        this.session.clear();
        void this.dpop.removeKey();
        this.loggingOut = false;
        void this.router.navigate(['/acceso']);
      })
    ).subscribe({ error: () => undefined });
  }
}
