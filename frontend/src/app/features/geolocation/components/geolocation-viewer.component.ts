import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import {
  LucideCopy as Copy,
  LucideExternalLink as ExternalLink,
  LucideMapPin as MapPin
} from '@lucide/angular';
import type { GeolocationRecord } from '../models/geolocation.models';
import { IconComponent } from '../../../shared/ui/icon.component';

type MapConfiguration = {
  enabled: boolean;
  provider?: string;
  externalLinksEnabled?: boolean;
  message?: string;
};

@Component({
  selector: 'app-geolocation-viewer',
  standalone: true,
  imports: [CommonModule, IconComponent],
  templateUrl: './geolocation-viewer.component.html',
  styleUrl: './geolocation-viewer.component.scss'
})
export class GeolocationViewerComponent {
  readonly icons = { Copy, ExternalLink, MapPin };
  @Input({ required: true }) record!: GeolocationRecord;
  @Input() map: MapConfiguration | null | undefined;
  copied = false;

  get hasCoordinates(): boolean {
    return this.record.latitude != null && this.record.longitude != null;
  }
  get coordinates(): string {
    if (!this.hasCoordinates) return 'Coordenadas restringidas';
    return `${this.record.latitude!.toFixed(6)}, ${this.record.longitude!.toFixed(6)}`;
  }
  get address(): string {
    return this.record.writtenAddress
      || [this.record.sector, this.record.municipality, this.record.province]
        .filter(Boolean).join(', ')
      || 'Sin dirección escrita';
  }
  get canOpenExternalMap(): boolean {
    return this.hasCoordinates
      && this.map?.enabled === true
      && this.map.externalLinksEnabled === true
      && this.map.provider === 'OPENSTREETMAP';
  }
  get externalMapUrl(): string {
    if (!this.hasCoordinates) return '';
    const latitude = this.record.latitude!.toFixed(6);
    const longitude = this.record.longitude!.toFixed(6);
    return `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=18/${latitude}/${longitude}`;
  }

  async copyCoordinates(): Promise<void> {
    if (!this.hasCoordinates || !navigator.clipboard) return;
    await navigator.clipboard.writeText(this.coordinates);
    this.copied = true;
    window.setTimeout(() => this.copied = false, 1800);
  }
}
