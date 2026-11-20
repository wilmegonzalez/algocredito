import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { EMPTY, Subject, Subscription, catchError, exhaustMap, filter, fromEvent, merge, throttleTime, timer } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { OperationsApiService } from '../data-access/operations-api.service';

/**
 * Contador global de «Mis tareas».
 *
 * Cuenta solo lo que pide acción (lo informativo no suma). Se actualiza al
 * entrar, al volver a la pestaña, al recuperar la conexión y al cambiar de
 * pantalla, con un mínimo de un minuto entre consultas para no convertir
 * cada clic en una petición.
 */
@Injectable({ providedIn: 'root' })
export class TasksBadgeService {
  private readonly operationsApi = inject(OperationsApiService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly actionableState = signal(0);
  private readonly urgentState = signal(0);
  private subscription?: Subscription;
  private readonly manual = new Subject<void>();
  private identity = '';

  readonly actionable = this.actionableState.asReadonly();
  readonly urgent = this.urgentState.asReadonly();

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.stop();
      this.manual.complete();
    });
    effect(() => {
      const current = this.session.session();
      const identity = current && this.session.hasPermission('dashboard.view')
        ? `${current.organization.id}:${current.user.id}`
        : '';
      if (identity !== this.identity) this.restart(identity);
    });
  }

  /**
   * Tras resolver algo: consulta ya, sin esperar el mínimo de un minuto que
   * protege a la navegación. Una consulta en curso no se duplica.
   */
  refreshNow(): void {
    this.manual.next();
  }

  /** Tras completar o resolver algo desde la propia pantalla. */
  set(actionable: number, urgent: number): void {
    this.actionableState.set(Math.max(0, actionable));
    this.urgentState.set(Math.max(0, urgent));
  }

  private restart(identity: string): void {
    this.stop();
    this.identity = identity;
    this.actionableState.set(0);
    this.urgentState.set(0);
    if (!identity) return;
    const navigation = this.router.events.pipe(filter((event) => event instanceof NavigationEnd));
    const triggers = merge(
      timer(0, 5 * 60_000),
      navigation,
      fromEvent(document, 'visibilitychange'),
      fromEvent(window, 'online')
    ).pipe(
      filter(() => document.visibilityState === 'visible'),
      throttleTime(60_000, undefined, { leading: true, trailing: false })
    );
    this.subscription = merge(triggers, this.manual).pipe(
      exhaustMap(() => this.operationsApi.tasksSummary().pipe(catchError(() => EMPTY)))
    ).subscribe((summary) => this.set(summary.actionable, summary.urgent));
  }

  private stop(): void {
    this.subscription?.unsubscribe();
    this.subscription = undefined;
  }
}
