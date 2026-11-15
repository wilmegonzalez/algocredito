import {CommonModule} from '@angular/common';
import {Component,Input,inject,ChangeDetectorRef} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom} from 'rxjs';
import {BankEvidenceApi,type BankEvidence,type BankEvidenceTarget} from '../data-access/bank-evidence-api.service';
import {BrowserFileService} from '../../../shared/services/browser-file.service';
import {AccessibleDialogDirective} from '../../../shared/ui/accessible-dialog.directive';
import {ConfirmationService} from '../../../core/confirmation.service';
import {apiErrorMessage} from '../../../shared/utils/ui-error';
@Component({selector:'app-bank-evidence',standalone:true,imports:[CommonModule,FormsModule,AccessibleDialogDirective],templateUrl:'./bank-evidence.component.html',styleUrl:'./bank-evidence.component.scss'})
export class BankEvidenceComponent {
 @Input({required:true}) targetType!:BankEvidenceTarget;
 @Input({required:true}) targetId!:string;
 private readonly api=inject(BankEvidenceApi);private readonly files=inject(BrowserFileService);private readonly confirmation=inject(ConfirmationService);private readonly cdr=inject(ChangeDetectorRef);

 open=false;busy=false;loading=false;error='';message='';title='';purpose='RECEIPT';file:File|null=null;items:BankEvidence[]=[];canUpload=false;private key=crypto.randomUUID();
 readonly purposes:Record<string,string>={RECEIPT:'Comprobante bancario',CHECK_IMAGE:'Imagen de cheque',CONFIRMATION:'Confirmación bancaria',REJECTION:'Rechazo bancario',STATEMENT:'Extracto bancario',RECONCILIATION:'Justificante de conciliación',OTHER:'Otra evidencia'};
 async show(event?:Event){if(event?.currentTarget instanceof HTMLElement)event.currentTarget.focus();this.open=true;await this.load();}
 async load(){this.loading=true;this.error='';try{const result=await firstValueFrom(this.api.list(this.targetType,this.targetId));this.items=result.items;this.canUpload=result.canUpload;}catch(e){this.error=apiErrorMessage(e,'No pudimos consultar los documentos.');}finally{this.loading=false;this.cdr.markForCheck();}}
 async close(){if(this.busy)return;if((this.file||this.title)&&!await this.confirmation.ask({title:'¿Descartar el documento pendiente?',message:'El archivo seleccionado todavía no se ha adjuntado.',confirmLabel:'Descartar selección'}))return;this.open=false;this.file=null;this.title='';this.cdr.markForCheck();}
 choose(event:Event){const input=event.target as HTMLInputElement;this.file=input.files?.[0]??null;this.key=crypto.randomUUID();this.error='';if(this.file&&!['application/pdf','image/png','image/jpeg'].includes(this.file.type)){this.file=null;input.value='';this.error='Selecciona un PDF, PNG o JPEG.';}}
 changed(){this.key=crypto.randomUUID();}
 async upload(){if(this.busy||!this.file||this.title.trim().length<3)return;this.busy=true;this.error='';try{const result=await firstValueFrom(this.api.upload(this.targetType,this.targetId,this.file,this.title,this.purpose,this.key));this.file=null;this.title='';this.key=crypto.randomUUID();this.message=result.replayed?'La evidencia ya estaba registrada.':'Evidencia adjuntada. La operación financiera no ha cambiado.';await this.load();}catch(e){this.error=apiErrorMessage(e,'No pudimos adjuntar la evidencia. Puedes reintentar con la misma selección.');}finally{this.busy=false;this.cdr.markForCheck();}}
 async view(doc:BankEvidence,download=false){if(this.busy)return;this.busy=true;this.error='';try{const blob=await firstValueFrom(this.api.content(this.targetType,this.targetId,doc.id,download));if(download)this.files.download(blob,doc.fileName);else this.files.open(blob);}catch(e){this.error=apiErrorMessage(e,'No pudimos abrir la evidencia.');}finally{this.busy=false;this.cdr.markForCheck();}}
 async archive(doc:BankEvidence){if(this.busy)return;const reason=await this.confirmation.askReason({title:'Archivar evidencia',message:'El archivo y su historial se conservarán. Esto no modifica la operación.',confirmLabel:'Archivar',reason:{label:'Motivo',minLength:3,maxLength:1000}});if(reason===null)return;this.busy=true;try{await firstValueFrom(this.api.archive(this.targetType,this.targetId,doc.id,reason));this.message='Evidencia archivada; continúa disponible en el historial.';await this.load();}catch(e){this.error=apiErrorMessage(e,'No pudimos archivar la evidencia.');}finally{this.busy=false;this.cdr.markForCheck();}}
}
