import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import { UndoService } from './undo.service';

describe('UndoService', () => {
  let undo: UndoService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [UndoService, ToastService] });
    TestBed.inject(SensitiveBrowserStateService).activate({userId:'u1',tenantId:'t1',sessionId:'s1',expiresAt:'2099-01-01T00:00:00Z'});
    undo = TestBed.inject(UndoService);
  });

  afterEach(() => undo.dismiss());

  it('rechaza en caliente una operación financiera', () => {
    expect(() =>
      undo.present({
        // Se fuerza el tipo a propósito: reproduce el error de programación
        // que la lista cerrada debe atrapar.
        operation: 'PAYMENT_REGISTERED' as never,
        subject: 'Recibo 001',
        reverse: () => of(null)
      })
    ).toThrowError(/no admite deshacer/);
    expect(undo.offer()).toBeNull();
  });

  it('ofrece deshacer una operación administrativa', () => {
    undo.present({
      operation: 'CLIENT_ARCHIVED',
      subject: 'Ana Pérez',
      reverse: () => of(null)
    });
    expect(undo.offer()?.text).toBe('Ana Pérez pasó al archivo.');
  });

  it('ejecuta la operación contraria contra la API', async () => {
    let calls = 0;
    let refreshed = false;
    undo.present({
      operation: 'CLIENT_ARCHIVED',
      subject: 'Ana Pérez',
      reverse: () => { calls += 1; return of(null); },
      onUndone: () => { refreshed = true; }
    });
    await undo.run();
    expect(calls).toBe(1);
    expect(refreshed).toBeTrue();
    expect(undo.offer()).toBeNull();
  });

  it('no finge haber deshecho cuando el servidor rechaza', async () => {
    const toast = TestBed.inject(ToastService);
    undo.present({
      operation: 'CLIENT_ARCHIVED',
      subject: 'Ana Pérez',
      reverse: () => throwError(() => new Error('403'))
    });
    await undo.run();
    expect(undo.offer()).toBeNull();
    expect(toast.messages().some((message) => message.kind === 'error'))
      .toBeTrue();
  });

  it('no repite la operación contraria si se pulsa dos veces', async () => {
    let calls = 0;
    undo.present({
      operation: 'CLIENT_ARCHIVED',
      subject: 'Ana Pérez',
      reverse: () => { calls += 1; return of(null); }
    });
    await Promise.all([undo.run(), undo.run()]);
    expect(calls).toBe(1);
  });

  it('no hace nada tras descartar el aviso', async () => {
    let calls = 0;
    undo.present({
      operation: 'CLIENT_ARCHIVED',
      subject: 'Ana Pérez',
      reverse: () => { calls += 1; return of(null); }
    });
    undo.dismiss();
    await undo.run();
    expect(calls).toBe(0);
  });
});
