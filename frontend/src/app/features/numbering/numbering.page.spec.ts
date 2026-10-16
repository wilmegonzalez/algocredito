import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { NumberingPage } from './numbering.page';
import { NumberingApi, type NumberingCatalog } from './numbering-api.service';
import { UnsavedChangesService } from '../../shared/services/unsaved-changes.service';
const catalog = (): NumberingCatalog => ({ date:'2026-10-16', items:[{module:'RECEIPTS',label:'Recibos de pago',template:'REC-{YYYY}-{SEQ:6}',reset:'YEARLY',revision:0,maxLength:32,nextNumber:'REC-2026-000001'}],excluded:[{label:'Mora',reason:'Sin secuencia independiente.'}] });
describe('Numeraciones y secuencias',()=>{
  let api:jasmine.SpyObj<NumberingApi>;
  beforeEach(()=>{
    api=jasmine.createSpyObj<NumberingApi>('NumberingApi',['list','preview','save']);
    api.list.and.returnValue(of(catalog()));
    TestBed.configureTestingModule({imports:[NumberingPage],providers:[provideRouter([]),{provide:NumberingApi,useValue:api},
      {provide:UnsavedChangesService,useValue:{register:()=>{},unregister:()=>{},refresh:()=>{},confirmDiscard:()=>Promise.resolve(true)}}]});
  });
  afterEach(()=>TestBed.resetTestingModule());
  function mount(){const f=TestBed.createComponent(NumberingPage);f.detectChanges();return f;}
  it('presenta referencias originales y exclusiones sin guardar ni consumir',()=>{
    const f=mount();expect(f.nativeElement.textContent).toContain('REC-2026-000001');expect(f.nativeElement.textContent).toContain('Mora');expect(api.save).not.toHaveBeenCalled();expect(api.preview).not.toHaveBeenCalled();
  });
  it('requiere vista previa vigente antes de guardar y conserva revisión',async()=>{
    const f=mount(),p=f.componentInstance;await p.edit(p.data!.items[0]);p.draft!.template='REC-{SEQ:10}';p.draft!.reset='NONE';p.changed();p.save();expect(api.save).not.toHaveBeenCalled();
    api.preview.and.returnValue(of({nextNumber:'REC-0000000001',date:'2026-10-16'}));p.check();
    api.save.and.returnValue(of({revision:1}));p.save();
    expect(api.save).toHaveBeenCalledWith({module:'RECEIPTS',template:'REC-{SEQ:10}',reset:'NONE',revision:0});expect(p.dirty).toBeFalse();expect(p.message).toContain('nuevos registros');
  });
  it('ignora una vista previa atrasada después de editar el formato',async()=>{
    const f=mount(),p=f.componentInstance;await p.edit(p.data!.items[0]);const response=new Subject<{nextNumber:string;date:string}>();api.preview.and.returnValue(response);p.check();p.draft!.template='NUEVO-{SEQ:8}';p.changed();response.next({nextNumber:'obsoleto',date:'2026-10-16'});response.complete();expect(p.preview).toBe('');expect(p.previewPending).toBeFalse();
  });
  it('muestra validaciones del servidor y no anuncia guardado ante conflicto',async()=>{
    const f=mount(),p=f.componentInstance;await p.edit(p.data!.items[0]);p.draft!.template='X-{SEQ:6}';p.changed();api.preview.and.returnValue(throwError(()=>({error:{message:'Incluye el año'}})));p.check();expect(p.error).toContain('Incluye el año');expect(api.save).not.toHaveBeenCalled();
  });
  it('edita el próximo consecutivo sin convertir sus dígitos a Number y limpia la intención al guardar',async()=>{
    const f=mount(),p=f.componentInstance;await p.edit(p.data!.items[0]);p.nextSequence='9007199254740993';p.changed();
    expect(p.dirty).toBeTrue();api.preview.and.returnValue(of({nextNumber:'REC-2026-9007199254740993',date:'2026-10-16'}));p.check();
    api.save.and.returnValue(of({revision:1}));p.save();
    expect(api.save).toHaveBeenCalledWith({module:'RECEIPTS',template:'REC-{YYYY}-{SEQ:6}',reset:'YEARLY',revision:0,nextSequence:'9007199254740993',sequenceDate:'2026-10-16'});
    expect(p.nextSequence).toBe('');expect(p.dirty).toBeFalse();
  });
  it('permite reintentar la carga después de un error sin conservar el aviso anterior',()=>{
    api.list.and.returnValues(throwError(()=>({error:{message:'Actualiza la base'}})),of(catalog()));
    const f=mount();expect(f.nativeElement.textContent).toContain('Actualiza la base');
    f.nativeElement.querySelector('button').click();f.detectChanges();expect(f.componentInstance.error).toBe('');expect(f.nativeElement.textContent).toContain('REC-2026-000001');
  });
});
