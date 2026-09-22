/**
 * Formatos de fecha de la aplicación.
 *
 * Había quince variantes repartidas por las plantillas: `dd/MM/yyyy`,
 * `d MMM y`, `short`, `d MMM y, h:mm a`… La misma fecha se leía distinta según
 * la pantalla, y comparar el desembolso de un préstamo con el pago que lo
 * canceló obligaba a traducir mentalmente dos formatos.
 *
 * Se usan con el pipe `date` de Angular, que ya respeta el `LOCALE_ID` es-DO
 * de la aplicación:
 *
 *     {{ loan.disbursementDate | date: DATE.short }}
 *
 * No se define un pipe propio: el de Angular ya hace el trabajo y sustituirlo
 * solo añadiría una capa que mantener.
 */
export const DATE = {
  /** `26/08/2026`. El de las tablas y las columnas estrechas. */
  short: 'dd/MM/yyyy',
  /** `26 ago 2026`. Cuando hay sitio y se lee de un vistazo. */
  medium: 'd MMM y',
  /** `26 de agosto de 2026`. Para textos y confirmaciones. */
  long: 'd \'de\' MMMM \'de\' y',
  /** `26/08/2026, 3:40 p. m.`. Cuando la hora importa. */
  dateTime: 'dd/MM/yyyy, h:mm a',
  /** `26 ago 2026, 3:40 p. m.`. Historial y auditoría. */
  mediumDateTime: 'd MMM y, h:mm a',
  /** `ago 2026`. Series mensuales y cierres de mes. */
  month: 'MMM y',
  /** `3:40 p. m.`. Solo la hora, dentro de un día ya conocido. */
  time: 'h:mm a'
} as const;

/**
 * Zona para fechas que son un día, no un instante.
 *
 * Una fecha de vencimiento llega como `2026-08-26` y el navegador la
 * interpreta a medianoche UTC; en Santo Domingo eso es el día anterior a las
 * ocho de la noche, así que una cuota que vence el 26 se mostraba como el 25.
 * Estas fechas se pintan en UTC, que es como vinieron.
 */
export const CALENDAR_ZONE = 'UTC';
