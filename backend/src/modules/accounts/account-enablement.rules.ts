import { z } from 'zod';
export const ENABLEMENT_TERMS_VERSION='OWNER-3D-1';
export const ENABLEMENT_TERMS='Declaro, como propietario responsable, que la institución dispone de facultades legales vigentes para ofrecer el tipo de cuenta seleccionado dentro del alcance y jurisdicción declarados. La documentación aportada es auténtica y corresponde a la institución. Asumo su actualización y el cumplimiento legal y fiscal. Esta declaración y la carga de documentos no constituyen una licencia gubernamental ni una verificación oficial de AlgoCrédito.';
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(x=>!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x);
export const enablementSchema=z.object({
 identityFingerprint:z.string().regex(/^[0-9a-f]{64}$/),
 action:z.enum(['DRAFT','ENABLED','SUSPENDED']),expectedVersion:z.number().int().min(0),
 institutionKind:z.enum(['SUPERVISED_DEPOSIT','COOPERATIVE','CREDIT_ONLY','OTHER']),country:z.literal('DO'),
 legalReference:z.string().trim().max(180),authority:z.string().trim().max(180),
 fiscalMode:z.enum(['NON_REMUNERATED','WITHHOLDING_REQUIRED','NO_WITHHOLDING_DOCUMENTED']),
 validFrom:date,validUntil:date.nullable(),documentIds:z.array(z.string().uuid()).max(20),
 termsVersion:z.literal(ENABLEMENT_TERMS_VERSION),accepted:z.boolean(),identityConfirmed:z.boolean(),
 reason:z.string().trim().min(3).max(1000),idempotencyKey:z.string().uuid(),
 password:z.string().max(200).default(''),totpCode:z.string().max(20).optional()
}).strict().superRefine((d,c)=>{
 if(d.action==='ENABLED'&&(!d.accepted||!d.identityConfirmed||!d.documentIds.length||!['SUPERVISED_DEPOSIT','COOPERATIVE'].includes(d.institutionKind)||d.legalReference.length<3||d.authority.length<3)) c.addIssue({code:'custom',message:'Confirma la declaración, la identidad institucional y la documentación legal completa.'});
 if(d.validUntil&&d.validUntil<d.validFrom)c.addIssue({code:'custom',message:'La vigencia final debe ser posterior al inicio.'});
 if(new Set(d.documentIds).size!==d.documentIds.length)c.addIssue({code:'custom',message:'No repitas documentos.'});
});
export const documentMetadata=z.object({kind:z.enum(['LEGAL_BASIS','TAX_BASIS','OTHER']),reference:z.string().trim().min(3).max(180),uploadKey:z.string().uuid()}).strict();
export function declarationState(row:{action:string;valid_from:string;valid_until:string|null}|null,today:string){
 if(!row)return 'NOT_ENABLED';if(row.action==='SUSPENDED')return 'SUSPENDED';
 if(row.valid_from>today||(row.valid_until&&row.valid_until<today))return 'EXPIRED';return 'DECLARED_ENABLED';
}
