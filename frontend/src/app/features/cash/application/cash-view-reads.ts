import { DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { defer, EMPTY, Subject, takeUntil, type MonoTypeOperatorFunction } from 'rxjs';

/** Read requests owned by the current Caja view. Writes keep their existing lifecycle. */
export class CashViewReads {
  private readonly destroyRef = inject(DestroyRef);
  private readonly leave = new Subject<void>();

  untilExit<T>(): MonoTypeOperatorFunction<T> {
    return source => defer(() => this.destroyRef.destroyed
      ? EMPTY
      : source.pipe(takeUntil(this.leave), takeUntilDestroyed(this.destroyRef)));
  }

  cancel(): void {
    this.leave.next();
  }
}
