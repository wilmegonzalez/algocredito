import {TestBed} from '@angular/core/testing';
import {of,Subject,throwError} from 'rxjs';
import {RoleMembershipsComponent} from './role-memberships.component';
import {SecurityApiService} from '../data-access/security-api.service';
import {SessionService} from '../../../core/session.service';
import {ConfirmationService} from '../../../core/confirmation.service';
import {ToastService} from '../../../core/toast.service';
import type {RoleDefinition,TeamMember} from '../models/security.models';
const primary={id:'base',name:'Base',code:'BASE',permissions:['dashboard.view'],isOwner:false,isSystem:false,userCount:1} as RoleDefinition;
const extra={id:'extra',name:'Consulta',code:'EXTRA',description:'Consulta de clientes',permissions:['clients.view'],isOwner:false,isSystem:false,userCount:0} as RoleDefinition;
const member={id:'member',name:'Ana',email:'ana@example.test',username:'ana',roleId:'base',roleCode:'BASE',roleName:'Base',permissions:['dashboard.view'],isActive:true,roles:[{roleId:'base',roleCode:'BASE',roleName:'Base',isPrimary:true}]} as TeamMember;
describe('Membresías bidireccionales',()=>{
 let api:{users:jasmine.Spy;roles:jasmine.Spy;changeMemberRole:jasmine.Spy},ask:jasmine.Spy,canManage:boolean;
 beforeEach(()=>{canManage=true;api={users:jasmine.createSpy().and.returnValue(of([member])),roles:jasmine.createSpy().and.returnValue(of({roles:[primary,extra]})),changeMemberRole:jasmine.createSpy().and.returnValue(of(member))};ask=jasmine.createSpy().and.resolveTo(true);
 TestBed.configureTestingModule({imports:[RoleMembershipsComponent],providers:[{provide:SecurityApiService,useValue:api},{provide:SessionService,useValue:{hasPermission:(p:string)=>p!=='team.manage'||canManage,hasRolePermission:()=>true,session:()=>({membershipId:'actor'})}},{provide:ConfirmationService,useValue:{ask}},{provide:ToastService,useValue:{success:jasmine.createSpy()}}]});});
 function mount(role=false){const f=TestBed.createComponent(RoleMembershipsComponent);f.componentRef.setInput(role?'role':'member',role?extra:member);f.detectChanges();return f;}
 it('muestra roles actuales, características y principal sin botón de retirada',()=>{const f=mount();expect(f.nativeElement.textContent).toContain('Roles asignados');expect(f.nativeElement.textContent).toContain('Principal');expect(f.nativeElement.querySelector('.membership-row button')).toBeNull();expect(f.componentInstance.availableRoles.map(r=>r.id)).toEqual(['extra']);});
 it('filtra miembros por nombre y sucursal sin alterar la relación',()=>{api.users.and.returnValue(of([{...member,primaryBranchName:'Norte',roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]}]));const f=mount(true);f.componentInstance.search='Norte';expect(f.componentInstance.assignedMembers.length).toBe(1);f.componentInstance.search='No existe';expect(f.componentInstance.assignedMembers.length).toBe(0);});
 it('alta usa delta y respuesta canónica; bloquea doble clic durante confirmación/envío',async()=>{const response=new Subject<TeamMember>();api.changeMemberRole.and.returnValue(response);const f=mount(true),c=f.componentInstance;c.selected=member.id;const pending=c.add();await Promise.resolve();await c.add();expect(ask).toHaveBeenCalledTimes(1);expect(api.changeMemberRole).toHaveBeenCalledOnceWith('member','extra',false);
 const updated={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};api.users.and.returnValue(of([updated]));const changed=spyOn(c.changed,'emit');response.next(updated);response.complete();await pending;expect(c.busy).toBeFalse();expect(c.assignedMembers.length).toBe(1);expect(changed).toHaveBeenCalled();});
 it('retirada usa el mismo servicio sin sustituir los demás roles',async()=>{const assigned={...member,roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]};api.users.and.returnValue(of([assigned]));const c=mount().componentInstance;await c.remove(assigned,extra);expect(api.changeMemberRole).toHaveBeenCalledOnceWith('member','extra',true);expect(c.assignedRoles[0].isPrimary).toBeTrue();});
 it('error conserva selección y datos, muestra mensaje y admite reintentar',async()=>{api.changeMemberRole.and.returnValue(throwError(()=>({status:403,error:{message:'No autorizado.'}})));const f=mount(true),c=f.componentInstance;c.selected=member.id;await c.add();f.detectChanges();expect(c.selected).toBe(member.id);expect(c.busy).toBeFalse();expect(c.error).toContain('No autorizado');expect(f.nativeElement.querySelector('[role=alert]')).not.toBeNull();expect(c.availableMembers.length).toBe(1);});
 it('cancelar confirmación no escribe y libera el bloqueo',async()=>{ask.and.resolveTo(false);const c=mount(true).componentInstance;c.selected=member.id;await c.add();expect(api.changeMemberRole).not.toHaveBeenCalled();expect(c.busy).toBeFalse();});
 it('solo lectura, autoedición, propietario y principal no ofrecen cambios',async()=>{const c=mount().componentInstance;canManage=false;await c.remove(member,extra);expect(api.changeMemberRole).not.toHaveBeenCalled();canManage=true;expect(c.canChange({...member,id:'actor'})).toBeFalse();expect(c.canChange({...member,roleCode:'OWNER'})).toBeFalse();expect(c.canChange(member,{...extra,isOwner:true})).toBeFalse();await c.remove(member,primary);expect(api.changeMemberRole).not.toHaveBeenCalled();});
 it('fallo HTTP no se presenta como lista vacía y deshabilita escritura',()=>{api.users.and.returnValue(throwError(()=>({status:500})));const f=mount(true);expect(f.componentInstance.loaded).toBeFalse();expect(f.nativeElement.querySelector('[role=alert]')).not.toBeNull();expect(f.nativeElement.textContent).not.toContain('No hay usuarios con estos criterios');});
 it('clasifica disponibles, asignados e inactivos y permite buscar candidatos',()=>{
   api.users.and.returnValue(of([member,{...member,id:'assigned',name:'Asignado',roles:[...member.roles!,{roleId:'extra',roleCode:'EXTRA',roleName:'Consulta',isPrimary:false}]},{...member,id:'inactive',name:'Inactivo',isActive:false}]));
   const c=mount(true).componentInstance;
   expect(c.candidateCount('AVAILABLE')).toBe(1);expect(c.candidateCount('ASSIGNED')).toBe(1);expect(c.candidateCount('UNAVAILABLE')).toBe(1);
   c.candidateFilter='UNAVAILABLE';expect(c.candidateReason(c.candidates[0])).toBe('Cuenta inactiva');
   c.candidateFilter='AVAILABLE';c.candidateSearch='ana@';expect(c.candidates.map(m=>m.id)).toEqual(['member']);
 });
 it('conserva selección al cancelar descarte y solo la elimina tras confirmar',async()=>{
   const c=mount(true).componentInstance;c.openPicker();c.selected=member.id;ask.and.resolveTo(false);
   expect(await c.confirmDiscardSelection()).toBeFalse();expect(c.selected).toBe(member.id);expect(c.picking).toBeTrue();
   ask.and.resolveTo(true);expect(await c.confirmDiscardSelection()).toBeTrue();expect(c.selected).toBe('');expect(c.picking).toBeFalse();expect(api.changeMemberRole).not.toHaveBeenCalled();
 });
 it('no descarta ni cierra el selector durante una escritura pendiente',async()=>{
   const c=mount(true).componentInstance;c.picking=true;c.selected=member.id;c.busy=true;
   expect(await c.confirmDiscardSelection()).toBeFalse();expect(c.selected).toBe(member.id);expect(ask).not.toHaveBeenCalled();
 });
 it('menú de retirada explica las restricciones del principal y de solo lectura',()=>{
   const c=mount(true).componentInstance;c.role=primary;expect(c.memberActions(member)[0].disabled).toBeTrue();
   expect(c.memberActions(member)[0].disabledReason).toContain('principal');c.role=extra;canManage=false;
   expect(c.memberActions(member)[0].disabled).toBeTrue();expect(c.memberActions(member)[0].disabledReason).toContain('permiso');
 });

});
