import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef,Component,DestroyRef,inject,OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute,RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { AccountsApi } from '../accounts-api.service';
import { ClientAccountsPanelComponent } from '../components/client-accounts-panel.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { RISK_LABELS } from '../accounts.labels';

/** Read projection of existing profiles; decisions stay in the shared panel. */
@Component({standalone:true,imports:[CommonModule,FormsModule,RouterLink,PageHeaderComponent,ClientAccountsPanelComponent],
 template:`<app-page-header eyebrow="Clientes y cuentas" title="Revisión de cumplimiento" description="Expedientes que esperan una revisión independiente. Preparar y aprobar son tareas de personas distintas." />
 @if(openingReturn){<p class="notice info">Al terminar, vuelve a comprobar los requisitos del titular. <a class="button secondary small" routerLink="/cuentas" [state]="openingNavigation.encode(openingReturn)">Volver a la apertura y comprobar</a></p>}
 <div class="action-row"><a class="button secondary" routerLink="/clientes">Volver a clientes</a><button type="button" class="button secondary" (click)="load()" [disabled]="loading">Actualizar bandeja</button></div>
 @if(error){<div class="notice error" role="alert">{{error}} <button type="button" class="button secondary small" (click)="load()" [disabled]="loading">Reintentar</button></div>}
 @if(selectionError){<p class="notice warning" role="alert">{{selectionError}}</p>}
 <section class="surface"><form class="review-search" (ngSubmit)="page=1;load()"><label>Buscar cliente<input name="search" type="search" [(ngModel)]="search" maxlength="80" /></label><button class="button primary" [disabled]="loading">Buscar</button></form>
 @if(loading){<p class="surface-body" role="status">Consultando expedientes…</p>}
 @else if(error){<p class="surface-body">No se pudo cargar la bandeja. El número de pendientes no está disponible.</p>}
 @else if(data&&!data.items.length){<p class="surface-body">No hay evaluaciones pendientes con estos filtros en tus sucursales autorizadas.</p>}
 @else{<ul class="review-list">@for(item of data!.items;track item.id){<li><div><strong>{{item.clientName}}</strong><p>Versión {{item.version}} · {{riskLabels[item.riskRating]}} · {{item.preparedAt|date:'medium'}}</p><p>Preparó: {{item.preparedByName}}. {{item.preparedByMe?'Debe revisarla otra persona.':'Comprueba el expediente antes de decidir.'}}</p></div><button class="button secondary" type="button" (click)="select(item.clientId,item.clientName)" [attr.aria-pressed]="selected===item.clientId">Revisar expediente</button></li>}</ul>}
 @if(data&&!loading&&!error){<div class="action-row pager"><span>{{data.total}} pendientes · Página {{page}}</span><button type="button" class="button secondary small" [disabled]="loading||page<=1" (click)="page=page-1;load()">Anterior</button><button type="button" class="button secondary small" [disabled]="loading||page*20>=(data?.total??0)" (click)="page=page+1;load()">Siguiente</button></div>}</section>
 @if(selected){<section aria-labelledby="selected-compliance"><h2 id="selected-compliance">{{selectedName||'Expediente seleccionado'}}</h2><app-client-accounts-panel [clientId]="selected" [openingReturn]="openingReturn" section="compliance" (requirementsChanged)="load()" /></section>}`,
 styles:[`:host{display:grid;gap:20px;min-width:0}.review-search{display:flex;align-items:end;flex-wrap:wrap;gap:16px;padding:20px}.review-search label{display:grid;gap:8px;flex:1 1 220px}.review-search input{width:100%;min-width:0;box-sizing:border-box}.review-list{padding:0 20px;margin:0;list-style:none}.review-list li{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:20px 0;border-top:1px solid var(--border)}.review-list p{color:var(--text-neutral-muted);margin:6px 0;overflow-wrap:anywhere}.pager{padding:20px;justify-content:flex-start}`]})
export class ComplianceReviewsPage implements OnInit{
  readonly openingNavigation=inject(OpeningNavigationService);

 readonly openingReturn=this.openingNavigation.read()?.opening ?? null;private readonly unsaved=inject(UnsavedChangesService);
 private readonly api=inject(AccountsApi);private readonly destroy=inject(DestroyRef);private readonly cdr=inject(ChangeDetectorRef);private readonly route=inject(ActivatedRoute);
 readonly riskLabels=RISK_LABELS;search='';page=1;selected='';selectedName='';error='';selectionError='';loading=false;
 data: import('rxjs').ObservedValueOf<ReturnType<AccountsApi['complianceQueue']>>|null=null;
 private generation=0;
 private validId(id:string){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);}
 ngOnInit(){const selected=this.route.snapshot.queryParamMap.get('cliente');if(selected){if(this.validId(selected))this.selected=selected;else this.selectionError='La referencia del cliente no es válida. Busca y selecciona el expediente en la bandeja.';}this.load();}
 async select(id:string,name:string){if(!this.validId(id)){this.selectionError='No pudimos identificar el cliente. Actualiza la bandeja e inténtalo de nuevo.';return;}if(id!==this.selected && !await this.unsaved.confirmDiscard('la evaluación sin guardar'))return;this.selectionError='';this.selected=id;this.selectedName=name;this.cdr.markForCheck();}
 load(){const generation=++this.generation;this.loading=true;this.error='';this.api.complianceQueue(this.search,this.page).pipe(finalize(()=>{if(generation===this.generation){this.loading=false;this.cdr.markForCheck();}}),takeUntilDestroyed(this.destroy)).subscribe({next:data=>{if(generation===this.generation)this.data=data;},error:()=>{if(generation===this.generation){this.data=null;this.error='No pudimos consultar las revisiones. Inténtalo de nuevo. Si continúa, contacta al administrador.';}}});}
}
