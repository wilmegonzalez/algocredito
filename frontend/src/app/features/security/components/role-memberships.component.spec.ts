import {signal, type WritableSignal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {provideRouter} from '@angular/router';
import {map,of,Subject,throwError} from 'rxjs';
import {RoleMembershipsComponent} from './role-memberships.component';
import {SecurityApiService, type RolePeopleGroup} from '../data-access/security-api.service';
import {SessionService} from '../../../core/session.service';
import {ConfirmationService} from '../../../core/confirmation.service';
import {ToastService} from '../../../core/toast.service';
import type {RoleDefinition,TeamMember} from '../models/security.models';
const primary={id:'base',name:'Base',code:'BASE',permissions:['dashboard.view'],isOwner:false,isSystem:false,userCount:1} as RoleDefinition;
const extra={id:'extra',name:'Consulta',code:'EXTRA',description:'Consulta de clientes',permissions:['clients.view'],isOwner:false,isSystem:false,userCount:0} as RoleDefinition;
const member={id:'member',name:'Ana',email:'ana@example.test',username:'ana',roleId:'base',roleCode:'BASE',roleName:'Base',permissions:['dashboard.view'],isActive:true,roles:[{roleId:'base',roleCode:'BASE',roleName:'Base',isPrimary:true}]} as TeamMember;
describe('Membresías bidireccionales',()=>{
 let api:{users:jasmine.Spy;rolePeople:jasmine.Spy;memberById:jasmine.Spy;roles:jasmine.Spy;changeMemberRole:jasmine.Spy},ask:jasmine.Spy,canManage:boolean,actorRoleCode:WritableSignal<string>,hasRolePermission:jasmine.Spy;
 beforeEach(()=>{canManage=true;actorRoleCode=signal('ADMIN');hasRolePermission=jasmine.createSpy().and.returnValue(true);api={users:jasmine.createSpy().and.returnValue(of([member])),memberById:jasmine.createSpy().and.callFake(() => api.users()),rolePeople:jasmine.createSpy().and.callFake(rolePage),roles:jasmine.createSpy().and.returnValue(of({roles:[primary,extra]})),changeMemberRole:jasmine.createSpy().and.returnValue(of(member))};ask=jasmine.createSpy().and.resolveTo(true);
 TestBed.configureTestingModule({imports:[RoleMembershipsComponent],providers:[provideRouter([]),{provide:SecurityApiService,useValue:api},{provide:SessionService,useValue:{hasPermission:(p:string)=>p!=='team.manage'||canManage,hasRolePermission,session:()=>({membershipId:'actor',roleCode:actorRoleCode()})}},{provide:ConfirmationService,useValue:{ask}},{provide:ToastService,useValue:{success:jasmine.createSpy()}}]});});
 function rolePage(roleId: string, group: RolePeopleGroup, status: string, search: string, page: number) {
   return api.users().pipe(map((rows: TeamMember[]) => {
     const category = (row: TeamMember) => row.roles?.some(role => role.roleId === roleId)
       ? 'ASSIGNED' : row.isActive ? 'AVAILABLE' : 'UNAVAILABLE';
     const counts = { ASSIGNED: 0, AVAILABLE: 0, UNAVAILABLE: 0 };
     for (const row of rows) counts[category(row)]++;
     const filtered = rows.filter(row => category(row) === (group === 'MEMBERS' ? 'ASSIGNED' : group)
       && (status === 'ALL' || row.isActive === (status === 'ACTIVE'))
       && [row.name, row.email, row.username, row.primaryBranchName].join(' ').toLowerCase().includes(search.toLowerCase()));
     return { items: filtered.slice((page - 1) * 25, page * 25), total: filtered.length, page, pageSize: 25, counts };
   }));
 }
 function mount(role=false){const f=TestBed.createComponent(RoleMembershipsComponent);f.componentRef.setInput(role?'role':'member',role?extra:member);f.detectChanges();return f;}
 it('muestra roles actuales, características y principal sin botón de retirada',()=>{const f=mount();expect(f.nativeElement.textContent).toContain('Roles asignados');expect(f.nativeElement.textContent).toContain('Principal');expect(f.nativeElement.querySelector('.membership-row button')).toBeNull();expect(f.componentInstance.availableRoles.map(r=>r.id)).toEqual(['extra']);});
 it('filtra miembros por nombre y sucursal sin alterar la relación',()=>{api.users.and.returnValue(of([{...member,primaryBranchName:'Norte',roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]}]));const f=mount(true);f.componentInstance.search='Norte';void f.componentInstance.loadPage(1);expect(f.componentInstance.assignedMembers.length).toBe(1);f.componentInstance.search='No existe';void f.componentInstance.loadPage(1);expect(f.componentInstance.assignedMembers.length).toBe(0);});

 it('distingue el permiso de alta efectivo del permiso concedido por el rol consultado', () => {
   const collector = {...primary, name: 'Cobrador', permissions: ['clients.create', 'payments.create']};
   const assigned = {...member, permissions: collector.permissions, effectivePermissions: [...collector.permissions, 'clients.view'],
     roles: [{roleId: collector.id, roleCode: collector.code, roleName: collector.name, isPrimary: true},
       {roleId: extra.id, roleCode: extra.code, roleName: extra.name, isPrimary: false}]};
   api.users.and.returnValue(of([assigned]));
   api.roles.and.returnValue(of({roles: [collector, extra]}));
   const f = mount(true);
   f.componentRef.setInput('permissionCatalog', [{group: 'Clientes', permissions: [{key: 'clients.create', label: 'Crear clientes'}]}]);
   f.detectChanges();
   expect(f.componentInstance.permissionsFromOtherRoles(assigned)).toEqual(['clients.create', 'payments.create']);
   expect(f.nativeElement.textContent).toContain('Crear clientes por Cobrador (principal)');
   expect(f.nativeElement.textContent).not.toContain('clients.edit');
 });

 it('el Propietario puede asignar un rol de Cumplimiento con permisos de ejercicio explícito', async () => {
   const complianceRole = { ...extra, permissions: ['compliance.reports.view'] };
   hasRolePermission.and.callFake((permission: string) => permission !== 'compliance.reports.view');
   const fixture = TestBed.createComponent(RoleMembershipsComponent);
   fixture.componentRef.setInput('role', complianceRole);
   fixture.detectChanges();
   expect(fixture.nativeElement.querySelector('[data-open-picker]')).toBeNull();
   expect(fixture.nativeElement.textContent).toContain('se requiere autoridad sobre sus permisos');
   actorRoleCode.set('OWNER');
   fixture.detectChanges();
   expect(fixture.nativeElement.querySelector('[data-open-picker]')).not.toBeNull();
   expect(fixture.nativeElement.querySelector('a[href="/cumplimiento?seccion=gobierno"]')).not.toBeNull();
   const component = fixture.componentInstance;
   component.openPicker();
   expect(component.candidateState(member)).toBe('AVAILABLE');
   expect(component.canChange({ ...member, id: 'actor' }, complianceRole)).toBeFalse();
   expect(component.canChange({ ...member, roleCode: 'OWNER' }, complianceRole)).toBeFalse();
   component.selectedCandidates.set(member.id, member);
   await component.add();
   expect(api.changeMemberRole).toHaveBeenCalledOnceWith('member', complianceRole.id, false);
 });

 it('cancela páginas superadas y mantiene la selección por identidad', () => {
   const c = mount(true).componentInstance;
   const oldPage = new Subject();
   const newPage = new Subject();
   api.rolePeople.and.returnValues(oldPage, newPage);
   c.selectMember(c.selectedRemovals, member, true);
   void c.loadPage(2);
   void c.loadPage(3);
   expect(oldPage.observed).toBeFalse();
   newPage.next({ items: [{ ...member, id: 'otro' }], total: 100, page: 3, pageSize: 25,
     counts: { ASSIGNED: 100, AVAILABLE: 0, UNAVAILABLE: 0 } });
   newPage.complete();
   expect(c.assignedMembers.map(row => row.id)).toEqual(['otro']);
   expect(c.selectedRemovals.has(member.id)).toBeTrue();
 });
 it('alta usa delta y respuesta canónica; bloquea doble clic durante confirmación/envío',async()=>{const response=new Subject<TeamMember>();api.changeMemberRole.and.returnValue(response);const f=mount(true),c=f.componentInstance;c.selectedCandidates.set(member.id,member);const pending=c.add();await Promise.resolve();await c.add();expect(ask).toHaveBeenCalledTimes(1);expect(api.changeMemberRole).toHaveBeenCalledOnceWith('member','extra',false);
 const updated={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};api.users.and.returnValue(of([updated]));const changed=spyOn(c.changed,'emit');response.next(updated);response.complete();await pending;expect(c.busy).toBeFalse();expect(c.assignedMembers.length).toBe(1);expect(changed).toHaveBeenCalled();});
 it('retirada usa el mismo servicio sin sustituir los demás roles',async()=>{const assigned={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};api.users.and.returnValue(of([assigned]));const c=mount().componentInstance;await c.remove(assigned,extra);expect(api.changeMemberRole).toHaveBeenCalledOnceWith('member','extra',true);expect(c.assignedRoles[0].isPrimary).toBeTrue();});
 it('error conserva selección y datos, muestra mensaje y admite reintentar',async()=>{api.changeMemberRole.and.returnValue(throwError(()=>({status:403,error:{message:'No autorizado.'}})));const f=mount(true),c=f.componentInstance;c.selectedCandidates.set(member.id,member);await c.add();f.detectChanges();expect(c.selectedCandidates.has(member.id)).toBeTrue();expect(c.busy).toBeFalse();expect(c.error).toContain('No autorizado');expect(f.nativeElement.querySelector('[role=alert]')).not.toBeNull();expect(c.candidateCount('AVAILABLE')).toBe(1);});
 it('cancelar confirmación no escribe y libera el bloqueo',async()=>{ask.and.resolveTo(false);const c=mount(true).componentInstance;c.selectedCandidates.set(member.id,member);await c.add();expect(api.changeMemberRole).not.toHaveBeenCalled();expect(c.busy).toBeFalse();});
 it('solo lectura, autoedición, propietario y principal no ofrecen cambios',async()=>{const c=mount().componentInstance;canManage=false;await c.remove(member,extra);expect(api.changeMemberRole).not.toHaveBeenCalled();canManage=true;expect(c.canChange({...member,id:'actor'})).toBeFalse();expect(c.canChange({...member,roleCode:'OWNER'})).toBeFalse();expect(c.canChange(member,{...extra,isOwner:true})).toBeFalse();await c.remove(member,primary);expect(api.changeMemberRole).not.toHaveBeenCalled();});
 it('fallo HTTP no se presenta como lista vacía y deshabilita escritura',()=>{api.users.and.returnValue(throwError(()=>({status:500})));const f=mount(true);expect(f.componentInstance.loaded).toBeFalse();expect(f.nativeElement.querySelector('[role=alert]')).not.toBeNull();expect(f.nativeElement.textContent).not.toContain('No hay usuarios con estos criterios');});
 it('clasifica disponibles, asignados e inactivos y permite buscar candidatos',()=>{
   api.users.and.returnValue(of([member,{...member,id:'assigned',name:'Asignado',roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]},{...member,id:'inactive',name:'Inactivo',isActive:false}]));
   const c=mount(true).componentInstance;
   expect(c.candidateCount('AVAILABLE')).toBe(1);expect(c.candidateCount('ASSIGNED')).toBe(1);expect(c.candidateCount('UNAVAILABLE')).toBe(1);
   c.openPicker();c.changeCandidateFilter('UNAVAILABLE');expect(c.candidateReason(c.candidates[0])).toBe('Cuenta inactiva');
   c.candidateSearch='ana@';c.changeCandidateFilter('AVAILABLE');expect(c.candidates.map(m=>m.id)).toEqual(['member']);
 });
 it('conserva selección al cancelar descarte y solo la elimina tras confirmar',async()=>{
   const c=mount(true).componentInstance;c.openPicker();c.selectedCandidates.set(member.id,member);ask.and.resolveTo(false);
   expect(await c.confirmDiscardSelection()).toBeFalse();expect(c.selectedCandidates.has(member.id)).toBeTrue();expect(c.picking).toBeTrue();
   ask.and.resolveTo(true);expect(await c.confirmDiscardSelection()).toBeTrue();expect(c.selectedCandidates.size).toBe(0);expect(c.picking).toBeFalse();expect(api.changeMemberRole).not.toHaveBeenCalled();
 });
 it('no descarta ni cierra el selector durante una escritura pendiente',async()=>{
   const c=mount(true).componentInstance;c.picking=true;c.selectedCandidates.set(member.id,member);c.busy=true;
   expect(await c.confirmDiscardSelection()).toBeFalse();expect(c.selectedCandidates.has(member.id)).toBeTrue();expect(ask).not.toHaveBeenCalled();
 });
 it('menú de retirada explica las restricciones del principal y de solo lectura',()=>{
   const c=mount(true).componentInstance;c.role=primary;expect(c.memberActions(member)[0].disabled).toBeTrue();
   expect(c.memberActions(member)[0].disabledReason).toContain('principal');c.role=extra;canManage=false;
   expect(c.memberActions(member)[0].disabled).toBeTrue();expect(c.memberActions(member)[0].disabledReason).toContain('permiso');
 });

 it('confirma el lote una sola vez, conserva fallos seleccionados y consulta los contadores una vez',async()=>{
   const second={...member,id:'second',name:'Luis'};
   const updated={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};
   api.users.and.returnValues(of([member,second]),of([member,second]),of([updated,second]));
   api.changeMemberRole.and.callFake((id:string)=>id===member.id ? of(updated)
     : throwError(()=>({status:403,error:{message:'Permiso retirado.'}})));
   const c=mount(true).componentInstance;
   c.openPicker();c.selectedCandidates.set(member.id,member);c.selectedCandidates.set(second.id,second);
   await c.add();
   expect(ask).toHaveBeenCalledTimes(1);
   expect(api.changeMemberRole.calls.allArgs()).toEqual([[member.id,extra.id,false],[second.id,extra.id,false]]);
   expect(api.rolePeople).toHaveBeenCalledTimes(3);
   expect(api.roles).toHaveBeenCalledTimes(2);
   expect(c.result).toContain('1 de 2');
   expect(c.failures).toEqual([{name:second.name,message:'Permiso retirado.'}]);
   expect([...c.selectedCandidates.keys()]).toEqual([second.id]);
   expect(c.picking).toBeTrue();
 });

 it('filtra por estado y protege el principal en una retirada múltiple',async()=>{
   const first={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};
   const second={...first,id:'inactive',isActive:false};
   const protectedMember={...member,id:'protected',roleId:extra.id,roleCode:extra.code,roles:[{roleId:extra.id,roleCode:extra.code,roleName:extra.name,isPrimary:true}]};
   api.users.and.returnValues(of([first,second,protectedMember]),of([first,second,protectedMember]),of([member,{...second,roles:member.roles},protectedMember]));
   api.changeMemberRole.and.callFake((id:string)=>of({...member,id,isActive:id!==second.id}));
   const c=mount(true).componentInstance;
   c.changeMemberStatus('INACTIVE');expect(c.assignedMembers.map(m=>m.id)).toEqual([second.id]);
   for(const item of [first,second,protectedMember]) c.selectedRemovals.set(item.id,item);
   c.memberStatus='ALL';
   await c.removeSelected();
   expect(api.changeMemberRole.calls.allArgs()).toEqual([[first.id,extra.id,true],[second.id,extra.id,true]]);
   expect(c.assignedMembers.map(m=>m.id)).toEqual([protectedMember.id]);
   expect(c.selectedRemovals.size).toBe(0);
 });

});
