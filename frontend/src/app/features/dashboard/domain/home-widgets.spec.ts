import {
  HOME_WIDGETS, moveHomeWidget, parseStoredLayout, resolveHomeLayout,
  serializeHomeLayout, toggleHomeWidget
} from './home-widgets';

describe('bloques del inicio', () => {
  it('cada función tiene pendientes y acciones fijos', () => {
    for (const code of ['CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER', 'GENERAL'] as const) {
      const locked = HOME_WIDGETS[code].filter((widget) => widget.locked).map((widget) => widget.id);
      expect(locked).toContain('pending');
      expect(locked).toContain('actions');
    }
  });

  it('sin preferencia guardada, el catálogo manda', () => {
    const layout = resolveHomeLayout('CASHIER', null);
    expect(layout.map((widget) => widget.id)).toEqual(['pending', 'cash-status', 'actions', 'activity']);
    expect(layout.every((widget) => widget.locked)).toBeTrue();
    expect(layout.every((widget) => !widget.hidden)).toBeTrue();
  });

  it('respeta el orden y lo oculto de los secundarios, y descarta lo que ya no existe', () => {
    const layout = resolveHomeLayout('GENERAL', {
      order: ['trend', 'widget-que-ya-no-existe', 'metrics'],
      hidden: ['trend', 'pending']
    });
    const ids = layout.map((widget) => widget.id);
    // Los fijos siempre delante, en su orden.
    expect(ids.slice(0, 2)).toEqual(['pending', 'actions']);
    // Después el orden guardado y, al final, los nuevos que no estaban guardados.
    expect(ids.slice(2)).toEqual(['trend', 'metrics', 'due', 'recent-loans']);
    expect(layout.find((widget) => widget.id === 'trend')?.hidden).toBeTrue();
    // Un fijo nunca queda oculto aunque lo diga lo guardado.
    expect(layout.find((widget) => widget.id === 'pending')?.hidden).toBeFalse();
  });

  it('un fijo no se oculta ni se mueve; un secundario sí', () => {
    const layout = resolveHomeLayout('BUSINESS_OFFICER', null);
    expect(toggleHomeWidget(layout, 'portfolio').find((w) => w.id === 'portfolio')?.hidden).toBeFalse();
    expect(toggleHomeWidget(layout, 'tasks').find((w) => w.id === 'tasks')?.hidden).toBeTrue();

    const moved = moveHomeWidget(layout, 'tasks', -1);
    expect(moved.map((w) => w.id)).toEqual(['pending', 'portfolio', 'actions', 'tasks', 'promises']);
    // No se cuela por delante de un fijo.
    expect(moveHomeWidget(moved, 'tasks', -1)).toBe(moved);
    expect(moveHomeWidget(layout, 'portfolio', 1)).toBe(layout);
  });

  it('lo que se guarda solo describe secundarios y sobrevive a basura', () => {
    const layout = toggleHomeWidget(resolveHomeLayout('CASH_OFFICER', null), 'counters');
    expect(serializeHomeLayout(layout)).toEqual({ order: ['custody', 'counters'], hidden: ['counters'] });
    expect(parseStoredLayout('{no es json')).toBeNull();
    expect(parseStoredLayout(JSON.stringify({ order: 'x', hidden: [1, 'custody'] }))).toEqual({ order: [], hidden: ['custody'] });
  });
});
