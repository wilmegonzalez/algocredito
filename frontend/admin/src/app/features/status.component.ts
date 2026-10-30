import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiService } from '../core/api.service';

@Component({
  selector: 'adm-status-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Estado de plataforma</h1><p>Proceso del panel, base administrativa y puente limitado a la base principal. El panel no consulta el API público ni AlgoBack.</p></div>
      <button type="button" class="btn" (click)="load()">Actualizar</button></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (data(); as d) { <section class="card"><pre class="mono">{{ json(d) }}</pre></section> }`
})
export class StatusComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly data = signal<unknown>(null);
  protected readonly error = signal<string | null>(null);
  ngOnInit(): void { void this.load(); }
  json(value: unknown): string { return JSON.stringify(value, null, 2); }
  async load(): Promise<void> {
    try { this.data.set(await this.api.get('/platform/status')); } catch (error) { this.error.set((error as Error).message); }
  }
}
