export type ProviderCoordinates = {
  latitude: number;
  longitude: number;
};

export type GeocodedAddress = {
  writtenAddress?: string;
  province?: string;
  municipality?: string;
  sector?: string;
};

export interface GeocodingProvider {
  readonly code: string;
  reverseGeocode(coordinates: ProviderCoordinates): Promise<GeocodedAddress | null>;
}

export interface MapProvider {
  readonly code: string;
  publicConfiguration(): Record<string, string | boolean>;
}

class DisabledGeocodingProvider implements GeocodingProvider {
  readonly code = 'NONE';
  async reverseGeocode(): Promise<null> {
    return null;
  }
}

class DisabledMapProvider implements MapProvider {
  readonly code = 'NONE';
  publicConfiguration() {
    return {
      enabled: false,
      message: 'No hay un proveedor de mapas configurado. Las coordenadas no se envían a terceros.'
    };
  }
}

class OpenStreetMapProvider implements MapProvider {
  readonly code = 'OPENSTREETMAP';
  publicConfiguration() {
    return {
      enabled: true,
      provider: this.code,
      externalLinksEnabled: true,
      message: 'El mapa solo recibe la coordenada cuando el usuario pulsa “Abrir mapa externo”.'
    };
  }
}

export function geocodingProviderFor(_code: string): GeocodingProvider {
  // Proveedores externos requieren revisión de privacidad y credenciales del
  // entorno. NONE evita enviar coordenadas fuera de la aplicación por defecto.
  return new DisabledGeocodingProvider();
}

export function mapProviderFor(code: string): MapProvider {
  return code === 'OPENSTREETMAP'
    ? new OpenStreetMapProvider()
    : new DisabledMapProvider();
}
