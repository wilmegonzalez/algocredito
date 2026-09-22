/*
 * Qué se enseña en «Acerca de», decidido fuera del componente.
 *
 * Aquí vive lo único que tiene reglas: qué enlaces aparecen —solo los que
 * están configurados—, cómo se nombra cada documento legal según de quién sea,
 * y qué información se copia para soporte. Es también donde se comprueba que
 * no se cuele nada que no deba salir.
 */

export interface AboutEntry {
  /** Texto visible. */
  label: string;
  /** Una línea de contexto: de quién es el documento, para qué sirve. */
  hint: string;
  /** Destino. `mailto:` para el correo de soporte. */
  href: string;
  /** Nombre del icono en el catálogo de la pantalla. */
  icon: string;
  /** true cuando sale de la aplicación y abre en otra pestaña. */
  external: boolean;
}

export interface TechnicalFact {
  label: string;
  value: string;
}

/**
 * Solo se enlaza lo que existe.
 *
 * Un enlace a una URL sin configurar lleva a ninguna parte y da la impresión de
 * que el producto está roto. Preferimos que la tarjeta salga con menos filas.
 */
export function supportEntries(support: {
  helpCenterUrl?: string;
  contactEmail?: string;
  issueUrl?: string;
}): AboutEntry[] {
  const entradas: AboutEntry[] = [];
  if (support.helpCenterUrl) {
    entradas.push({
      label: 'Centro de ayuda',
      hint: 'Guías y respuestas frecuentes',
      href: support.helpCenterUrl,
      icon: 'LifeBuoy',
      external: true
    });
  }
  if (support.contactEmail) {
    entradas.push({
      label: 'Contactar soporte',
      hint: support.contactEmail,
      href: `mailto:${support.contactEmail}`,
      icon: 'Mail',
      external: false
    });
  }
  if (support.issueUrl) {
    entradas.push({
      label: 'Reportar un problema',
      hint: 'Abre un caso con el equipo técnico',
      href: support.issueUrl,
      icon: 'Bug',
      external: true
    });
  }
  return entradas;
}

/**
 * Los documentos legales, con su procedencia dicha.
 *
 * Privacidad y cookies son documentos corporativos del fabricante: no se
 * duplican por producto, porque dos copias del mismo texto acaban divergiendo y
 * entonces ninguna es la buena. Los términos pueden ser corporativos o propios
 * del producto, y las licencias de terceros son siempre del producto, porque
 * dependen de lo que este compila.
 *
 * La lista es abierta a propósito: añadir un anexo específico del producto es
 * configurar una URL más, no rehacer la pantalla.
 */
export function legalEntries(
  legal: {
    privacyUrl?: string;
    termsUrl?: string;
    cookiesUrl?: string;
    thirdPartyLicensesUrl?: string;
  },
  vendorName: string
): AboutEntry[] {
  const corporativo = vendorName
    ? `Documento corporativo de ${vendorName}`
    : 'Documento corporativo';
  const entradas: AboutEntry[] = [];
  if (legal.privacyUrl) {
    entradas.push({
      label: 'Política de privacidad',
      hint: corporativo,
      href: legal.privacyUrl,
      icon: 'Scale',
      external: true
    });
  }
  if (legal.cookiesUrl) {
    entradas.push({
      label: 'Política de cookies',
      hint: corporativo,
      href: legal.cookiesUrl,
      icon: 'Cookie',
      external: true
    });
  }
  if (legal.termsUrl) {
    entradas.push({
      label: 'Términos de uso',
      hint: 'Condiciones del servicio',
      href: legal.termsUrl,
      icon: 'FileText',
      external: true
    });
  }
  if (legal.thirdPartyLicensesUrl) {
    entradas.push({
      label: 'Licencias de terceros',
      hint: 'Componentes de código abierto que usa el producto',
      href: legal.thirdPartyLicensesUrl,
      icon: 'ScrollText',
      external: true
    });
  }
  return entradas;
}

/** Cómo se llama cada entorno para quien no lo despliega. */
const ENVIRONMENT_LABELS: Record<string, string> = {
  production: 'Producción',
  development: 'Desarrollo',
  test: 'Pruebas'
};

/**
 * La ficha técnica, que es exactamente lo que se le pide a alguien cuando
 * reporta un problema: qué versión usa y contra qué está hablando.
 *
 * Lo que NO va aquí es la parte importante. Nada de sesión, identificadores de
 * usuario, direcciones internas, nombres de servidor, cadenas de conexión ni
 * variables de entorno. El entorno se dice con una palabra —producción o
 * desarrollo— porque eso ayuda a entender un reporte y no describe la
 * infraestructura.
 */
export function technicalFacts(input: {
  appName: string;
  frontendVersion: string;
  runtime?: { apiVersion: string; build: string; environment: string };
}): TechnicalFact[] {
  const runtime = input.runtime;
  const hechos: TechnicalFact[] = [
    { label: `Versión de ${input.appName}`, value: runtime?.apiVersion ?? input.frontendVersion },
    { label: 'Versión del cliente', value: input.frontendVersion }
  ];
  if (runtime) {
    hechos.push({ label: 'Versión del API', value: runtime.apiVersion });
    hechos.push({ label: 'Compilación', value: runtime.build });
    hechos.push({
      label: 'Entorno',
      value: ENVIRONMENT_LABELS[runtime.environment] ?? runtime.environment
    });
  }
  return hechos;
}

/** Las mismas líneas de la ficha, en texto plano para pegar en un correo. */
export function supportReport(facts: readonly TechnicalFact[]): string {
  return facts.map((fact) => `${fact.label}: ${fact.value}`).join('\n');
}
