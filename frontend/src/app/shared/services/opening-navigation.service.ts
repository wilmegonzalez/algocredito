import {DestroyRef, Injectable, inject} from '@angular/core';
import {SensitiveBrowserStateService, type SensitiveLease} from '../../core/sensitive-browser-state.service';
import {accountOpeningNavigation, type AccountOpeningNavigation} from '../utils/account-opening-navigation';
interface OpeningContext {opening:AccountOpeningNavigation|null;complianceReturn:string|null;}
/** Navigation transports an opaque pointer; personal notes and retry keys stay in scoped RAM. */
@Injectable({providedIn:'root'})
export class OpeningNavigationService {
  private readonly privacy=inject(SensitiveBrowserStateService);
  private readonly tokens=new Map<string,{token:string;lease:SensitiveLease}>();
  constructor(){const unregister=this.privacy.onClear(()=>this.tokens.clear());inject(DestroyRef).onDestroy(unregister);}
  encode(value:AccountOpeningNavigation|null,complianceReturn:string|null=null):Record<string,string>{
    const lease=this.privacy.capture();if(!lease)return {};
    const opening=accountOpeningNavigation(value);
    const back=typeof complianceReturn==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(complianceReturn)?complianceReturn:null;
    if(!opening&&!back)return {};
    const context:OpeningContext={opening,complianceReturn:back},signature=JSON.stringify(context),prior=this.tokens.get(signature);
    if(prior&&this.privacy.matches(prior.lease))return {accountOpeningToken:prior.token};
    const token=crypto.randomUUID();if(!this.privacy.write(`navigation:${token}`,context,lease,false))return {};
    this.tokens.set(signature,{token,lease});return {accountOpeningToken:token};
  }
  read():OpeningContext|null{
    const token=globalThis.history?.state?.accountOpeningToken;
    return typeof token==='string'&&/^[a-f0-9-]{36}$/i.test(token)?this.privacy.read<OpeningContext>(`navigation:${token}`):null;
  }
}
