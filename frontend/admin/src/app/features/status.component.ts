import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiService } from '../core/api.service';
import { label, displayValue } from '../shared/labels';
@Component({
  selector:'adm-status-page',changeDetection:ChangeDetectionStrategy.OnPush,
  template:`<header class="page-header"><div><h1>Estado de plataforma</h1><p>Salud del servicio administrativo y sus conexiones. Actualiza para consultar el estado más reciente.</p></div>
    <button type="button" class="btn" (click)="load()" [disabled]="loading()">Actualizar</button></header>
    @if(error()){<p class="notice notice-danger" role="alert">{{error()}}</p>}
    @if(data();as d){<div class="grid grid-2">@for(section of sections(d);track section.title){<section class="card"><h2>{{section.title}}</h2>
      <dl class="kv">@for(row of section.rows;track row[0]){<dt>{{row[0]}}</dt><dd>{{row[1]}}</dd>}</dl></section>}</div>}
    @else if(loading()){<p class="muted" aria-busy="true">Consultando el estado de los servicios…</p>}`
})
export class StatusComponent implements OnInit {
 private readonly api=inject(ApiService);
 protected readonly data=signal<Record<string,unknown>|null>(null);
 protected readonly error=signal<string|null>(null);
 protected readonly loading=signal(false);
 ngOnInit(){void this.load();}
 sections(d:Record<string,unknown>){return Object.entries(d).map(([key,value])=>({title:label(key),rows:typeof value==='object'&&value!==null?Object.entries(value).map(([k,v])=>[label(k),displayValue(v,k)]):[['Estado',displayValue(value)]]}));}
 async load(){this.loading.set(true);this.error.set(null);try{this.data.set(await this.api.get('/platform/status'));}catch(e){this.error.set((e as Error).message);}finally{this.loading.set(false);}}
}
