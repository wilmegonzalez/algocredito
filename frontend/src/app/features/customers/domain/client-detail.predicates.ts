import type { Branch } from '../../organization/models/organization.models';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type {
  GeolocationRecord,
  GeolocationType
} from '../../geolocation/models/geolocation.models';
import {
  normalizeClientDetailReason,
  normalizeClientLocationName
} from './client-detail.normalizers';

export function isMatchingCurrentClientLocation(
  location: GeolocationRecord,
  locationType: GeolocationType,
  normalizedLocationName: string
): boolean {
  return location.isCurrent
    && location.locationType === locationType
    && location.locationLabel.toLocaleLowerCase('es')
      === normalizedLocationName;
}

export function currentClientLocation(
  locations: readonly GeolocationRecord[],
  locationType: GeolocationType,
  locationName: string
): GeolocationRecord | undefined {
  const normalizedName = normalizeClientLocationName(locationName);
  return locations.find((location) => isMatchingCurrentClientLocation(
    location,
    locationType,
    normalizedName
  ));
}

export function clientBranchTransferRequirement(
  branchId: string,
  reason: string
): string {
  if (!branchId) return 'Selecciona la nueva sucursal responsable.';
  return normalizeClientDetailReason(reason).length < REASON_MIN_LENGTH
    ? `Indica un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`
    : '';
}

export function selectedClientBranch(
  branches: readonly Branch[],
  branchId: string
): Branch | undefined {
  return branches.find((branch) => branch.id === branchId);
}

export function clientLocationCorrectionRequirement(
  currentLocation: GeolocationRecord | undefined,
  correctionReason: string
): string {
  return currentLocation
    && normalizeClientDetailReason(correctionReason).length < REASON_MIN_LENGTH
    ? 'Indica el motivo de la corrección.'
    : '';
}
