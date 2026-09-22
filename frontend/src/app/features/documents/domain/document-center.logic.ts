import type {
  DocumentCenterItem,
  DocumentSignatureStatus
} from '../models/document-center.models';

/**
 * A quién pertenece el documento, en una sola línea.
 *
 * La lista mezcla documentos de cliente, de préstamo y de empleado. Sin esta
 * columna no se distingue el contrato de Juan del de Pedro, que es la primera
 * pregunta de cualquiera que abre esta pantalla.
 */
export function documentOwnerLabel(item: DocumentCenterItem): string {
  const partes = [
    item.clientName,
    item.loanNumber ? `Préstamo ${item.loanNumber}` : null,
    item.employeeName
  ].filter((parte): parte is string => Boolean(parte && parte.trim()));
  return partes.length ? partes.join(' · ') : 'Sin titular asociado';
}

/**
 * Tamaño legible.
 *
 * Se usan múltiplos de 1024 porque es lo que muestra el sistema operativo
 * cuando el archivo ya está descargado, y ver dos cifras distintas para el
 * mismo archivo hace dudar de si se bajó completo.
 */
export function documentSizeLabel(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const unidades = ['B', 'KB', 'MB', 'GB'];
  let valor = bytes;
  let indice = 0;
  while (valor >= 1024 && indice < unidades.length - 1) {
    valor /= 1024;
    indice += 1;
  }
  const decimales = indice === 0 || valor >= 100 ? 0 : 1;
  return `${valor.toFixed(decimales)} ${unidades[indice]}`;
}

/**
 * Nombre con el que se guarda el archivo.
 *
 * El backend da el nombre original, que a veces es `escaneo.pdf` para todo el
 * mundo. Se antepone el titular para que una carpeta de descargas con veinte
 * documentos siga siendo legible, y se limpia lo que ningún sistema de
 * archivos acepta.
 */
export function documentFileName(item: DocumentCenterItem): string {
  const punto = item.originalName.lastIndexOf('.');
  const extension = punto > 0 ? item.originalName.slice(punto) : '';
  const base = punto > 0 ? item.originalName.slice(0, punto) : item.originalName;
  const titular = item.clientName ?? item.employeeName ?? '';
  const bruto = titular ? `${titular} - ${base}` : base;
  const limpio = bruto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${limpio || 'documento'}${extension}`;
}

/**
 * Si un documento pendiente ya pasó su plazo.
 *
 * El backend ya devuelve `EXPIRED` cuando toca —es él quien manda, porque
 * conoce la fecha operativa de la empresa y el navegador no—. Esto solo sirve
 * para avisar de que **falta poco**, que es información distinta.
 */
export function daysUntilSignatureDue(
  item: DocumentCenterItem,
  today: string
): number | null {
  if (item.status !== 'PENDING_SIGNATURE' || !item.signatureDueOn) return null;
  const limite = Date.parse(`${item.signatureDueOn}T00:00:00Z`);
  const hoy = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(limite) || !Number.isFinite(hoy)) return null;
  return Math.round((limite - hoy) / 86_400_000);
}

/** Tono del distintivo de estado, para que se lea sin tener que leerlo. */
export function signatureTone(
  status: DocumentSignatureStatus
): 'neutral' | 'warning' | 'success' | 'danger' {
  switch (status) {
    case 'SIGNED': return 'success';
    case 'PENDING_SIGNATURE': return 'warning';
    case 'REJECTED':
    case 'EXPIRED': return 'danger';
    default: return 'neutral';
  }
}

/**
 * Si el navegador puede entregar este archivo al menú de compartir del
 * sistema.
 *
 * Compartir de verdad manda **el archivo**, no un enlace: las rutas del centro
 * de documentos exigen sesión, así que un enlace compartido no le serviría a
 * nadie más y daría la falsa impresión de haberlo enviado. Cuando el navegador
 * no lo admite —casi todo el escritorio— la pantalla ofrece descargar, que es
 * lo que la persona iba a hacer después de todas formas.
 */
export function canShareFile(
  navegador: Pick<Navigator, 'canShare' | 'share'> | undefined,
  archivo: File
): boolean {
  if (!navegador?.share || typeof navegador.canShare !== 'function') return false;
  try {
    return navegador.canShare({ files: [archivo] });
  } catch {
    return false;
  }
}
