import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { AppComponent } from './app.component';
import { BrandService } from './core/brand.service';

describe('AppComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  // El nombre ya no está escrito en el componente: lo resuelve BrandService a
  // partir de la configuración del servidor, para que renombrar la aplicación
  // no obligue a recompilar el frontend.
  it('toma el título del servicio de marca', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const brand = TestBed.inject(BrandService);
    expect(app.title()).toEqual(brand.appName());
  });
});
