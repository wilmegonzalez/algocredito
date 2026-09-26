import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function activeRelease(): string {
  const configured = process.env.APP_RELEASE ?? process.env.APP_RELEASE;
  if (configured?.match(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)) {
    return configured;
  }
  /*
   * El manifiesto vive dentro del release de backend (backend/releases/<id>/
   * .release.json, con cwd en ese directorio). El layout anterior lo tenía en
   * la release compuesta, un nivel más arriba: se sigue leyendo ahí si no lo
   * hay dentro.
   */
  for (const candidate of ['.release.json', '../.release.json']) {
    try {
      const manifest = JSON.parse(
        readFileSync(path.resolve(process.cwd(), candidate), 'utf8')
      ) as { version?: unknown };
      return typeof manifest.version === 'string'
        && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(manifest.version)
        ? manifest.version
        : 'unknown';
    } catch {
      // siguiente candidato
    }
  }
  {
    /*
     * Sin manifiesto de release —desarrollo, o una copia del código sin
     * desplegar— vale la versión del propio paquete. Devolver un literal fijo
     * hacía que la pantalla «Acerca de» y los reportes de soporte dijeran
     * «1.0.0» para cualquier versión, que es peor que no decir nada.
     */
    try {
      const paquete = JSON.parse(
        readFileSync(
          path.resolve(fileURLToPath(new URL('../../../package.json', import.meta.url))),
          'utf8'
        )
      ) as { version?: unknown };
      return typeof paquete.version === 'string' ? paquete.version : 'unknown';
    } catch {
      return 'unknown';
    }
  }
}

export const APPLICATION_VERSION = activeRelease();
