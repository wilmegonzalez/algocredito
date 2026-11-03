import { z } from 'zod';
import { isValidDominicanRnc } from '../../shared/dominican.js';
export const ENABLEMENT_TERMS_VERSION='OWNER-3D-1';
export const ENABLEMENT_TERMS='Declaro, como propietario responsable, que la institución dispone de facultades legales vigentes para ofrecer el tipo de cuenta seleccionado dentro del alcance y jurisdicción declarados. La documentación aportada es auténtica y corresponde a la institución. Asumo su actualización y el cumplimiento legal y fiscal. Esta declaración y la carga de documentos no constituyen una licencia gubernamental ni una verificación oficial de AlgoCrédito.';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(x=>!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x);
export const enablementSchema=z.object({
 identityFingerprint:z.string().regex(/^[0-9a-f]{64}$/),
 action:z.enum(['DRAFT','ENABLED','SUSPENDED']),expectedVersion:z.number().refine(Number.isInteger, 'Expected integer, received float').min(0),
 institutionKind:z.enum(['SUPERVISED_DEPOSIT','COOPERATIVE','CREDIT_ONLY','OTHER']),country:z.literal('DO'),
 legalReference:z.string().trim().max(180),authority:z.string().trim().max(180),
 fiscalMode:z.enum(['NON_REMUNERATED','WITHHOLDING_REQUIRED','NO_WITHHOLDING_DOCUMENTED']),
 validFrom:date,validUntil:date.nullable(),documentIds:z.array(z.string().guid('Invalid uuid')).max(20),
 termsVersion:z.literal(ENABLEMENT_TERMS_VERSION),accepted:z.boolean(),identityConfirmed:z.boolean(),
 reason:z.string().trim().min(3).max(1000),idempotencyKey:z.string().guid('Invalid uuid'),
 password:z.string().max(200).default(''),totpCode:z.string().max(20).optional()
}).strict().superRefine((d,c)=>{
 if(d.action==='ENABLED'&&(!d.accepted||!d.identityConfirmed||!d.documentIds.length||!['SUPERVISED_DEPOSIT','COOPERATIVE'].includes(d.institutionKind)||d.legalReference.length<3||d.authority.length<3)) c.addIssue({code:'custom',message:'Confirma la declaración, la identidad institucional y la documentación legal completa.'});
 if(d.validUntil&&d.validUntil<d.validFrom)c.addIssue({code:'custom',message:'La vigencia final debe ser posterior al inicio.'});
 if(new Set(d.documentIds).size!==d.documentIds.length)c.addIssue({code:'custom',message:'No repitas documentos.'});
});
export const documentMetadata=z.object({kind:z.enum(['LEGAL_BASIS','TAX_BASIS','OTHER','REPRESENTATION']),reference:z.string().trim().min(3).max(180),uploadKey:z.string().guid('Invalid uuid')}).strict();
export function declarationState(row:{action:string;valid_from:string;valid_until:string|null}|null,today:string){
 if(!row)return 'NOT_ENABLED';if(row.action==='SUSPENDED')return 'SUSPENDED';
 if(row.valid_from>today||(row.valid_until&&row.valid_until<today))return 'EXPIRED';return 'DECLARED_ENABLED';
}

export const INSTITUTION_LINK_TERMS_VERSION='INSTITUTION-177-1';
export const INSTITUTION_LINK_TERMS='Declaro que esta institución será la única operadora financiera de esta empresa en AlgoCrédito, responsable de sus préstamos, cuentas, Caja, contabilidad y documentos. Acredito mi representación con documentación auténtica y vigente y las facultades necesarias para esta actividad. La fecha final indicada corresponde al documento; si no tiene vencimiento declarado, me comprometo a comunicar cualquier cambio o revocación. Comprendo que no se trasladan obligaciones de otra entidad y que la identidad jurídica no se sustituye desde Configuración. Esta vinculación no habilita ahorro por sí sola ni constituye licencia gubernamental o verificación oficial de AlgoCrédito.';
const credentials={password:z.string().max(200).default(''),totpCode:z.string().max(20).optional()};
/** Solicitud de vínculo con la institución que representa el propietario (176). */
export const institutionLinkSchema=z.object({
 legalName:z.string().trim().min(3).max(200),
 taxId:z.string().trim().transform(v=>v.replace(/\D/g,'')).refine(v=>/^\d{9}$/.test(v)&&isValidDominicanRnc(v),'RNC inválido: verifica sus 9 dígitos y el dígito verificador.'),
 representationValidUntil:date.nullable().optional().default(null),
 representativeRole:z.string().trim().min(3).max(120),documentIds:z.array(z.string().guid('Invalid uuid')).min(1).max(20),
 ownerConfirmed:z.literal(true),termsVersion:z.enum(['INSTITUTION-176-1',INSTITUTION_LINK_TERMS_VERSION]),idempotencyKey:z.string().guid('Invalid uuid'),...credentials
}).strict().superRefine((d,c)=>{if(new Set(d.documentIds).size!==d.documentIds.length)c.addIssue({code:'custom',message:'No repitas documentos.'});});
export const institutionEndSchema=z.object({reason:z.string().trim().min(3).max(1000),expectedVersion:z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),...credentials}).strict();

/**
 * Institución que opera las cuentas frente a la identidad de facturación. La de
 * facturación (organizations) no se edita desde aquí: si el suscriptor es persona
 * física, o su RNC está protegido, se registra la institución que representa (176).
 * Solo se indica corregir en Empresa y políticas lo que allí es realmente editable.
 */
export type InstitutionIdentityCode='VALID'|'SUBSCRIBER_IS_PERSON'|'PROTECTED_FISCAL_ID'|'INSTITUTION_DATA_INCOMPLETE'|'INSTITUTION_LINK_PENDING'|'OPERATOR_REVIEW_REQUIRED'|'OPERATOR_IDENTITY_INCOMPLETE'|'OPERATOR_FIXED'|'REPRESENTATION_REQUIRED';
export interface InstitutionIdentityProblem{code:Exclude<InstitutionIdentityCode,'VALID'>;field:'entityType'|'taxId'|'legalName'|'institution';editable:boolean;message:string}
export function institutionIdentityProblems(i:{legalName:string|null;entityType:string|null;taxIdType:string|null;rncValid:boolean;identityLocked:boolean;
 effective?:boolean;linkPending?:boolean}):InstitutionIdentityProblem[]{
 if(i.effective)return [];
 if(i.linkPending)return [{code:'INSTITUTION_LINK_PENDING',field:'institution',editable:false,
  message:'La institución que representas está en revisión. Podrás habilitar tipos de cuenta cuando se apruebe la vinculación.'}];
 const problems:InstitutionIdentityProblem[]=[];
 if(i.entityType!=='COMPANY')problems.push({code:'SUBSCRIBER_IS_PERSON',field:'entityType',editable:false,
  message:'La suscripción está registrada a nombre de una persona física. Para ofrecer ahorro, registra la institución que representas y aporta el documento que acredita tu representación.'});
 else if(i.taxIdType!=='RNC'||!i.rncValid)problems.push(i.identityLocked
  ?{code:'PROTECTED_FISCAL_ID',field:'taxId',editable:false,message:'La identificación fiscal de la suscripción está vinculada a la facturación y no se modifica desde AlgoCrédito. Si representas a otra institución, regístrala como institución operadora.'}
  :{code:'INSTITUTION_DATA_INCOMPLETE',field:'taxId',editable:true,message:'Registra el RNC de la empresa (9 dígitos con dígito verificador válido).'});
 if(i.entityType==='COMPANY'&&(i.legalName?.trim().length??0)<3)problems.push({code:'INSTITUTION_DATA_INCOMPLETE',field:'legalName',editable:true,message:'Completa la razón social de la institución (al menos 3 caracteres).'});
 return problems;
}

export const operatorNameSchema=z.object({legalName:z.string().trim().min(3).max(200),expectedVersion:z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
 documentIds:z.array(z.string().guid('Invalid uuid')).min(1).max(20),reason:z.string().trim().min(3).max(1000),idempotencyKey:z.string().guid('Invalid uuid'),...credentials}).strict();
