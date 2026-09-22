import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { GeolocationApiService } from '../data-access/geolocation-api.service';
import { GeolocationCaptureComponent } from './geolocation-capture.component';
import type { GeolocationSettings } from '../models/geolocation.models';

describe('GeolocationCaptureComponent', () => {
  const settings: GeolocationSettings = {
    isEnabled: true,
    purpose: 'Apoyar una verificación presencial autorizada.',
    retentionDays: 365,
    warnAccuracyMeters: 100,
    rejectAccuracyMeters: 1000,
    requireConsent: true,
    mapProvider: 'NONE',
    geocodingProvider: 'NONE',
    map: { enabled: false },
    updatedAt: '2026-07-30T12:00:00-04:00'
  };

  function configure(currentSettings = settings) {
    TestBed.configureTestingModule({
      imports: [GeolocationCaptureComponent],
      providers: [{
        provide: GeolocationApiService,
        useValue: { geolocationSettings: () => of(currentSettings) }
      }]
    });
  }

  it('only captures after an explicit action and emits accuracy and consent', () => {
    const getCurrentPosition = jasmine.createSpy('getCurrentPosition')
      .and.callFake((success: PositionCallback) => success({
        coords: {
          latitude: 18.4861,
          longitude: -69.9312,
          accuracy: 25,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({})
        },
        timestamp: Date.now(),
        toJSON: () => ({})
      } as GeolocationPosition));
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition }
    });
    configure();
    const fixture = TestBed.createComponent(GeolocationCaptureComponent);
    const emitted = jasmine.createSpy('captured');
    fixture.componentInstance.captured.subscribe(emitted);
    fixture.detectChanges();

    expect(getCurrentPosition).not.toHaveBeenCalled();
    fixture.componentInstance.consentObtained = true;
    fixture.componentInstance.consentBasis = 'Consentimiento verbal';
    fixture.componentInstance.capture();

    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(emitted).toHaveBeenCalledWith(jasmine.objectContaining({
      source: 'BROWSER_GEOLOCATION',
      accuracyMeters: 25,
      consentObtained: true
    }));
  });

  it('keeps capture unavailable while the tenant policy is disabled', () => {
    const getCurrentPosition = jasmine.createSpy('getCurrentPosition');
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition }
    });
    configure({ ...settings, isEnabled: false });
    const fixture = TestBed.createComponent(GeolocationCaptureComponent);
    fixture.detectChanges();
    fixture.componentInstance.capture();

    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent)
      .toContain('Geolocalización deshabilitada por la empresa');
  });
});
