export interface FinancialOperatorView {
 current: {version:number;source:'DIRECT'|'REPRESENTED';entityType:'PERSON'|'COMPANY';taxIdType:string|null;
  taxId:string|null;legalName:string;linkId:string|null;fixedAt:string;active:boolean;accountsReady:boolean;fiscalIdentityCompatible?:boolean}|null;
 history: Array<{version:number;legalName:string;origin:string;reason:string;createdAt:string}>;
}
