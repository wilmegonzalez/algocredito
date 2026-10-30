import { Injectable, signal } from '@angular/core';

type Theme = 'system' | 'light' | 'dark';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.read());

  cycle(): void {
    const next: Theme = this.theme() === 'system' ? 'light' : this.theme() === 'light' ? 'dark' : 'system';
    this.apply(next);
  }

  apply(theme: Theme): void {
    this.theme.set(theme);
    if (theme === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('adm-theme', theme); } catch { /* almacenamiento no disponible */ }
  }

  private read(): Theme {
    try {
      const stored = localStorage.getItem('adm-theme');
      if (stored === 'light' || stored === 'dark') { document.documentElement.setAttribute('data-theme', stored); return stored; }
    } catch { /* sin almacenamiento */ }
    return 'system';
  }
}
