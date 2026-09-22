import { Injectable, signal } from '@angular/core';

export type ThemePreference = 'light' | 'dark' | 'system';

const CLAVE = 'algocredito.theme';

/**
 * Tema claro u oscuro, con «como el sistema» como opción de pleno derecho.
 *
 * Son tres estados, no dos. Quien no elige nada sigue al sistema operativo y
 * cambia con él al anochecer; quien elige, manda siempre. Guardar solo
 * «claro/oscuro» obligaría a decidir por esa persona en la primera visita.
 *
 * La preferencia vive en `localStorage` y es de este navegador: no viaja al
 * servidor ni se comparte entre dispositivos, porque depende de la pantalla
 * que se tenga delante, no de la cuenta.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly consulta = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

  readonly preference = signal<ThemePreference>('system');
  /** El tema realmente pintado, ya resuelto «system». */
  readonly resolved = signal<'light' | 'dark'>('light');

  initialize(): void {
    this.preference.set(this.leerGuardada());
    this.aplicar();
    /*
     * Si la preferencia es «como el sistema», hay que reaccionar cuando el
     * sistema cambie. Sin esto la pantalla se queda en el tema que hubiera
     * al cargar y solo se corrige al recargar.
     */
    this.consulta?.addEventListener('change', () => {
      if (this.preference() === 'system') this.aplicar();
    });
  }

  set(preferencia: ThemePreference): void {
    this.preference.set(preferencia);
    try {
      if (preferencia === 'system') localStorage.removeItem(CLAVE);
      else localStorage.setItem(CLAVE, preferencia);
    } catch {
      // Ventana privada o almacenamiento bloqueado: el tema vale para esta
      // sesión y no se recuerda. Preferible a no dejar cambiarlo.
    }
    this.aplicar();
  }

  /** Alterna entre claro y oscuro tomando como punto de partida lo que se ve. */
  toggle(): void {
    this.set(this.resolved() === 'dark' ? 'light' : 'dark');
  }

  private leerGuardada(): ThemePreference {
    try {
      const valor = localStorage.getItem(CLAVE);
      return valor === 'light' || valor === 'dark' ? valor : 'system';
    } catch {
      return 'system';
    }
  }

  private aplicar(): void {
    if (typeof document === 'undefined') return;
    const preferencia = this.preference();
    const efectivo = preferencia === 'system'
      ? (this.consulta?.matches ? 'dark' : 'light')
      : preferencia;
    this.resolved.set(efectivo);
    const raiz = document.documentElement;
    // Sin elección explícita no se marca nada: así la hoja de estilos puede
    // seguir usando `prefers-color-scheme` sin que este atributo la tape.
    if (preferencia === 'system') raiz.removeAttribute('data-theme');
    else raiz.setAttribute('data-theme', preferencia);
  }
}
