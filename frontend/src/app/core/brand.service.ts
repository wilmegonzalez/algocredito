import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

/**
 * El nombre de la aplicación, tal como lo verá quien la use.
 *
 * Este cliente se compila una vez y no lee variables de entorno en el
 * navegador, así que el nombre no puede estar en el bundle: cambiar la marca
 * obligaría a recompilar y publicar de nuevo. Se pide al servidor, que lo saca
 * de su propia configuración, y así el mismo bundle sirve para instalaciones
 * con nombres distintos.
 *
 * El valor por defecto es la marca actual. Si la petición falla —red caída,
 * backend de una versión previa que no devuelve el campo— la interfaz sigue
 * mostrando algo razonable en vez de un hueco.
 */
/** Lo que el servidor cuenta de sí mismo para la pantalla «Acerca de». */
export interface PlatformAbout {
  vendor: { name: string; url?: string };
  support: { helpCenterUrl?: string; contactEmail?: string; issueUrl?: string };
  legal: {
    privacyUrl?: string;
    termsUrl?: string;
    cookiesUrl?: string;
    thirdPartyLicensesUrl?: string;
  };
  runtime: { apiVersion: string; build: string; environment: string };
}

@Injectable({ providedIn: 'root' })
export class BrandService {
  private readonly http = inject(HttpClient);
  private readonly name = signal('AlgoCredito');
  /*
   * La misma respuesta que trae el nombre trae quién desarrolla el producto,
   * dónde se pide ayuda y dónde están los documentos legales. Se guarda aquí en
   * vez de pedirla otra vez: es una sola llamada, ya se hace al arrancar, y la
   * pantalla «Acerca de» abre con los datos puestos.
   */
  private readonly about = signal<PlatformAbout | null>(null);

  /** Nombre visible. Es una señal para que la interfaz se repinte al cargarlo. */
  readonly appName = this.name.asReadonly();
  readonly platformAbout = this.about.asReadonly();

  /**
   * El mismo nombre en minúsculas y sin acentos ni espacios, para componer
   * nombres de archivo descargables. Nunca queda vacío: si el nombre fuera
   * todo símbolos, se cae al valor por defecto.
   */
  readonly fileSlug = computed(() => {
    const limpio = this.name()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return limpio || 'app';
  });

  /**
   * Se llama una vez al arrancar. No lanza: un fallo aquí no puede impedir que
   * la aplicación se abra, porque el nombre es lo menos importante que hay.
   */
  async load(): Promise<void> {
    try {
      const config = await firstValueFrom(
        this.http.get<{ appName?: string; about?: PlatformAbout }>(
          '/api/platform/config'
        )
      );
      if (config?.about) this.about.set(config.about);
      const received = (config?.appName ?? '').trim();
      if (received) {
        this.name.set(received);
        // El título de la pestaña también: es lo primero que se ve y lo que
        // queda en el historial y en los marcadores.
        document.title = received;
      }
    } catch {
      // Se queda el valor por defecto, a propósito y en silencio.
    }
  }
}
