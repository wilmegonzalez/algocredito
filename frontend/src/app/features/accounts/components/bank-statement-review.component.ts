import {BankEvidenceComponent} from '../../documents/components/bank-evidence.component';
import { Component, inject, OnInit, ChangeDetectorRef, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AccountsApi } from '../accounts-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ConfirmationService } from '../../../core/confirmation.service';
import type { StatementCandidate, StatementReview } from '../accounts.models';
@Component({ selector: 'app-bank-statement-review', standalone: true, imports: [CommonModule, FormsModule,BankEvidenceComponent], styles: [`
:host{display:block;min-width:0}.statement-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr)) auto;align-items:end;gap:1rem;margin-block:1rem}label{display:grid;gap:.5rem;min-width:0}select,input,textarea{box-sizing:border-box;max-width:100%;width:100%;font:inherit}select,input[type=file]{min-height:2.75rem}textarea{min-height:5rem;resize:vertical}.review-actions{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin-block:1rem}code{overflow-wrap:anywhere}details{margin-block:.75rem}summary{cursor:pointer}caption{text-align:left;font-weight:600;padding-block:1rem}.table-wrap{max-width:100%;overflow:auto}.data-table td{vertical-align:top}.data-table button{white-space:normal;min-width:10rem}@media(max-width:800px){.statement-controls{grid-template-columns:minmax(0,1fr)}.statement-controls button{justify-self:start}}
`], template: `
<section class="surface" aria-labelledby="statement-review-title">
 <div class="surface-header"><div><h2 id="statement-review-title">Revisar extracto bancario</h2><p>Importar no acredita fondos. Otra persona verifica y confirma cada depósito.</p></div></div>
 <div class="surface-body">
 <details><summary>Formato del archivo y requisitos</summary><p>CSV de créditos confirmados por el banco, hasta 1000 filas y 500 KB. Encabezado: <code>transaction_id,date,currency,amount,reference</code>. Fecha AAAA-MM-DD, importe positivo con dos decimales, sin separador de miles. El identificador debe ser estable entre extractos.</p></details>
 <p>Un cheque requiere además verificar su compensación definitiva. Una coincidencia de datos no prueba que el banco haya cobrado el cheque.</p>
 <div class="statement-controls"><label>Banco receptor<select [(ngModel)]="bankId" [disabled]="busy" (ngModelChange)="bankChanged()"><option value="">Selecciona el banco</option>@for(b of banks;track b.id){<option [value]="b.id">{{b.name}} · {{b.currency}}</option>}</select></label>
 <label>Extracto CSV<input type="file" accept=".csv,text/csv" [disabled]="busy" (change)="fileChanged($event)"></label>
 <button class="button primary" type="button" [disabled]="!allowChanges||busy||!bankId||!csv" (click)="importFile()">{{busy?'Procesando…':'Importar y revisar'}}</button></div>
 @if(error){<p class="form-error" role="alert">{{error}}</p>}
 @if(message){<p role="status">{{message}}</p>}
 @if(review){
 <app-bank-evidence targetType="STATEMENT" [targetId]="review.id" /><div class="review-actions"><button class="button secondary" type="button" [disabled]="busy" (click)="refreshReview()">Actualizar revisión</button></div><p>{{review.credits.length}} movimientos. Puedes volver a importar el mismo archivo para recuperar su revisión sin duplicar filas.</p>
 <label>Evidencia de verificación bancaria<textarea [(ngModel)]="evidence" [disabled]="busy" maxlength="1000" placeholder="Cómo verificaste el ingreso o la compensación del cheque"></textarea></label>
 <div class="table-wrap"><table class="data-table"><caption>Coincidencias del extracto</caption><thead><tr><th>Transacción</th><th>Fecha y referencia</th><th>Importe</th><th>Resultado</th><th>Acción</th></tr></thead><tbody>
 @for(row of review.credits;track row.id){<tr><td>{{row.transactionId}}</td><td>{{row.date}} · {{row.reference}}</td><td>{{row.currency}} {{row.amount}}</td><td>{{labels[row.classification]}}</td><td>
 @if(allowChanges&&row.classification==='EXACT'&&row.candidates[0]?.canConfirm){<button type="button" class="button secondary" [disabled]="busy||evidence.trim().length<5" (click)="confirm(row.id,row.candidates[0])">Revisar y confirmar depósito</button>}
 @else if(row.classification==='EXACT'){<span>Debe actuar otra persona autorizada.</span>}
 @else if(row.classification==='AMBIGUOUS'){<span>{{row.candidates.length}} candidatos. Revisa los datos; no se confirmará automáticamente.</span>@for(candidate of row.candidates;track candidate.id){<p>Depósito pendiente: {{candidate.currency}} {{candidate.amount}} · Fecha informada {{candidate.date}}</p>}}
 @else if(row.classification==='DUPLICATE'){<span>La fila ya se utilizó o corresponde a un movimiento conciliado; no puede volver a acreditarse.</span>}
 @else{<span>Sin depósito pendiente correspondiente.</span>}
 </td></tr>}
 </tbody></table></div>}
 </div></section>` })
export class BankStatementReviewComponent implements OnInit {
    @Input() allowChanges = true;
    @Output()
    readonly changed = new EventEmitter<void>();
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly api = inject(AccountsApi);
    private readonly confirmation = inject(ConfirmationService);
    banks: {
        id: string;
        name: string;
        currency: string;
    }[] = [];
    bankId = '';
    csv = '';
    busy = false;
    error = '';
    message = '';
    evidence = '';
    review: StatementReview | null = null;
    readonly labels: Record<string, string> = { EXACT: 'Coincidencia exacta', AMBIGUOUS: 'Requiere revisión', DUPLICATE: 'Ya utilizada', UNMATCHED: 'Sin correspondencia' };
    async ngOnInit() { try {
        this.banks = await firstValueFrom(this.api.statementBanks());
    }
    catch (e) {
        this.error = apiErrorMessage(e, 'No pudimos consultar los bancos.');
    }
    finally {
        this.cdr.markForCheck();
    } }
    private fileReadGeneration=0;
    bankChanged(){this.review=null;this.message='';this.error='';this.evidence='';}
    async fileChanged(event: Event) {
        const generation=++this.fileReadGeneration;
        this.message='';this.evidence='';
        this.csv = '';
        this.review = null;
        this.error = '';
        const f = (event.target as HTMLInputElement).files?.[0];
        if (!f)
            return;
        if (f.size > 500000 || !f.name.toLowerCase().endsWith('.csv')) {
            this.error = 'Selecciona un CSV de hasta 500 KB.';
            return;
        }
        try {
            const contents=new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
            if(generation===this.fileReadGeneration)this.csv=contents;
        }
        catch {
            this.error = 'El archivo debe ser texto UTF-8.';
        }
        finally {
            this.cdr.markForCheck();
        }
    }
    async importFile() { if (this.busy || !this.bankId || !this.csv)
        return; this.busy = true; this.error = ''; this.message = ''; try {
        const r = await firstValueFrom(this.api.importBankStatement(this.bankId, this.csv));
        this.message = r.replayed ? 'Extracto recuperado sin duplicar filas.' : 'Extracto importado. No se acreditó ningún depósito.';
        try{this.review = await firstValueFrom(this.api.reviewBankStatement(r.id));}
        catch{this.error='El extracto quedó guardado, pero no pudimos consultar su revisión. Vuelve a importar el mismo archivo para recuperarla sin duplicar filas.';}
    }
    catch (e) {
        this.error = apiErrorMessage(e, 'No pudimos importar el extracto.');
    }
    finally {
        this.busy = false;
        this.cdr.markForCheck();
    } }
    async refreshReview() { if (this.busy || !this.review)
        return; this.busy = true; this.error = ''; try {
        this.review = await firstValueFrom(this.api.reviewBankStatement(this.review.id));
    }
    catch (e) {
        this.error = apiErrorMessage(e, 'No pudimos actualizar la revisión.');
    }
    finally {
        this.busy = false;
        this.cdr.markForCheck();
    } }
    async confirm(creditId: string, d: StatementCandidate) {
        if (this.busy || !this.review)
            return;
        const yes = await this.confirmation.ask({ title: 'Confirmar ingreso bancario', message: 'Confirma que verificaste el ingreso definitivo en el banco. Se acreditará el depósito y se emitirá su comprobante.', confirmLabel: 'Confirmar depósito' });
        if (!yes || this.busy)
            return;
        this.busy = true;
        this.error = '';
        try {
            await firstValueFrom(this.api.confirmBankDepositFromStatement(d.id, d.version, this.evidence, creditId));
            this.message = 'Depósito confirmado; la fila bancaria quedó utilizada.';
            this.review={...this.review,credits:this.review.credits.map(row=>row.id===creditId?{...row,classification:'DUPLICATE',usedBy:d.id}:row)};
            this.changed.emit();
            try{this.review = await firstValueFrom(this.api.reviewBankStatement(this.review.id));}
            catch{this.error='El depósito quedó confirmado, pero no pudimos actualizar la revisión. Pulsa Actualizar revisión.';}
        }
        catch (e) {
            this.error = apiErrorMessage(e, 'No pudimos confirmar el depósito. Actualiza la revisión antes de reintentar.');
        }
        finally {
            this.busy = false;
            this.cdr.markForCheck();
        }
    }
}
