import {Component,Input} from '@angular/core';
import {CommonModule} from '@angular/common';
import {RouterLink} from '@angular/router';
import type {FinancialOperatorView} from '../models/financial-operator.models';

@Component({selector:'app-financial-operator-summary',standalone:true,imports:[CommonModule,RouterLink],
 template:`<section class="surface" data-testid="financial-operator-summary" aria-label="Institución operadora">
  <header><h3>Institución operadora</h3><p class="muted">Responsable de los préstamos, las cuentas, Caja y Contabilidad de esta empresa.</p></header>
  @if(value?.current;as op){
   <dl><div><dt>{{op.entityType==='PERSON'?'Nombre del prestamista':'Razón social'}}</dt><dd>{{op.legalName}}</dd></div>
    <div><dt>{{op.taxIdType==='CEDULA'?'Cédula':op.taxIdType==='RNC'?'RNC':'Identificación jurídica'}}</dt><dd>{{op.taxId || 'Identificación pendiente de revisión'}}</dd></div>
    <div><dt>Vinculación</dt><dd>{{op.source==='DIRECT'?'Opera por cuenta propia':'Institución representada'}}</dd></div>
    <div><dt>Representación</dt><dd>{{op.source==='DIRECT'?'No requiere representante externo':op.active?'Aprobada y vigente':'Sin representación vigente: nuevas operaciones restringidas'}}</dd></div></dl>
   <p class="muted">Esta es la institución responsable de las operaciones. Su identificación jurídica se conserva; puedes actualizar su nombre documentado o su representante sin cambiar sus obligaciones. Para ofrecer ahorro, necesita una autorización vigente.</p>
   @if(op.fiscalIdentityCompatible===false){<p class="notice warning" role="status">El perfil tributario activo corresponde a otra identidad. Una persona con gestión fiscal debe actualizarlo antes de registrar nuevas operaciones.</p>}
   @if(!op.active){<p class="notice warning" role="status">La operadora se conserva. Renueva la representación de la misma entidad; las devoluciones autorizadas mantienen sus controles.</p>}
   @if(value!.history.length>0){<details><summary>Historial de identidad</summary><ul>@for(revision of value!.history;track revision.version){<li>{{revision.legalName}} · Revisión {{revision.version}} · {{revision.createdAt | date:'dd/MM/yyyy'}} · {{historyReason(revision.reason)}}</li>}</ul></details>}
  }@else{<p class="muted">La identidad se fijará antes de comenzar a operar. Si representas a una institución distinta del suscriptor, solicita su revisión antes de registrar operaciones. Para administrar préstamos propios no necesitas configurar ahorro.</p>}
  @if(showManagement){<div class="actions"><a class="button secondary small" routerLink="/configuracion/cuentas" [queryParams]="{seccion:'habilitacion'}">Representación y documentación</a></div>}
 </section>`,styles:[`:host{display:block;min-width:0;margin-bottom:16px}.surface{padding:var(--space-5,20px)}header,p{margin:0 0 12px}h3{margin:0 0 8px}dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:16px;margin:16px 0}dt{color:var(--muted);font-size:.875rem}dd{margin:4px 0 0;overflow-wrap:anywhere}ul{padding-left:20px}li{margin:8px 0;overflow-wrap:anywhere}.actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:16px}details{margin-top:12px}summary{cursor:pointer}`]})
export class FinancialOperatorSummaryComponent {
 @Input() value:FinancialOperatorView|null|undefined=null;
 @Input() showManagement=false;
 historyReason(reason:string):string{return /migraci[oó]n|migration|baseline|schema|legacy_pin|LEGACY_OBSERVED/i.test(reason)?'Registro de la identidad institucional.':reason;}
}
