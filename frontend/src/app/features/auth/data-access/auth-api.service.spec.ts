import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthApiService } from './auth-api.service';

describe('AuthApiService', () => {
  let api: AuthApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        AuthApiService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    api = TestBed.inject(AuthApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('envía al registro únicamente las propiedades aceptadas por la API', () => {
    const formModel = {
      organizationName: 'WGR Solutions',
      name: 'Wilme Gonzalez',
      username: 'wilmerosario',
      email: 'wilmerosario25@gmail.com',
      password: 'una-clave-segura',
      customerType: 'COMPANY',
      documentType: 'RNC',
      documentNumber: '130862346',
      legalName: 'WGR Solutions SRL',
      identifier: 'campo-exclusivo-del-login',
      setupToken: 'campo-exclusivo-del-bootstrap'
    };

    api.register(formModel).subscribe();

    const request = http.expectOne((candidate) =>
      candidate.url.endsWith('/auth/register')
    );
    expect(request.request.body).toEqual({
      organizationName: formModel.organizationName,
      name: formModel.name,
      username: formModel.username,
      email: formModel.email,
      password: formModel.password,
      customerType: 'COMPANY',
      documentType: 'RNC',
      documentNumber: '130862346',
      legalName: 'WGR Solutions SRL'
    });
    request.flush({});
  });

  it('envía al bootstrap únicamente sus propiedades permitidas', () => {
    const formModel = {
      organizationName: 'No debe viajar',
      name: 'Platform Owner',
      username: 'owner',
      email: 'owner@example.com',
      password: 'una-clave-segura',
      identifier: 'no-debe-viajar',
      setupToken: 'setup-token'
    };

    api.bootstrap(formModel).subscribe();

    const request = http.expectOne((candidate) =>
      candidate.url.endsWith('/auth/bootstrap')
    );
    expect(request.request.body).toEqual({
      name: formModel.name,
      username: formModel.username,
      email: formModel.email,
      password: formModel.password,
      setupToken: formModel.setupToken
    });
    request.flush({});
  });
});
