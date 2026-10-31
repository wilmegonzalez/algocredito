import {TestBed} from '@angular/core/testing';
import {of} from 'rxjs';
import {provideRouter} from '@angular/router';
import {AccountEnablementComponent,validRnc} from './account-enablement.component';
import {AccountsApi} from '../accounts-api.service';
import type {EnablementView} from '../account-enablement.models';
import {UnsavedChangesService} from '../../../shared/services/unsaved-changes.service';
const view=():EnablementView=>({institution:{legalName:'Entidad de prueba',taxId:'130862346',entityType:'COMPANY',today:'2026-10-24'},identityFingerprint:'a'.repeat(64),canManage:true,canReadEvidence:true,terms:'Declaro responsablemente. No constituye licencia gubernamental.',termsVersion:'OWNER-3D-1',documents:[],types:[{code:'SAVINGS_DEMAND',label:'Ahorro a la vista',isAvailable:true,state:'NOT_ENABLED',version:0,current:null,history:[],hasDraft:false,canDeclare:true},{code:'CURRENT_ACCOUNT',label:'Cuenta corriente',isAvailable:false,state:'NOT_ENABLED',version:0,current:null,history:[],hasDraft:false,canDeclare:false}]});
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
  const states:Array<[string,string,string|null]>=[
   ['PLATFORM_REVIEW_PENDING','pendiente de aprobación de AlgoCrédito','eligibility-pending'],
   ['PLATFORM_SUSPENDED','Suspendido por AlgoCrédito','eligibility-stopped'],
   ['PLATFORM_REVOKED','Elegibilidad revocada por AlgoCrédito','eligibility-stopped'],
   ['PLATFORM_EXPIRED','Elegibilidad vencida',null],
   ['LEGACY_TRANSITION','revisión de AlgoCrédito pendiente','eligibility-legacy']];
  for(const [state,label,testid] of states){
   const data=view();data.types[0]!.state=state;api.enablementOverview.and.returnValue(of(data));
   const f=TestBed.createComponent(AccountEnablementComponent);f.detectChanges();const el:HTMLElement=f.nativeElement;
   expect(el.textContent).withContext(state).toContain(label);
   if(testid)expect(el.querySelector(`[data-testid="${testid}"]`)).withContext(state).not.toBeNull();
   expect(el.textContent).withContext(state).not.toContain('Habilitado mediante declaración');
   const products=el.querySelector('a[href="/configuracion/cuentas?seccion=productos"]');
   if(state==='LEGACY_TRANSITION')expect(products).withContext(state).not.toBeNull();else expect(products).withContext(state).toBeNull();
   expect(el.textContent).withContext(state).not.toMatch(/Aprobar elegibilidad|Conceder|GRANTED|DEPOSIT_TAKING/);
   f.destroy();
  }
 });

});
