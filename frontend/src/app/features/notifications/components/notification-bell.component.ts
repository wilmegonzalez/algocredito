import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  ViewChild,
  inject
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  LucideBell as Bell,
  LucideCheckCheck as CheckCheck,
  LucideExternalLink as ExternalLink,
  LucideSettings2 as Settings2
} from '@lucide/angular';
import { Subscription, finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { NotificationStateService } from '../application/notification-state.service';
import { NotificationsApiService } from '../data-access/notifications-api.service';
import type { AppNotification } from '../models/notifications.models';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

@Component({
  selector: 'app-notification-bell',
  standalone: true,
  imports: [AppDatePipe, CommonModule, RouterLink, IconComponent],
  templateUrl: './notification-bell.component.html',
  styleUrl: './notification-bell.component.scss'
})
export class NotificationBellComponent {
  private readonly notificationsApi = inject(NotificationsApiService);
  private readonly state = inject(NotificationStateService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = { Bell, CheckCheck, ExternalLink, Settings2 };
  open = false;
  loading = false;
  hasComplianceTasks = false;
  hasCollateralTasks = false;
  items: AppNotification[] = [];
  private request?: Subscription;

  @ViewChild('picker') private picker?: ElementRef<HTMLElement>;

  /** Lo que pide acción: el número del icono. */
  get actionCount(): number {
    return this.state.actionCount();
  }

  get unreadCount(): number {
    return this.state.unreadCount();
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

  toggle(): void {
    this.open = !this.open;
    // Abrir y cerrar rápido no deja que una respuesta vieja pinte la lista.
    this.request?.unsubscribe();
    if (!this.open) return;
    this.loading = true;
    this.hasComplianceTasks = false;
    this.hasCollateralTasks = false;
    this.request = this.notificationsApi.notifications(1, 8).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.items = response.items;
        this.hasComplianceTasks = response.hasComplianceTasks === true;
        this.hasCollateralTasks = response.hasCollateralTasks === true;
        this.state.setFromServer(response.unreadCount, response.actionCount);
      },
      error: () => this.toast.error('No pudimos cargar las notificaciones.')
    });
  }

  select(item: AppNotification): void {
    this.notificationsApi.openNotification(item.id).subscribe({
      next: (response) => {
        if (!item.readAt) {
          item.readAt = new Date().toISOString();
          this.state.markOneRead(true, item.category === 'ACTION');
        }
        this.open = false;
        void this.router.navigateByUrl(response.url);
      },
      error: (error) => {
        // El servidor ya la marcó leída si existía; el contador se recalcula
        // allí en lugar de suponer cuál de los dos cambió.
        item.readAt ||= new Date().toISOString();
        this.state.refreshNow();
        this.cdr.detectChanges();
        this.toast.error(apiErrorMessage(error, 'El recurso ya no está disponible.'));
      }
    });
  }

  markAllRead(): void {
    this.notificationsApi.markAllNotificationsRead().subscribe({
      next: () => {
        const readAt = new Date().toISOString();
        this.items.forEach((item) => item.readAt ||= readAt);
        this.state.markAllRead();
        this.cdr.detectChanges();
      },
      error: () => this.toast.error('No pudimos actualizar las notificaciones.')
    });
  }
}
