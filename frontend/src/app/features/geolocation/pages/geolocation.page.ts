import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideLayoutGrid as LayoutGrid,
  LucideRows3 as Rows3,
  LucideMapPinned as MapPinned,
  LucideRefreshCcw as RefreshCcw,
  LucideSettings2 as Settings2,
  LucideShieldCheck as ShieldCheck,
  LucideX as X
} from '@lucide/angular';
import { finalize, forkJoin } from 'rxjs';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { GeolocationViewerComponent } from '../components/geolocation-viewer.component';
import type {
  GeolocationRecord,
  GeolocationRecordsResponse,
  GeolocationSettings,
  GeolocationStatus
} from '../models/geolocation.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { GeolocationApiService } from '../data-access/geolocation-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [EmptyStateComponent, AppDatePipe, PageHeaderComponent, 
    CommonModule,
    FormsModule,
    RouterLink,
    IconComponent,
    PaginationBarComponent,
    GeolocationViewerComponent
  ],
  templateUrl: './geolocation.page.html',
  styleUrl: './geolocation.page.scss'
})
export class GeolocationPage implements OnInit {
  private readonly geolocationApi = inject(GeolocationApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = {
    MapPinned, RefreshCcw, Settings2, ShieldCheck, X, LayoutGrid, Rows3
  };
  /*
   * Dos formas de ver los registros. La ficha lleva el visor del mapa y ocupa
   * media pantalla: para repasar veinte capturas seguidas —qué se capturó,
   * de quién y cuándo— la lista compacta responde sin desplazarse.
   */
  readonly listViews: { value: 'CARDS' | 'COMPACT'; label: string; hint: string }[] = [
    { value: 'CARDS', label: 'Fichas', hint: 'Ver cada captura con su visor de mapa' },
    { value: 'COMPACT', label: 'Lista', hint: 'Ver las capturas en lista compacta' }
  ];
  readonly viewIcons: Record<'CARDS' | 'COMPACT', typeof LayoutGrid | typeof Rows3> = {
    CARDS: LayoutGrid, COMPACT: Rows3
  };
  listView: 'CARDS' | 'COMPACT' = 'CARDS';

  setListView(view: 'CARDS' | 'COMPACT'): void {
    if (view === this.listView) return;
    this.listView = view;
    try {
      localStorage.setItem('algocredito.geolocation.view', view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  private leerVista(): 'CARDS' | 'COMPACT' {
    try {
      return localStorage.getItem('algocredito.geolocation.view') === 'COMPACT'
        ? 'COMPACT'
        : 'CARDS';
    } catch {
      return 'CARDS';
    }
  }

  settings: GeolocationSettings | null = null;
  response: GeolocationRecordsResponse | null = null;
  loading = true;
  saving = false;
  error = '';
  page = 1;
  filters = this.emptyFilters();
  appliedFilters = this.emptyFilters();
  reviewTarget: GeolocationRecord | null = null;
  reviewStatus: GeolocationStatus = 'VERIFIED_IN_PERSON';
  reviewNotes = '';

  get canManage(): boolean {
    return this.session.hasPermission('geolocation.manage');
  }
  get canVerify(): boolean {
    return this.session.hasPermission('geolocation.verify');
  }

  ngOnInit(): void {
    this.listView = this.leerVista();
    this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      settings: this.geolocationApi.geolocationSettings(),
      records: this.geolocationApi.geolocationRecords({
        ...this.appliedFilters,
        page: this.page,
        limit: 25,
        currentOnly: true
      })
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: ({ settings, records }) => {
        this.settings = settings;
        this.response = records;
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar las ubicaciones.');
      }
    });
  }

  saveSettings(form: NgForm): void {
    if (!this.settings || !this.canManage || form.invalid || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    const {
      isEnabled,
      purpose,
      retentionDays,
      warnAccuracyMeters,
      rejectAccuracyMeters,
      requireConsent,
      mapProvider,
      geocodingProvider
    } = this.settings;
    this.geolocationApi.updateGeolocationSettings({
      isEnabled,
      purpose,
      retentionDays,
      warnAccuracyMeters,
      rejectAccuracyMeters,
      requireConsent,
      mapProvider,
      geocodingProvider
    }).pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Configuración de geolocalización actualizada.');
        this.load();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos guardar la configuración.');
      }
    });
  }

  applyFilters(): void {
    this.appliedFilters = { ...this.filters };
    this.page = 1;
    this.load();
  }

  clearFilters(): void {
    this.filters = this.emptyFilters();
    this.appliedFilters = this.emptyFilters();
    this.page = 1;
    this.load();
  }

  go(page: number): void {
    this.page = page;
    this.load();
  }

  openReview(record: GeolocationRecord): void {
    this.reviewTarget = record;
    this.reviewStatus = 'VERIFIED_IN_PERSON';
    this.reviewNotes = '';
  }

  saveReview(form: NgForm): void {
    if (!this.reviewTarget || form.invalid || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.geolocationApi.verifyGeolocation(
      this.reviewTarget.id,
      this.reviewStatus,
      this.reviewNotes
    ).pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Revisión de ubicación registrada.');
        this.reviewTarget = null;
        this.load();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos guardar la revisión.');
      }
    });
  }

  coordinate(value: number | null): string {
    return value == null ? 'Restringida' : value.toFixed(4);
  }

  geographicLabel(record: GeolocationRecord): string {
    return [record.sector, record.municipality, record.province]
      .filter(Boolean)
      .join(', ') || 'Sin dirección escrita';
  }

  locationLabel(value: string): string {
    return ({
      PRIMARY_ADDRESS: 'Dirección principal',
      WORK_ADDRESS: 'Dirección laboral',
      GUARANTEE: 'Garantía',
      VEHICLE: 'Vehículo',
      COLLECTION_VISIT: 'Visita de cobranza',
      DOCUMENT_DELIVERY: 'Entrega de documentos',
      IN_PERSON_VERIFICATION: 'Verificación presencial'
    } as Record<string, string>)[value] ?? value;
  }

  statusLabel(value: string): string {
    return ({
      RECORDED_BY_USER: 'Registrada por usuario',
      CAPTURED_DURING_VISIT: 'Capturada durante visita',
      PENDING_VERIFICATION: 'Pendiente de verificación',
      VERIFIED_IN_PERSON: 'Verificada presencialmente',
      INCONSISTENT: 'Inconsistente',
      REQUIRES_REVIEW: 'Requiere revisión'
    } as Record<string, string>)[value] ?? value;
  }

  riskLabels(flags: string[]): string {
    return flags.map((flag) => flag === 'LOW_ACCURACY'
      ? 'Precisión limitada'
      : flag === 'EXTREME_MOVEMENT'
        ? 'Cambio de ubicación extremo; requiere revisión'
        : flag === 'CAPTURE_TIME_NORMALIZED'
          ? 'Fecha normalizada por el servidor'
          : flag
    ).join(' · ');
  }

  private emptyFilters() {
    return {
      locationType: '',
      verificationStatus: '',
      province: '',
      municipality: '',
      sector: ''
    };
  }
}
