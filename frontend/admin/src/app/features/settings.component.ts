import { FriendlyPipe, label } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiService } from '../core/api.service';

interface Settings { deploymentMode: string; bind: string; allowedCidrs: string[]; trustedProxy: string | null; note: string;
  session: Record<string, number>; loginLockout: Record<string, number>; trials: { maxExtensionDays: number; maxGrants: number; authority: string };
  cookie: Record<string, unknown>; mail: string; requestPolicy: Record<string, { request: string[]; approve: string[]; execute: string[] }> }

@Component({
  selector: 'adm-settings',
  imports: [FriendlyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Configuración</h1><p>Solo lectura. La configuración vive en el archivo de entorno del servicio.</p></div></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (s(); as v) {
      <p class="notice">{{ v.note }}</p>
      <section class="grid grid-2" style="margin-top:16px">
        <div class="card"><h2>Red</h2><dl class="kv"><dt>Modo</dt><dd>{{ v.deploymentMode | friendly }}</dd><dt>Escucha</dt><dd>{{ v.bind }}</dd>
          <dt>Redes permitidas</dt><dd>{{ v.allowedCidrs.join(', ') }}</dd><dt>Proxy de confianza</dt><dd>{{ v.trustedProxy ?? 'Ninguno' }}</dd></dl></div>
        <div class="card"><h2>Sesión</h2><dl class="kv"><dt>Inactividad</dt><dd>{{ v.session['idleMinutes'] }} min</dd><dt>Duración máxima</dt><dd>{{ v.session['absoluteHours'] }} h</dd>
          <dt>Reautenticación</dt><dd>{{ v.session['reauthMinutes'] }} min</dd><dt>Bloqueo</dt><dd>{{ v.loginLockout['maxFailures'] }} intentos / {{ v.loginLockout['lockMinutes'] }} min</dd></dl></div>
        <div class="card"><h2>Períodos de prueba</h2><dl class="kv"><dt>Extensión máxima</dt><dd>{{ v.trials.maxExtensionDays }} días</dd><dt>Pruebas por empresa</dt><dd>{{ v.trials.maxGrants }}</dd></dl>
          <p class="muted">{{ v.trials.authority }}</p></div>
        <div class="card"><h2>Segregación de funciones</h2><div class="table-wrap"><table><thead><tr><th>Tipo</th><th>Solicita</th><th>Aprueba</th><th>Ejecuta</th></tr></thead><tbody>
          @for (e of policy(v); track e[0]) { <tr><td>{{ e[0] | friendly }}</td><td>{{ roleNames(e[1].request) }}</td><td>{{ roleNames(e[1].approve) }}</td><td>{{ roleNames(e[1].execute) }}</td></tr> }
        </tbody></table></div></div>
      </section>
    }`
})
export class SettingsComponent implements OnInit {
  protected roleNames(values: string[]): string { return values.map(label).join(' · '); }
  private readonly api = inject(ApiService);
  protected readonly s = signal<Settings | null>(null);
  protected readonly error = signal<string | null>(null);
  ngOnInit(): void { this.api.get<Settings>('/settings').then((value) => this.s.set(value), (error) => this.error.set((error as Error).message)); }
  policy(v: Settings) { return Object.entries(v.requestPolicy); }
}
