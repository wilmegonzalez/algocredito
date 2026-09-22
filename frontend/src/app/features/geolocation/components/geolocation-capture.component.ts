import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  OnInit,
  Output
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideCrosshair as Crosshair,
  LucideMapPin as MapPin,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { finalize } from 'rxjs';
import type { GeolocationCaptureDraft, GeolocationSettings, GeolocationType } from '../models/geolocation.models';
import { IconComponent } from '../../../shared/ui/icon.component';
import { GeolocationApiService } from '../data-access/geolocation-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

@Component({
  selector: 'app-geolocation-capture',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './geolocation-capture.component.html',
  styleUrl: './geolocation-capture.component.scss'
})
export class GeolocationCaptureComponent implements OnInit {
  private readonly geolocationApi = inject(GeolocationApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { Crosshair, MapPin, ShieldCheck };

  @Input() locationType: GeolocationType = 'PRIMARY_ADDRESS';
  @Input() locationName = '';
  @Input() label = 'Ubicación';
  @Input() writtenAddress = '';
  @Input() province = '';
  @Input() municipality = '';
  @Input() sector = '';
  @Input() observations = '';
  @Input() compact = false;
  @Input() disabled = false;
  @Output() captured = new EventEmitter<GeolocationCaptureDraft>();

  settings: GeolocationSettings | null = null;
  loadingSettings = true;
  capturing = false;
  consentObtained = false;
  consentBasis = '';
  supported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  error = '';
  warning = '';
  draft: GeolocationCaptureDraft | null = null;

  ngOnInit(): void {
    this.geolocationApi.geolocationSettings().pipe(finalize(() => {
      this.loadingSettings = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (settings) => this.settings = settings,
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos consultar la política de ubicación.');
      }
    });
  }

  capture(): void {
    if (
      !this.supported
      || !this.settings?.isEnabled
      || this.capturing
      || this.disabled
    ) return;
    this.capturing = true;
    this.error = '';
    this.warning = '';
    navigator.geolocation.getCurrentPosition(
      (position) => {
        this.capturing = false;
        const accuracy = position.coords.accuracy;
        const browserNow = Date.now();
        const reportedTimestamp = Number(position.timestamp);
        const usableTimestamp = Number.isFinite(reportedTimestamp)
          && reportedTimestamp <= browserNow + 5 * 60 * 1000
          && browserNow - reportedTimestamp <= 24 * 60 * 60 * 1000
          ? reportedTimestamp
          : browserNow;
        if (accuracy > this.settings!.rejectAccuracyMeters) {
          this.error = `Precisión insuficiente (${Math.round(accuracy)} m). Intenta nuevamente con mejor señal.`;
          this.cdr.detectChanges();
          return;
        }
        if (accuracy > this.settings!.warnAccuracyMeters) {
          this.warning = `Precisión limitada (${Math.round(accuracy)} m). El backend marcará esta captura para revisión.`;
        }
        this.draft = {
          locationType: this.locationType,
          locationLabel: this.locationName.trim().replace(/\s+/g, ' ')
            || this.defaultLocationName(),
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyMeters: accuracy,
          capturedAt: new Date(usableTimestamp).toISOString(),
          source: 'BROWSER_GEOLOCATION',
          writtenAddress: this.writtenAddress.trim() || undefined,
          province: this.province.trim() || undefined,
          municipality: this.municipality.trim() || undefined,
          sector: this.sector.trim() || undefined,
          consentObtained: this.consentObtained,
          consentBasis: this.consentBasis.trim() || undefined,
          observations: this.observations.trim() || undefined,
          evidenceIds: [],
          offlineId: crypto.randomUUID()
        };
        this.captured.emit(this.draft);
        this.cdr.detectChanges();
      },
      (error) => {
        this.capturing = false;
        this.error = error.code === error.PERMISSION_DENIED
          ? 'Permiso de ubicación rechazado. Puedes continuar sin capturarla.'
          : error.code === error.TIMEOUT
            ? 'La captura tardó demasiado. Intenta nuevamente.'
            : 'No fue posible obtener la ubicación del dispositivo.';
        this.cdr.detectChanges();
      },
      {
        enableHighAccuracy: true,
        timeout: 15_000,
        maximumAge: 0
      }
    );
  }

  private defaultLocationName(): string {
    return ({
      PRIMARY_ADDRESS: 'Casa',
      WORK_ADDRESS: 'Trabajo',
      GUARANTEE: 'Garantía',
      VEHICLE: 'Vehículo',
      COLLECTION_VISIT: 'Visita de cobranza',
      DOCUMENT_DELIVERY: 'Entrega de documentos',
      IN_PERSON_VERIFICATION: 'Verificación presencial'
    } as Record<GeolocationType, string>)[this.locationType];
  }
}
