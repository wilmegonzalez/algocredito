import {Component,EventEmitter,OnInit,Output,inject,ChangeDetectorRef,DestroyRef} from '@angular/core';
import {CommonModule} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {finalize} from 'rxjs';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {AccountsApi} from '../accounts-api.service';
import type {EnablementView,EnablementType} from '../account-enablement.models';
import {apiErrorMessage} from '../../../shared/utils/ui-error';
import {newIdempotencyKey} from '../accounts.labels';
@Component({selector:'app-account-enablement',standalone:true,imports:[CommonModule,FormsModule],templateUrl:'./account-enablement.component.html',styleUrl:'./account-enablement.component.scss'})
export class AccountEnablementComponent implements OnInit{
 private api=inject(AccountsApi);private cdr=inject(ChangeDetectorRef);private destroy=inject(DestroyRef);
 @Output() changed=new EventEmitter<void>();view:EnablementView|null=null;busy=false;error='';editor:EnablementType|null=null;history:EnablementType|null=null;
 readonly labels:Record<string,string>={SIGNED_ENABLED:'Habilitado mediante documento firmado',NOT_ENABLED:'No habilitado',INCOMPLETE:'Documentación incompleta',DECLARED_ENABLED:'Habilitado mediante declaración',SUSPENDED:'Suspendido',EXPIRED:'Vencido',PLATFORM_BLOCKED:'Revisión independiente requerida'};
 draft=this.empty();reference='';documentKind='LEGAL_BASIS';
 private empty(){return {institutionKind:'OTHER',country:'DO',legalReference:'',authority:'',fiscalMode:'NON_REMUNERATED',validFrom:'',validUntil:'',documentIds:[] as string[],reason:'',accepted:false,identityConfirmed:false,password:'',totpCode:''};}
 ngOnInit(){this.load();}
 load(){this.api.enablementOverview().pipe(takeUntilDestroyed(this.destroy)).subscribe({next:v=>{this.view=v;this.cdr.markForCheck();},error:e=>{this.error=apiErrorMessage(e,'No se pudo consultar la habilitación.');this.cdr.markForCheck();}});}
 edit(t:EnablementType){if(!this.view?.canManage)return;this.editor=t;this.history=null;this.error='';const r=t.history[0]??t.current;this.draft=this.empty();this.draft.validFrom=this.view.institution.today;
 if(r)Object.assign(this.draft,{institutionKind:r.institution_kind,country:r.country,legalReference:r.legal_reference,authority:r.authority,fiscalMode:r.fiscal_mode,validFrom:r.valid_from,validUntil:r.valid_until??'',documentIds:[...r.document_ids]});}
 toggle(id:string,selected:boolean){this.draft.documentIds=selected?[...new Set([...this.draft.documentIds,id])]:this.draft.documentIds.filter(x=>x!==id);}
 upload(event:Event){const input=event.target as HTMLInputElement;const file=input.files?.[0];if(!file||this.reference.trim().length<3||this.busy)return;this.busy=true;this.error='';
 this.api.uploadEnablementDocument(file,this.documentKind,this.reference.trim(),newIdempotencyKey()).pipe(takeUntilDestroyed(this.destroy),finalize(()=>{this.busy=false;input.value='';this.cdr.markForCheck();})).subscribe({next:d=>{this.toggle(d.id,true);this.reference='';this.load();},error:e=>this.error=apiErrorMessage(e,'No se pudo guardar el documento.')});}
 save(action:'DRAFT'|'ENABLED'|'SUSPENDED'){if(!this.view||!this.editor||this.busy)return;this.error='';this.busy=true;
 const body={...this.draft,validUntil:this.draft.validUntil||null,action,expectedVersion:this.editor.version,identityFingerprint:this.view.identityFingerprint,termsVersion:this.view.termsVersion,idempotencyKey:newIdempotencyKey()};
 this.api.saveEnablement(this.editor.code,body).pipe(takeUntilDestroyed(this.destroy),finalize(()=>{this.busy=false;this.cdr.markForCheck();})).subscribe({next:()=>{this.editor=null;this.draft=this.empty();this.load();this.changed.emit();},error:e=>{this.draft.password='';this.draft.totpCode='';this.error=apiErrorMessage(e,'No se pudo registrar la declaración.');}});}
 download(id:string){this.api.enablementDocument(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({next:blob=>{const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='documento-institucional';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},error:e=>{this.error=apiErrorMessage(e,'No se pudo recuperar el documento.');this.cdr.markForCheck();}});}
 get canActivate(){return this.editor?.canDeclare&&this.draft.accepted&&this.draft.identityConfirmed&&this.draft.documentIds.length>0&&this.draft.reason.trim().length>=3&&this.draft.authority.trim().length>=3&&this.draft.legalReference.trim().length>=3&&['SUPERVISED_DEPOSIT','COOPERATIVE'].includes(this.draft.institutionKind)&&!!this.draft.password;}
}
