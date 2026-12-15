import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { Subject, of } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SecurityApiService, type PermissionAuditResult } from '../data-access/security-api.service';
import { PermissionAuditComponent } from './permission-audit.component';

describe('Consulta inversa de permisos', () => {
  it('busca el permiso y descarta respuestas de una sucursal anterior', () => {
    const selected = signal('one');
    const response = new Subject<PermissionAuditResult>();
    const api = jasmine.createSpyObj<SecurityApiService>('SecurityApiService', ['permissionAudit']);
    api.permissionAudit.and.returnValue(response);
    TestBed.configureTestingModule({
      imports: [PermissionAuditComponent],
      providers: [provideRouter([]), { provide: SecurityApiService, useValue: api },
        { provide: BranchSelectionService, useValue: { selected } }]
    });
    const fixture = TestBed.createComponent(PermissionAuditComponent);
    fixture.componentRef.setInput('catalog', [{ group: 'Clientes', permissions: [
      { key: 'clients.view', label: 'Ver clientes' }, { key: 'clients.edit', label: 'Editar clientes' }
    ] }]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const selects = element.querySelectorAll('select');
    selects[1].value = 'clients.view';
    selects[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(api.permissionAudit).toHaveBeenCalledWith({ permission: 'clients.view', search: '', page: 1 });
    selected.set('two');
    TestBed.tick();
    response.next({ roles: [], users: [{ id: 'm', userId: 'u', name: 'Usuario anterior', username: 'u',
      active: true, requiresPasswordChange: false, mfaEnrollmentPending: false, roles: [], branches: [] }], page: 1, hasMore: false });
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Usuario anterior');
    api.permissionAudit.and.returnValue(of({ roles: [], users: [], page: 1, hasMore: false }));
    (element.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(element.textContent).toContain('No hay usuarios visibles');
  });
});
