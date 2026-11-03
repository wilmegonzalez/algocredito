/** Navigation draft only: never an authorization, reservation or financial identifier. */
export interface AccountOpeningNavigation { clientId:string; productId:string; reason:string; key:string }
export function accountOpeningNavigation(value:unknown):AccountOpeningNavigation|null {
  if(!value || typeof value!=='object')return null;
  const v=value as Record<string,unknown>,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  if(typeof v['clientId']!=='string'||!uuid.test(v['clientId'])||typeof v['productId']!=='string'||(v['productId']!==''&&!uuid.test(v['productId']))
    ||typeof v['key']!=='string'||!uuid.test(v['key'])||typeof v['reason']!=='string'||v['reason'].length>1000)return null;
  return {clientId:v['clientId'],productId:v['productId'],reason:v['reason'],key:v['key']};
}
