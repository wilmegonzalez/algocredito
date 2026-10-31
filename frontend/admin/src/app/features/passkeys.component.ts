import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { PasskeysService, passkeyMessage, type AdminPasskey } from '../core/passkeys.service';
import { DialogService } from '../core/dialog.service';
import { formatDateTime } from '../shared/format';
@Component({
 selector:'adm-passkeys',imports:[FormsModule],changeDetection:ChangeDetectionStrategy.OnPush,
 template:`<header class="page-header"><div><h1>Mi acceso</h1><p>Tu seguridad, a tu manera. Ingresa con la huella, el rostro o el PIN de tu dispositivo.</p></div><span class="badge badge-info">Cuenta administrativa</span></header>
 <section class="card"><div class="page-header"><div><h2>Llaves de acceso (Passkeys)</h2><p>Una forma segura de entrar sin escribir tu contraseña. Puedes registrar hasta cuatro llaves.</p></div><span class="badge">{{keys().length}} / 4</span></div>
 <p class="notice">Tu dispositivo confirma tu identidad. AlgoCrédito no recibe tu huella, tu rostro ni tu PIN. La contraseña y el código autenticador siguen disponibles.</p>
 @if(error()){<p class="notice notice-danger" role="alert">{{error()}}</p>}
 @if(!passkeys.supported){<p class="notice notice-warning">Este navegador o dirección no permite llaves de acceso. Usa un dominio con HTTPS; en desarrollo, abre el panel con localhost.</p>}
 <div class="stack">
 @for(key of keys();track key.id){<div class="key-row"><div class="key-info"><strong>{{key.name}}</strong><small class="muted">Creada el {{fmt(key.createdAt)}} · Último uso: {{fmt(key.lastUsedAt)}}</small></div>
 @if(editing()===key.id){<form class="inline-form" (submit)="rename($event,key)"><label class="field">Nuevo nombre<input name="rename" [(ngModel)]="newName" maxlength="80" required></label><button class="btn btn-sm" [disabled]="busy() || !newName.trim()">Guardar</button><button type="button" class="btn btn-sm" (click)="editing.set(null)">Cancelar</button></form>}
 @else{<div class="row"><button type="button" class="btn btn-sm" [disabled]="busy()" (click)="edit(key)">Renombrar</button><button type="button" class="btn btn-sm" [disabled]="busy()" (click)="revoke(key)">Eliminar</button></div>}</div>}
 @empty{<p class="empty-state">{{loading()?'Cargando tus llaves…':'Aún no tienes llaves de acceso. Agrega la primera para simplificar tu próximo ingreso.'}}</p>}
 </div>
 @if(passkeys.supported && keys().length<4){<form class="filters filters--one" style="margin-top:22px" (submit)="register($event)"><label class="field">Nombre de la llave<input name="name" [(ngModel)]="name" required maxlength="80" placeholder="Por ejemplo: mi teléfono o mi computadora"></label><button type="submit" class="btn btn-primary" [disabled]="busy() || loading() || !name.trim()">{{busy()?'Verificando…':'Agregar llave de acceso'}}</button></form>}
 </section>`,styles:[`.key-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 0;border-bottom:1px solid var(--border);flex-wrap:wrap}.key-info{display:flex;flex-direction:column;gap:5px;overflow-wrap:anywhere}.key-info strong{font-size:14px}.key-info small{font-size:12px}`]
})
export class PasskeysComponent implements OnInit {
 protected readonly passkeys=inject(PasskeysService);
 private readonly dialogs=inject(DialogService);
 private readonly router=inject(Router);
 protected readonly keys=signal<AdminPasskey[]>([]);
 protected readonly busy=signal(false);protected readonly loading=signal(true);protected readonly error=signal<string|null>(null);
 protected readonly editing=signal<string|null>(null);protected name='';protected newName='';protected readonly fmt=formatDateTime;
 ngOnInit(){void this.load();}
 async load(){this.loading.set(true);try{this.keys.set((await this.passkeys.list()).passkeys);}catch(e){this.error.set(passkeyMessage(e));}finally{this.loading.set(false);}}
 edit(key:AdminPasskey){this.newName=key.name;this.editing.set(key.id);}
 async register(event:Event){event.preventDefault();await this.run(async()=>{await this.passkeys.register(this.name.trim());this.name='';this.dialogs.notify('success','Llave de acceso registrada.');await this.load();});}
 async rename(event:Event,key:AdminPasskey){event.preventDefault();await this.run(async()=>{await this.passkeys.rename(key.id,this.newName.trim());this.editing.set(null);await this.load();});}
 async revoke(key:AdminPasskey){
  const reason=await this.dialogs.askReason({title:`Eliminar «${key.name}»`,message:'Se cerrarán todas tus sesiones del panel. Podrás volver a entrar con otra llave o con contraseña y código autenticador.',confirmLabel:'Eliminar llave',danger:true,minLength:3});
  if(!reason)return;
  await this.run(async()=>{await this.passkeys.revoke(key.id,reason);await this.router.navigate(['/login']);});
 }
 private async run(work:()=>Promise<void>){this.busy.set(true);this.error.set(null);try{await work();}catch(e){this.error.set(passkeyMessage(e));}finally{this.busy.set(false);}}
}
