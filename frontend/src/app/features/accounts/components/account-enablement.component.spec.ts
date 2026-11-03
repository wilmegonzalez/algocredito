import {TestBed} from '@angular/core/testing';
import {of, throwError} from 'rxjs';
import {fakeAsync, tick} from '@angular/core/testing';
import {HttpErrorResponse} from '@angular/common/http';
import {provideRouter} from '@angular/router';
import {AccountEnablementComponent,validRnc} from './account-enablement.component';
import {AccountsApi} from '../accounts-api.service';
import type {EnablementView} from '../account-enablement.models';
import {UnsavedChangesService} from '../../../shared/services/unsaved-changes.service';
const view=():EnablementView=>({institution:{legalName:'Entidad de prueba',taxId:'130862346',entityType:'COMPANY',today:'2026-10-24'},identityFingerprint:'a'.repeat(64),canManage:true,canReadEvidence:true,terms:'Declaro responsablemente. No constituye licencia gubernamental.',termsVersion:'OWNER-3D-1',documents:[],types:[{code:'SAVINGS_DEMAND',label:'Ahorro a la vista',isAvailable:true,state:'NOT_ENABLED',version:0,current:null,history:[],hasDraft:false,canDeclare:true},{code:'CURRENT_ACCOUNT',label:'Cuenta corriente',isAvailable:false,state:'NOT_ENABLED',version:0,current:null,history:[],hasDraft:false,canDeclare:false}]});
const revision=(version:number,action:string)=>({id:'rev-'+version,version,action,institution_kind:'SUPERVISED_DEPOSIT',country:'DO' as const,legal_name:'Entidad de prueba',tax_id:'130862346',legal_reference:'REF-1',authority:'Autoridad de prueba',fiscal_mode:'NON_REMUNERATED',valid_from:'2026-10-24',valid_until:null,document_ids:['doc-1'],reason:'Solicitud',actorName:'OWNER',created_at:'2026-11-01T16:37:55Z',terms_version:'OWNER-3D-1',terms_text:'Declaración',accepted:true,identity_confirmed:true});
describe('3D habilitación responsable',()=>{
 let api:jasmine.SpyObj<AccountsApi>;
 beforeEach(()=>{api=jasmine.createSpyObj('AccountsApi',['enablementOverview','saveEnablement','requestInstitutionLink','endInstitutionLink','uploadEnablementDocument','updateOperatorName']);api.enablementOverview.and.returnValue(of(view()));api.saveEnablement.and.returnValue(of({}));TestBed.configureTestingModule({imports:[AccountEnablementComponent],providers:[provideRouter([]),{provide:AccountsApi,useValue:api}]});});
 it('muestra capacidades y no transforma una reserva en operativa',()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.textContent).toContain('Todavía no disponible');expect(f.nativeElement.textContent).not.toMatch(/DEPOSIT_TAKING|INTERNAL_ONLY/);expect(f.nativeElement.querySelectorAll('[data-testid="enablement-edit"]').length).toBe(1);});
 it('declaración e identidad comienzan sin marcar y no permite activar por defecto',async()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();f.nativeElement.querySelector('[data-testid="enablement-edit"]').click();f.componentInstance.step=4;f.detectChanges();await f.whenStable();f.detectChanges();expect(f.nativeElement.querySelector('[name="accepted"]').checked).toBeFalse();expect(f.nativeElement.querySelector('[name="identityConfirmed"]').checked).toBeFalse();expect(f.nativeElement.querySelector('[data-testid="enablement-activate"]').disabled).toBeTrue();expect(api.saveEnablement).not.toHaveBeenCalled();});
 it('personal sin OWNER consulta sin acciones de habilitación',()=>{const data=view();data.canManage=false;data.canReadEvidence=false;data.types.forEach(t=>t.canDeclare=false);api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.querySelector('[data-testid="enablement-edit"]')).toBeNull();expect(f.nativeElement.textContent).toContain('Solo el propietario');});
 it('presenta cinco pasos y separa los tipos próximos de los operativos',()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.querySelector('[data-testid="enablement-upcoming"]')).not.toBeNull();f.nativeElement.querySelector('[data-testid="enablement-edit"]').click();f.detectChanges();expect(f.nativeElement.querySelectorAll('[aria-label="Pasos de habilitación"] li').length).toBe(5);expect(f.nativeElement.querySelector('[name="authority"]')).toBeNull();expect(f.nativeElement.querySelector('[name="accepted"]')).toBeNull();});
 it('no envía una habilitación incompleta aunque se invoque guardar directamente',()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();f.componentInstance.edit(f.componentInstance.view!.types[0]!);f.componentInstance.save('ENABLED');expect(api.saveEnablement).not.toHaveBeenCalled();});

 it('dato institucional editable: aviso compacto y enlace interno a Empresa con regreso',()=>{const data=view();data.institution.identityLocked=false;data.institution.identityStatus='INSTITUTION_DATA_INCOMPLETE';data.institution.identityProblems=[{code:'INSTITUTION_DATA_INCOMPLETE',field:'taxId',editable:true,message:'Registra el RNC de la empresa (9 dígitos con dígito verificador válido).'}];data.institution.identityIssues=data.institution.identityProblems.map(p=>p.message);api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const status=f.nativeElement.querySelector('[data-testid="identity-status"]');expect(status.textContent).toContain('Faltan datos de la institución');const link=f.nativeElement.querySelector('[data-testid="identity-edit"]') as HTMLAnchorElement;expect(link.getAttribute('href')).toBe('/configuracion/empresa?returnTo=%2Fconfiguracion%2Fcuentas%3Fseccion%3Dhabilitacion');expect(f.nativeElement.querySelector('a[target]')).toBeNull();expect(f.nativeElement.querySelector('.notice.warning')).toBeNull();f.componentInstance.edit(data.types[0]!);expect(f.componentInstance.canContinue).toBeFalse();});
 it('suscriptor persona física: indica la falta de institución jurídica sin proponer cambiar su identidad',()=>{const data=view();Object.assign(data.institution,{entityType:'PERSON',taxId:'00113918205',legalName:'Persona titular',identityLocked:true,identityStatus:'SUBSCRIBER_IS_PERSON',identityProblems:[{code:'SUBSCRIBER_IS_PERSON',field:'entityType',editable:false,message:'La suscripción está registrada a nombre de una persona física.'}]});data.institution.identityIssues=['La suscripción está registrada a nombre de una persona física.'];api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const text=f.nativeElement.textContent;expect(text).toContain('Falta una institución jurídica');expect(f.nativeElement.querySelector('a[href^="/configuracion/empresa"]')).toBeNull();expect(text).not.toMatch(/otra pestaña|Corrige el RNC|Registra el RNC/);f.componentInstance.edit(data.types[0]!);f.detectChanges();expect(f.nativeElement.querySelector('[data-testid="institution-source"]').textContent).toContain('vinculados a la facturación');expect(f.nativeElement.textContent).toContain('Identificación del titular');expect(f.componentInstance.canContinue).toBeFalse();});
 it('RNC protegido por facturación: sin enlace y con explicación plegada',()=>{const data=view();Object.assign(data.institution,{identityLocked:true,identityStatus:'PROTECTED_FISCAL_ID',identityProblems:[{code:'PROTECTED_FISCAL_ID',field:'taxId',editable:false,message:'La identificación fiscal está vinculada a la facturación.'}],identityIssues:['La identificación fiscal está vinculada a la facturación.']});api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.textContent).toContain('Identificación fiscal protegida');expect(f.nativeElement.querySelector('a[href^="/configuracion/empresa"]')).toBeNull();expect(f.nativeElement.querySelector('.identity-details')).not.toBeNull();});
 it('identidad válida: sin aviso y la habilitación puede avanzar',()=>{const data=view();Object.assign(data.institution,{identityLocked:true,identityStatus:'VALID',identityProblems:[],identityIssues:[]});api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.querySelector('[data-testid="identity-status"]')).toBeNull();const c=f.componentInstance;c.edit(data.types[0]!);c.draft.institutionKind='SUPERVISED_DEPOSIT';expect(c.canContinue).toBeTrue();});
 it('identidad histórica incompleta: explica la revisión sin pedir sustituir la empresa',()=>{const data=view();const message='La identidad histórica de esta empresa quedó incompleta. Contacta al administrador.';Object.assign(data.institution,{identityStatus:'OPERATOR_IDENTITY_INCOMPLETE',identityProblems:[{code:'OPERATOR_IDENTITY_INCOMPLETE',field:'institution',editable:false,message}],identityIssues:[message]});api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.textContent).toContain('Identidad institucional incompleta');expect(f.nativeElement.textContent).toContain(message);expect(f.nativeElement.querySelector('[data-testid="identity-edit"]')).toBeNull();f.componentInstance.edit(data.types[0]!);f.componentInstance.draft.institutionKind='SUPERVISED_DEPOSIT';expect(f.componentInstance.canContinue).toBeFalse();});
 it('API anterior sin clasificación: muestra el problema pero no promete corregirlo con un enlace',()=>{const data=view();data.institution.identityIssues=['Corrige el RNC: verifica sus 9 dígitos y el dígito verificador.'];api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();expect(f.nativeElement.textContent).toContain('Corrige el RNC');expect(f.nativeElement.querySelector('[data-testid="identity-edit"]')).toBeNull();});
 it('al volver de Empresa recupera su identidad nueva y exige revisar las aceptaciones',()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const c=f.componentInstance;c.edit(c.view!.types[0]!);c.draft.authority='Autoridad registrada';c.draft.accepted=true;c.draft.identityConfirmed=true;c.draft.password='no-conservar';const next=view();next.institution.legalName='Institución actualizada';next.identityFingerprint='b'.repeat(64);api.enablementOverview.and.returnValue(of(next));c.onFocus();f.detectChanges();expect(c.view!.institution.legalName).toBe('Institución actualizada');expect(c.draft.authority).toBe('Autoridad registrada');expect(c.draft.accepted).toBeFalse();expect(c.draft.identityConfirmed).toBeFalse();expect(c.draft.password).toBe('');expect(c.step).toBe(0);});
 it('un borrador vuelve con documentos y sin aceptar ni habilitar automáticamente',()=>{const data=view();data.types[0]!.history=[{id:'revision',version:1,action:'DRAFT',institution_kind:'COOPERATIVE',country:'DO',legal_name:'Institución',tax_id:'130862346',legal_reference:'REF-1',authority:'Entidad',fiscal_mode:'NON_REMUNERATED',valid_from:'2026-10-24',valid_until:null,document_ids:['doc-1'],reason:'Preparación',actorName:'OWNER',created_at:'2026-10-24',terms_version:'OWNER-3D-1',terms_text:'Declaración',accepted:false,identity_confirmed:false}];data.types[0]!.hasDraft=true;api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();f.componentInstance.edit(data.types[0]!);expect(f.componentInstance.draft.documentIds).toEqual(['doc-1']);expect(f.componentInstance.draft.institutionKind).toBe('COOPERATIVE');expect(f.componentInstance.draft.accepted).toBeFalse();expect(api.saveEnablement).not.toHaveBeenCalled();});
 it('retención pendiente no se confunde con habilitar intereses y falta fiscal bloquea confirmar',()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const c=f.componentInstance;c.edit(c.view!.types[0]!);c.draft.fiscalMode='NO_WITHHOLDING_DOCUMENTED';expect(c.fiscalComplete).toBeFalse();c.draft.fiscalMode='WITHHOLDING_REQUIRED';c.step=3;f.componentRef.changeDetectorRef.markForCheck();f.detectChanges();expect(f.nativeElement.textContent).toContain('remuneración permanecerá bloqueada');});

 it('cerrar con cambios sin guardar pide confirmación y, al aceptar, cierra el editor',async()=>{const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const c=f.componentInstance;c.edit(c.view!.types[0]!);f.detectChanges();const unsaved=TestBed.inject(UnsavedChangesService);const ask=spyOn(unsaved,'confirmDiscard').and.resolveTo(false);await c.close();f.detectChanges();expect(ask).toHaveBeenCalled();expect(f.nativeElement.querySelector('[data-testid="enablement-form"]')).not.toBeNull();ask.and.resolveTo(true);await c.close();await f.whenStable();f.detectChanges();expect(f.nativeElement.querySelector('[data-testid="enablement-form"]')).toBeNull();});


 const links=(extra:Record<string,unknown>={})=>({current:null,history:[],canRequest:true,termsVersion:'INSTITUTION-176-1',terms:'Declaro que represento a la institución.',...extra});
 const person=(data:EnablementView)=>Object.assign(data.institution,{entityType:'PERSON',taxId:'00113918205',legalName:'Persona titular',identityLocked:true,operator:null,
  billing:{legalName:'Persona titular',taxId:'00113918205',entityType:'PERSON'},identityStatus:'SUBSCRIBER_IS_PERSON',
  identityProblems:[{code:'SUBSCRIBER_IS_PERSON',field:'entityType',editable:false,message:'Registra la institución que representas.'}]});
 it('176: suscriptor persona registra la institución representada con documento y confirmación',()=>{
  const data=view();person(data);data.institutionLinks=links();
  data.documents=[{id:'d1',kind:'REPRESENTATION',reference:'Poder notarial',sha256:'a'.repeat(64),originalName:'poder.pdf'},{id:'d2',kind:'LEGAL_BASIS',reference:'Resolución',sha256:'b'.repeat(64),originalName:'r.pdf'}];
  api.enablementOverview.and.returnValue(of(data));api.requestInstitutionLink.and.returnValue(of({id:'l1',status:'PENDING_REVIEW',version:1}));
  const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;
  expect(el.querySelector('[data-testid="billing-identity"]')?.textContent).toContain('no cambian');
  expect(el.textContent).not.toMatch(/AlgoBack|tenant|PENDING_REVIEW/);
  (el.querySelector('[data-testid="link-open"]') as HTMLButtonElement).click();f.detectChanges();
  const c=f.componentInstance;expect(c.representationDocuments.map(d=>d.id)).toEqual(['d1']);
  Object.assign(c.link,{legalName:'Cooperativa Sintética',taxId:'123456789',representativeRole:'Presidente',ownerConfirmed:true,password:'x'});c.toggleLinkDocument('d1',true);
  expect(c.canSubmitLink).toBeFalse();
  c.link.taxId='401-00755-1';expect(c.canSubmitLink).toBeTrue();
  c.submitLink();c.submitLink();
  expect(api.requestInstitutionLink).toHaveBeenCalledTimes(1);
  const body=api.requestInstitutionLink.calls.mostRecent().args[0] as Record<string,unknown>;
  expect(body['taxId']).toBe('401007551');expect(body['documentIds']).toEqual(['d1']);expect(body['termsVersion']).toBe('INSTITUTION-176-1');
  expect(body).not.toEqual(jasmine.objectContaining({status:jasmine.anything()}));
 });
 it('176: vinculación en revisión se muestra sin acción de aprobar; aprobada bloquea confirmar la habilitación',()=>{
  const data=view();person(data);const pending={id:'l1',legalName:'Cooperativa',taxId:'401007551',representativeRole:'Presidente',status:'PENDING_REVIEW' as const,version:1,documentIds:['d1'],requestedByName:'Propietario',requestedAt:'2026-10-25T10:00:00Z',reviewedAt:null,reviewReason:null,endedAt:null,endReason:null,termsText:'',canWithdraw:true};
  data.institutionLinks=links({current:pending,canRequest:false,history:[pending]});api.enablementOverview.and.returnValue(of(data));
  let f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();let el:HTMLElement=f.nativeElement;
  expect(el.querySelector('[data-testid="link-pending"]')?.textContent).toContain('En revisión');expect(el.textContent).not.toMatch(/Aprobar/);
  expect(el.querySelector('[data-testid="link-open"]')).toBeNull();
  const approved=view();Object.assign(approved.institution,{operator:{source:'REPRESENTED',legalName:'Cooperativa',taxId:'401007551',linkId:'l1'},billing:{legalName:'Persona titular',taxId:'00113918205',entityType:'PERSON'},identityProblems:[],identityIssues:[],identityStatus:'VALID'});
  approved.institutionLinks=links({current:{...pending,status:'APPROVED',version:2,canWithdraw:false,canRevoke:true},canRequest:false});
  api.enablementOverview.and.returnValue(of(approved));f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();el=f.nativeElement;
  expect(el.querySelector('[data-testid="issuer-pending"]')).not.toBeNull();expect(el.querySelector('[data-testid="issuer-pending"]')?.textContent).toContain('perfil tributario');expect(el.querySelector('[data-testid="link-revoke"]')).not.toBeNull();
  const c=f.componentInstance;c.edit(c.view!.types[0]!);Object.assign(c.draft,{institutionKind:'COOPERATIVE',authority:'Autoridad',legalReference:'Ref 1',accepted:true,identityConfirmed:true,reason:'Motivo',password:'x',documentIds:[]});
  expect(c.canActivate).toBeFalse();
 });
 it('176: rechazo visible con su motivo y RNC con dígito verificador',()=>{
  const data=view();person(data);const rejected={id:'l0',legalName:'Cooperativa',taxId:'401007551',representativeRole:'Presidente',status:'REJECTED' as const,version:2,documentIds:['d1'],requestedByName:'Propietario',requestedAt:'2026-10-25T10:00:00Z',reviewedAt:'2026-10-25T11:00:00Z',reviewReason:'El poder no identifica a la institución',endedAt:null,endReason:null,termsText:''};
  data.institutionLinks=links({history:[rejected]});api.enablementOverview.and.returnValue(of(data));
  const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
  expect(f.nativeElement.querySelector('[data-testid="link-rejected"]')?.textContent).toContain('El poder no identifica');
  expect(validRnc('401007551')).toBeTrue();expect(validRnc('401007552')).toBeFalse();expect(validRnc('111111111')).toBeFalse();
 });
 it('no mezcla un aviso de éxito anterior con un error o una solicitud en curso',()=>{
  const f=TestBed.createComponent(AccountEnablementComponent);const c=f.componentInstance;
  c.notice='Borrador guardado.';c.error='No se pudo actualizar.';
  f.detectChanges();
  expect(f.nativeElement.querySelector('.notice.success')).toBeNull();
  expect(f.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('No se pudo actualizar');
  c.error='';c.busy=true;c.load();f.detectChanges();
  expect(f.nativeElement.querySelector('.notice.success')).toBeNull();
  expect(f.nativeElement.textContent).toContain('Procesando solicitud');
 });

 it('177: la representación con fiscalidad lista supera el bloqueo de emisor',()=>{
  const data=view();data.institution.operator={source:'REPRESENTED',legalName:'Operadora aprobada',taxId:'130862346',linkId:'link'};
  data.institution.financialOperator={current:{version:1,source:'REPRESENTED',entityType:'COMPANY',taxIdType:'RNC',taxId:'130862346',legalName:'Operadora aprobada',linkId:'link',fixedAt:'2026-10-28',active:true,accountsReady:true},history:[]};
  data.institution.identityIssues=[];api.enablementOverview.and.returnValue(of(data));
  const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
  expect(f.componentInstance.operatorRequirementsPending).toBeFalse();expect(f.nativeElement.querySelector('[data-testid="issuer-pending"]')).toBeNull();
  expect(f.nativeElement.textContent).toContain('Operadora aprobada');
 });
 it('177: la operadora revocada conserva su identidad y no muestra aprobación vigente',()=>{
  const data=view();data.institution.operator=null;data.institution.billing={legalName:'Pagador particular',taxId:'00113918205',entityType:'PERSON'};
  data.institution.financialOperator={current:{version:1,source:'REPRESENTED',entityType:'COMPANY',taxIdType:'RNC',taxId:'130862346',legalName:'Operadora estable',linkId:'link',fixedAt:'2026-10-28',active:false,accountsReady:false},history:[]};
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
  const summary=f.nativeElement.querySelector('[data-testid="financial-operator-summary"]');expect(summary.textContent).toContain('Operadora estable');expect(summary.textContent).toContain('Sin representación vigente');expect(summary.textContent).not.toContain('Pagador particular');
 });

 it('177: renovar representación permite nombre y cargo, pero conserva el RNC de solo lectura',async()=>{
  const data=view();data.institutionLinks=links();
  data.institution.financialOperator={current:{version:1,source:'REPRESENTED',entityType:'COMPANY',taxIdType:'RNC',taxId:'130862346',legalName:'Operadora estable',linkId:'link',fixedAt:'2026-10-28',active:false,accountsReady:false},history:[]};
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();f.componentInstance.openLink();f.detectChanges();await f.whenStable();f.detectChanges();
  const input=f.nativeElement.querySelector('[name="linkTaxId"]') as HTMLInputElement;
  expect(input.readOnly).toBeTrue();expect(input.value).toBe('130862346');
  expect(f.componentInstance.link.legalName).toBe('Operadora estable');
 });

 it('180: declarar solo solicita; la elegibilidad la decide AlgoCrédito y la interfaz no ofrece productos antes',()=>{
  const states:Array<[string,string,string]>=[
   ['PLATFORM_REVIEW_PENDING','Recibimos tu solicitud','IN_REVIEW'],
   ['PLATFORM_SUSPENDED','AlgoCrédito suspendió la elegibilidad','SUSPENDED'],
   ['PLATFORM_REVOKED','AlgoCrédito revocó la elegibilidad','REVOKED'],
   ['PLATFORM_EXPIRED','La autorización venció','EXPIRED'],
   ['LEGACY_TRANSITION','mientras AlgoCrédito completa su revisión','APPROVED']];
  for(const [state,label,status] of states){
   const data=view();data.types[0]!.state=state;data.types[0]!.current=revision(1,'ENABLED');api.enablementOverview.and.returnValue(of(data));
   const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;
   expect(el.textContent).withContext(state).toContain(label);
   expect(el.querySelector('[data-testid="savings-status"]')?.getAttribute('data-status')).withContext(state).toBe(status);
   expect(el.querySelectorAll('[data-testid="savings-status"]').length).withContext(state).toBe(1);
   expect(el.textContent).withContext(state).not.toContain('Habilitado mediante declaración');
   const products=el.querySelector('a[href="/configuracion/cuentas?seccion=productos"]');
   if(state==='LEGACY_TRANSITION')expect(products).withContext(state).not.toBeNull();else expect(products).withContext(state).toBeNull();
   expect(el.textContent).withContext(state).not.toMatch(/Aprobar elegibilidad|Conceder|GRANTED|DEPOSIT_TAKING|PLATFORM_/);
   f.destroy();
  }
 });

 it('181: revisión informativa muestra observaciones y subsanación sin conceder autorización',()=>{
  for(const state of ['NEEDS_INFO','REJECTED','APPROVED'] as const){
   const data=view();data.types[0]!.state='PLATFORM_REVIEW_PENDING';data.types[0]!.current=revision(1,'ENABLED');
   data.types[0]!.review={state,note:'Presenta la resolución legible.',createdAt:'2026-10-31T12:00:00Z'};
   api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
   const el:HTMLElement=f.nativeElement;
   if(state!=='APPROVED')expect(el.querySelector('[data-testid="savings-public-review"]')?.textContent).toContain('Presenta la resolución legible.');
   expect(el.querySelector('a[href="/configuracion/cuentas?seccion=productos"]')).toBeNull();
   expect(el.textContent).not.toContain('NEEDS_INFO');
   // Revisión aprobada en la proyección no es la concesión: sigue en revisión y sin edición.
   if(state==='APPROVED'){expect(el.querySelector('[data-testid="enablement-edit"]')).toBeNull();expect(el.querySelector('[data-testid="savings-status"]')?.getAttribute('data-status')).toBe('IN_REVIEW');}
   else expect(el.querySelector('[data-testid="enablement-edit"]')?.textContent).toContain(state==='NEEDS_INFO'?'Completar información':'Presentar una nueva solicitud');
   expect(api.saveEnablement).not.toHaveBeenCalled();f.destroy();
  }
 });

 it('pendiente: no abre formulario editable; «Ver mi solicitud» muestra los datos en solo lectura',()=>{
  const data=view();Object.assign(data.institution,{timezone:'America/Santo_Domingo'});const t=data.types[0]!;t.state='PLATFORM_REVIEW_PENDING';t.current=revision(1,'ENABLED');t.history=[t.current];
  t.request={underReview:true,submittedAt:'2026-11-01T16:37:55Z',submittedVersion:1,canEdit:false};
  data.documents=[{id:'doc-1',kind:'LEGAL_BASIS',reference:'Resolución vigente',sha256:'c'.repeat(64),originalName:'r.pdf'}];
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;const c=f.componentInstance;
  expect(el.textContent).toContain('Solicitud en revisión');expect(el.textContent).toContain('No necesitas realizar ninguna acción por ahora.');
  expect(el.textContent).toMatch(/Enviada el 1 nov 2026, 12:37/);
  expect(el.querySelector('[data-testid="enablement-edit"]')).toBeNull();
  c.edit(t);f.detectChanges();expect(el.querySelector('[data-testid="enablement-form"]')).withContext('edit() rechaza la edición directa').toBeNull();
  (el.querySelector('[data-testid="enablement-view"]') as HTMLButtonElement).click();f.detectChanges();
  const ro=el.querySelector('[data-testid="enablement-readonly"]')!;expect(ro.textContent).toContain('Autoridad de prueba');expect(ro.textContent).toContain('Resolución vigente');
  expect(ro.querySelectorAll('input,select,textarea').length).toBe(0);expect(el.textContent).not.toContain('Continuar');
  expect(api.saveEnablement).not.toHaveBeenCalled();c.ngOnDestroy();
 });

 it('pendiente: el retiro es una suspensión voluntaria con contraseña, sin pasos ni borrador',()=>{
  const data=view();const t=data.types[0]!;t.version=1;t.state='PLATFORM_REVIEW_PENDING';t.current=revision(1,'ENABLED');t.history=[t.current];
  t.request={underReview:true,submittedAt:'2026-11-01T16:37:55Z',submittedVersion:1,canEdit:false};
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;const c=f.componentInstance;
  c.withdraw(t);f.detectChanges();const form=el.querySelector('[data-testid="enablement-form"]')!;
  expect(form.textContent).toContain('Retirar la solicitud');expect(form.querySelector('[aria-label="Pasos de habilitación"]')).toBeNull();
  expect(form.textContent).not.toContain('Guardar borrador');expect(form.textContent).not.toContain('Continuar');
  c.draft.reason='Retiro voluntario';c.draft.password='clave';c.save('SUSPENDED');
  expect(api.saveEnablement).toHaveBeenCalledWith('SAVINGS_DEMAND',jasmine.objectContaining({action:'SUSPENDED',expectedVersion:1}));c.ngOnDestroy();
 });

 it('subsanación: precarga la versión enviada, muestra la observación y envía una versión nueva',()=>{
  const data=view();const t=data.types[0]!;t.state='PLATFORM_REVIEW_PENDING';t.current=revision(1,'ENABLED');t.history=[t.current];t.version=1;
  t.review={state:'NEEDS_INFO',note:'Adjunta la resolución vigente.',createdAt:'2026-11-01T20:36:46Z'};
  t.request={underReview:false,submittedAt:'2026-11-01T16:37:55Z',submittedVersion:1,canEdit:true};
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;const c=f.componentInstance;
  expect(el.textContent).toContain('Necesitamos información adicional para continuar con tu solicitud.');
  (el.querySelector('[data-testid="enablement-edit"]') as HTMLButtonElement).click();f.detectChanges();
  expect(el.querySelector('[data-testid="enablement-correction"]')?.textContent).toContain('Adjunta la resolución vigente.');
  expect(c.draft.authority).toBe('Autoridad de prueba');expect(c.draft.accepted).toBeFalse();
 });

 it('renovación en revisión: se presenta en revisión y el contrato 174 permite actualizarla',()=>{
  const data=view();const t=data.types[0]!;t.state='PLATFORM_REVIEW_PENDING';t.current=revision(2,'ENABLED');t.version=2;
  t.request={underReview:false,submittedAt:'2026-11-01T16:37:55Z',submittedVersion:2,canEdit:true};
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;
  expect(el.querySelector('[data-testid="savings-status"]')?.getAttribute('data-status')).toBe('IN_REVIEW');
  expect(el.querySelector('[data-testid="enablement-edit"]')).toBeNull();
  (el.querySelector('[data-testid="enablement-update"]') as HTMLButtonElement).click();f.detectChanges();
  expect(el.querySelector('[data-testid="enablement-form"]')).not.toBeNull();f.componentInstance.ngOnDestroy();
 });

 it('el servidor rechaza un reenvío en revisión: se cierra el formulario y se muestra el estado vigente',()=>{
  const data=view();api.enablementOverview.and.returnValue(of(data));
  const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const c=f.componentInstance;c.edit(c.view!.types[0]!);
  api.saveEnablement.and.returnValue(throwError(()=>new HttpErrorResponse({status:409,error:{code:'ACCOUNT_DECLARATION_UNDER_REVIEW',message:'Tu solicitud está en revisión.'}})));
  c.draft.reason='Borrador';c.save('DRAFT');expect(c.editor).toBeNull();expect(api.enablementOverview).toHaveBeenCalledTimes(2);
 });

 it('los cambios de estado de AlgoCrédito se reflejan sin recargar: consulta periódica solo durante la revisión',fakeAsync(()=>{
  const pending=view();const t=pending.types[0]!;t.state='PLATFORM_REVIEW_PENDING';t.current=revision(1,'ENABLED');t.request={underReview:true,submittedAt:'2026-11-01T16:37:55Z',submittedVersion:1,canEdit:false};
  api.enablementOverview.and.returnValue(of(pending));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
  const granted=view();granted.types[0]!.state='DECLARED_ENABLED';granted.types[0]!.current=revision(1,'ENABLED');api.enablementOverview.and.returnValue(of(granted));
  tick(30_000);f.detectChanges();
  expect(f.nativeElement.querySelector('[data-testid="savings-status"]')?.getAttribute('data-status')).toBe('APPROVED');
  expect(f.nativeElement.textContent).toContain('Tu solicitud fue aprobada. Ya puedes configurar tus productos de ahorro.');
  const calls=api.enablementOverview.calls.count();tick(90_000);expect(api.enablementOverview.calls.count()).withContext('sin revisión abierta deja de consultar').toBe(calls);
  f.destroy();
 }));

 it('actualizar autorización avisa al contenedor para renovar productos sin recargar ni perder el contexto',()=>{
  const pending=view();pending.types[0]!.state='PLATFORM_REVIEW_PENDING';api.enablementOverview.and.returnValue(of(pending));
  const f=TestBed.createComponent(AccountEnablementComponent);const changed=spyOn(f.componentInstance.changed,'emit');f.detectChanges();expect(changed).not.toHaveBeenCalled();
  const granted=view();granted.types[0]!.state='DECLARED_ENABLED';api.enablementOverview.and.returnValue(of(granted));
  f.componentInstance.load();expect(changed).toHaveBeenCalledTimes(1);f.componentInstance.load();expect(changed).toHaveBeenCalledTimes(1);
  expect(f.componentInstance.view!.types[0]!.state).toBe('DECLARED_ENABLED');
 });

 it('explica dentro del asistente la identidad que bloquea continuar y muestra cédula como cédula',()=>{
  const data=view();data.institution.taxIdType='CEDULA';data.institution.taxId='00112345673';
  data.institution.identityIssues=['La institución operadora no tiene identidad jurídica compatible para ofrecer ahorro.'];
  api.enablementOverview.and.returnValue(of(data));const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();
  f.componentInstance.edit(data.types[0]!);f.componentInstance.draft.institutionKind='COOPERATIVE';f.detectChanges();
  expect(f.nativeElement.querySelector('[data-testid="enablement-step-problems"]').textContent).toContain(data.institution.identityIssues[0]);
  expect(f.nativeElement.querySelector('[data-testid="enablement-form"]').textContent).toContain('Cédula');
  expect(f.componentInstance.canContinue).toBeFalse();
 });

});
