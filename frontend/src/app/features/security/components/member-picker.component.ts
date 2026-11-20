import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, forwardRef, inject, Input, OnDestroy, OnInit
} from '@angular/core';
import { FormsModule, NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import type { Subscription } from 'rxjs';
import { SecurityApiService, type TeamRosterFilter } from '../data-access/security-api.service';
import type { TeamMember } from '../models/security.models';

/**
 * Elegir a una persona sin descargar el censo completo.
 *
 * Los selectores de Caja y Cartera listaban a todas las personas de la
 * empresa: con miles de empleados eso era el censo entero, con los cálculos
 * de cada fila, cada vez que se abría un diálogo. Aquí se pide una página de
 * 25 al servidor y se busca por nombre, usuario o correo. El valor es el
 * `userId`, igual que el `<select>` anterior, así que formularios, `required`
 * y el backend no cambian.
 */
@Component({
  selector: 'app-member-picker',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MemberPickerComponent), multi: true }],
  template: `
    <div class="member-picker">
      <input type="search" maxlength="120" autocomplete="off"
        [attr.aria-label]="'Buscar ' + label.toLowerCase()"
        placeholder="Buscar por nombre, usuario o correo…"
        [ngModel]="search" [ngModelOptions]="{ standalone: true }"
        (ngModelChange)="onSearch($event)" [disabled]="disabled">
      <select [attr.aria-label]="label" [attr.name]="name"
        [ngModel]="value" [ngModelOptions]="{ standalone: true }"
        (ngModelChange)="choose($event)" (blur)="touched()" [disabled]="disabled">
        <option value="">{{ placeholder }}</option>
        @if (value && !selectedInPage) {
          <option [value]="value">{{ selectedName || 'Persona seleccionada' }}</option>
        }
        @for (member of items; track member.userId) {
          <option [value]="member.userId">{{ member.name }}@if (showRole) { · {{ member.roleName }}}</option>
        }
      </select>
      <div class="picker-foot">
        <small role="status" aria-live="polite">{{ status }}</small>
        @if (totalPages > 1) {
          <span class="picker-pages">
            <button type="button" class="button ghost" [disabled]="loading || page <= 1"
              (click)="go(page - 1)" [attr.aria-label]="'Personas anteriores de ' + label.toLowerCase()">Anteriores</button>
            <button type="button" class="button ghost" [disabled]="loading || page >= totalPages"
              (click)="go(page + 1)" [attr.aria-label]="'Más personas de ' + label.toLowerCase()">Más</button>
          </span>
        }
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .member-picker { display: grid; gap: 6px; }
    .member-picker input, .member-picker select { width: 100%; min-width: 0; }
    .picker-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
    .picker-foot small { color: var(--text-neutral-muted); font-size: 12px; }
    .picker-pages { display: inline-flex; gap: 4px; }
    .picker-pages .button { min-height: 32px; padding: 0 10px; font-size: 12px; }
    @media (max-width: 640px) { .picker-pages .button { min-height: 44px; } }
  `]
})
export class MemberPickerComponent implements ControlValueAccessor, OnInit, OnDestroy {
  private readonly api = inject(SecurityApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() label = 'Persona';
  @Input() name = 'member';
  @Input() placeholder = 'Selecciona una persona';
  @Input() showRole = true;
  /** Por omisión solo personas activas: a una inactiva no se le asigna nada. */
  @Input() filter: TeamRosterFilter = 'ACTIVE';

  readonly pageSize = 25;
  value = '';
  selectedName = '';
  search = '';
  items: TeamMember[] = [];
  page = 1;
  total = 0;
  loading = false;
  error = '';
  disabled = false;

  private request?: Subscription;
  private nameRequest?: Subscription;
  private timer?: ReturnType<typeof setTimeout>;
  private onChange: (value: string) => void = () => {};
  private onTouched: () => void = () => {};

  get totalPages(): number { return Math.max(1, Math.ceil(this.total / this.pageSize)); }
  get selectedInPage(): boolean { return this.items.some(member => member.userId === this.value); }
  get status(): string {
    if (this.error) return this.error;
    if (this.loading) return 'Buscando personas…';
    if (!this.total) return this.search.trim() ? 'Nadie coincide con la búsqueda.' : 'No hay personas disponibles.';
    const from = (this.page - 1) * this.pageSize + 1;
    return `${from}–${from + this.items.length - 1} de ${this.total}`;
  }

  ngOnInit(): void { this.load(); }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    this.request?.unsubscribe();
    this.nameRequest?.unsubscribe();
  }

  writeValue(value: string | null): void {
    this.value = value ?? '';
    this.resolveName();
    this.cdr.markForCheck();
  }
  registerOnChange(fn: (value: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(disabled: boolean): void { this.disabled = disabled; this.cdr.markForCheck(); }

  onSearch(value: string): void {
    this.search = value.slice(0, 120);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.page = 1; this.load(); }, 300);
  }

  go(page: number): void {
    if (page < 1 || page > this.totalPages) return;
    this.page = page;
    this.load();
  }

  choose(value: string): void {
    this.value = value ?? '';
    this.selectedName = this.items.find(member => member.userId === this.value)?.name ?? '';
    this.onChange(this.value);
  }

  touched(): void { this.onTouched(); }

  /** Cada consulta cancela la anterior: una respuesta tardía no pinta otra búsqueda. */
  private load(): void {
    clearTimeout(this.timer);
    this.request?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();
    this.request = this.api.teamPage({
      page: this.page, pageSize: this.pageSize, search: this.search, filter: this.filter
    }).subscribe({
      next: result => {
        this.items = result.items;
        this.total = result.total;
        this.loading = false;
        const listed = this.items.find(member => member.userId === this.value);
        if (listed) this.selectedName = listed.name;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.error = 'No pudimos cargar las personas.';
        this.cdr.markForCheck();
      }
    });
  }

  /** Un valor que no está en la página (formulario recuperado) conserva su nombre. */
  private resolveName(): void {
    this.nameRequest?.unsubscribe();
    if (!this.value) { this.selectedName = ''; return; }
    const listed = this.items.find(member => member.userId === this.value);
    if (listed) { this.selectedName = listed.name; return; }
    const requested = this.value;
    this.nameRequest = this.api.memberByUserId(requested).subscribe({
      next: ([member]) => {
        if (this.value === requested && member) { this.selectedName = member.name; this.cdr.markForCheck(); }
      },
      error: () => {}
    });
  }
}
