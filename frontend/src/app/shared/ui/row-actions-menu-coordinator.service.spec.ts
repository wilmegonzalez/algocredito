import { RowActionsMenuCoordinatorService } from './row-actions-menu-coordinator.service';

describe('RowActionsMenuCoordinatorService', () => {
  it('cierra el menú activo antes de abrir otro', () => {
    const coordinator = new RowActionsMenuCoordinatorService();
    let closedFirst = 0;
    let closedSecond = 0;

    coordinator.open('first', () => { closedFirst += 1; });
    coordinator.open('second', () => { closedSecond += 1; });

    expect(closedFirst).toBe(1);
    expect(closedSecond).toBe(0);
  });

  it('no deja que un cierre viejo cierre el menú actual', () => {
    const coordinator = new RowActionsMenuCoordinatorService();
    let closedSecond = 0;

    coordinator.open('first', () => undefined);
    coordinator.open('second', () => { closedSecond += 1; });
    coordinator.close('first');

    coordinator.open('third', () => undefined);
    expect(closedSecond).toBe(1);
  });
});
