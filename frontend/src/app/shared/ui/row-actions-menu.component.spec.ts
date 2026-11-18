import { TestBed } from '@angular/core/testing';
import { RowActionsMenuComponent } from './row-actions-menu.component';

describe('RowActionsMenuComponent', () => {
  it('usa una capa fija, cierra fuera y no ejecuta acciones deshabilitadas', () => {
    TestBed.configureTestingModule({ imports: [RowActionsMenuComponent] });
    const fixture = TestBed.createComponent(RowActionsMenuComponent);
    fixture.componentRef.setInput('actions', [
      { id: 'edit', label: 'Editar usuario' },
      { id: 'delete', label: 'Eliminar', disabled: true, disabledReason: 'Sin permiso' }
    ]);
    fixture.detectChanges();

    const trigger = fixture.nativeElement.querySelector('.row-menu-trigger') as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    const menu = document.body.querySelector('.row-menu-list') as HTMLElement;
    expect(getComputedStyle(menu).position).toBe('fixed');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.querySelectorAll('button')[1].getAttribute('title')).toBe('Sin permiso');

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.open).toBeFalse();
    expect(fixture.nativeElement.querySelector('.row-menu-list')).toBe(menu);
  });

  it('abrir otro menú cierra el anterior', () => {
    TestBed.configureTestingModule({ imports: [RowActionsMenuComponent] });
    const first = TestBed.createComponent(RowActionsMenuComponent);
    const second = TestBed.createComponent(RowActionsMenuComponent);
    first.componentRef.setInput('actions', [{ id: 'one', label: 'Uno' }]);
    second.componentRef.setInput('actions', [{ id: 'two', label: 'Dos' }]);
    first.detectChanges();
    second.detectChanges();

    (first.nativeElement.querySelector('.row-menu-trigger') as HTMLButtonElement).click();
    first.detectChanges();
    expect(first.componentInstance.open).toBeTrue();
    (second.nativeElement.querySelector('.row-menu-trigger') as HTMLButtonElement).click();
    second.detectChanges();
    first.detectChanges();
    expect(first.componentInstance.open).toBeFalse();
    expect(second.componentInstance.open).toBeTrue();
  });

  it('sin portal queda dentro de su ancla y Escape no llega al diálogo contenedor', () => {
    TestBed.configureTestingModule({ imports: [RowActionsMenuComponent] });
    const fixture = TestBed.createComponent(RowActionsMenuComponent);
    fixture.componentRef.setInput('actions', [{ id: 'delete', label: 'Eliminar', danger: true }]);
    fixture.componentRef.setInput('portal', false);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const parentKeys: string[] = [];
    host.parentElement?.addEventListener('keydown', event => parentKeys.push(event.key));
    (host.querySelector('.row-menu-trigger') as HTMLButtonElement).click();
    fixture.detectChanges();
    const menu = host.querySelector('.row-menu-list') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(getComputedStyle(menu).position).toBe('absolute');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.open).toBeFalse();
    expect(parentKeys).toEqual([]);
    window.dispatchEvent(new Event('scroll'));
    expect(host.querySelector('.row-menu-list')).toBe(menu);
  });
});
