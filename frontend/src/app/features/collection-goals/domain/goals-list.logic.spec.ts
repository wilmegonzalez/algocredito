import {
  GOAL_LIST_VIEWS,
  GOAL_PACE_LABELS,
  goalPace,
  goalProgressPercent,
  readGoalListView
} from './goals-list.logic';

describe('listado de metas de cobro', () => {
  it('vuelve a fichas cuando lo guardado no es una vista', () => {
    expect(readGoalListView('TABLE')).toBe('TABLE');
    expect(readGoalListView('GALERIA')).toBe('CARDS');
    expect(readGoalListView(null)).toBe('CARDS');
    expect(GOAL_LIST_VIEWS.map((view) => view.value))
      .toEqual(['CARDS', 'TABLE', 'COMPACT']);
  });

  it('redondea el avance y nunca lo enseña negativo', () => {
    expect(goalProgressPercent(41.6)).toBe(42);
    expect(goalProgressPercent(-3)).toBe(0);
    // Sin dato no se inventa un avance.
    expect(goalProgressPercent(undefined)).toBe(0);
  });

  /*
   * El porcentaje solo no dice si una meta va bien: 40 % a mitad de mes es
   * normal, y 40 % el día 28 es un problema.
   */
  it('compara el avance con el tiempo transcurrido', () => {
    expect(goalPace(60, 15, 30)).toBe('AHEAD');
    expect(goalPace(50, 15, 30)).toBe('ON_TRACK');
    expect(goalPace(40, 28, 30)).toBe('BEHIND');
    // Sin días no se juzga el ritmo en vez de suponerlo.
    expect(goalPace(40, undefined, 30)).toBe('UNKNOWN');
    expect(goalPace(40, 15, undefined)).toBe('UNKNOWN');
    expect(GOAL_PACE_LABELS.BEHIND).toBe('Atrasada');
  });
});
