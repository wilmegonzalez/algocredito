import {
  calendarDateLabel,
  monthLabel,
  monthlyPeriod,
  shiftCalendarDate
} from './calendar-date';

describe('calendar-date', () => {
  it('calcula meses calendario sin desplazamientos UTC', () => {
    expect(monthlyPeriod('2027-02')).toEqual({
      startsOn: '2027-02-01',
      endsOn: '2027-02-28'
    });
    expect(monthlyPeriod('2028-02')).toEqual({
      startsOn: '2028-02-01',
      endsOn: '2028-02-29'
    });
    expect(monthlyPeriod('2026-04').endsOn).toBe('2026-04-30');
    expect(monthlyPeriod('2026-07').endsOn).toBe('2026-07-31');
  });

  it('presenta meses y fechas en español', () => {
    expect(monthLabel('2026-07')).toBe('Julio de 2026');
    expect(calendarDateLabel('2026-07-31')).toBe('31 de julio de 2026');
  });

  it('rechaza valores de mes ambiguos', () => {
    expect(monthlyPeriod('07/2026')).toEqual({ startsOn: '', endsOn: '' });
  });

  it('desplaza fechas civiles sin pasar por la zona horaria del navegador', () => {
    expect(shiftCalendarDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftCalendarDate('2026-09-22', -30)).toBe('2026-08-23');
    expect(shiftCalendarDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftCalendarDate('22/09/2026', 1)).toBe('22/09/2026');
  });
});
