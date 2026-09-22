import { Component, inject } from '@angular/core';
import { ToastService } from '../../core/toast.service';

@Component({
  selector: 'app-toast-outlet',
  standalone: true,
  template: `
    <div class="toast-stack" aria-live="polite" aria-label="Mensajes del sistema">
      @for (message of toast.messages(); track message.id) {
        <section class="toast {{ message.kind }}"
          [attr.role]="message.kind === 'error' ? 'alert' : 'status'">
          <span class="dot"></span>
          <span>{{ message.text }}</span>
          <button type="button" (click)="toast.dismiss(message.id)"
            [attr.aria-label]="'Cerrar mensaje: ' + message.text">×</button>
        </section>
      }
    </div>
  `,
  styles: [`
    .toast-stack { position: fixed; right: 22px; top: 88px; z-index: 100; display: grid; gap: 10px; width: min(370px, calc(100vw - 32px)); }
    .toast { width: 100%; display: grid; grid-template-columns: 10px 1fr auto; align-items: center; gap: 11px; padding: 14px 15px; border: 1px solid var(--border-accent-border); border-radius: 13px; background: var(--bg-neutral-surface); color: var(--text-neutral-strong); box-shadow: 0 16px 45px rgba(20, 40, 30, .14); text-align: left; font: 650 12px/1.45 var(--font-body); }
    .toast .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--bg-neutral-muted); }
    .toast button { width: 30px; height: 30px; border: 0; border-radius: 8px; background: transparent; color: var(--text-neutral-muted); font-size: 19px; cursor: pointer; }
    .toast button:hover { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    .toast.success { border-color: var(--border-accent-border); }.toast.success .dot { background: var(--bg-accent-muted); }
    .toast.error { border-color: var(--border-danger-border); }.toast.error .dot { background: var(--bg-danger-muted); }
    .toast.info .dot { background: var(--bg-info-muted); }
    @media (max-width: 520px) { .toast-stack { right: 16px; top: 78px; } }
  `]
})
export class ToastOutletComponent {
  readonly toast = inject(ToastService);
}
