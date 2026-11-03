import {accountOpeningNavigation} from './account-opening-navigation';
describe('contexto de retorno de apertura',()=>{
 const draft={clientId:'11111111-1111-4111-8111-111111111111',productId:'',reason:'Observación',key:'22222222-2222-4222-8222-222222222222'};
 it('conserva IDs, motivo y clave y descarta propiedades que pudieran simular autoridad',()=>{
  expect(accountOpeningNavigation({...draft,approved:true,tenantId:'otro',returnUrl:'https://invalid.test'})).toEqual(draft);
 });
 it('rechaza contexto mal formado sin convertirlo en consulta o comando',()=>{
  for(const value of [null,{},'texto',{...draft,key:'abc'},{...draft,clientId:'../otro'},{...draft,reason:'a'.repeat(1001)}])expect(accountOpeningNavigation(value)).toBeNull();
 });
});
