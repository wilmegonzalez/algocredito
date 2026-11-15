import {Injectable} from '@angular/core';
import {HttpHeaders} from '@angular/common/http';
import {ApiClient} from '../../../core/http/api-client';
export type BankEvidenceTarget='DEPOSIT'|'STATEMENT'|'RECONCILIATION';
export interface BankEvidence {canArchive:boolean;id:string;title:string;purpose:string;createdAt:string;uploadedBy:string;uploaderName:string;archivedAt:string|null;archiveReason:string|null;operationStatusAtUpload:string;fileName:string;mimeType:string;byteSize:string;}
@Injectable({providedIn:'root'})
export class BankEvidenceApi extends ApiClient {
 private path(type:BankEvidenceTarget,id:string){return `${this.base}/accounts/bank-documents/${type}/${encodeURIComponent(id)}`;}
 list(type:BankEvidenceTarget,id:string){return this.http.get<{items:BankEvidence[];canUpload:boolean}>(this.path(type,id));}
 upload(type:BankEvidenceTarget,id:string,file:File,title:string,purpose:string,key:string){return this.http.post<{id:string;replayed:boolean}>(this.path(type,id),file,{headers:new HttpHeaders({'Content-Type':file.type,'X-Original-File-Name':encodeURIComponent(file.name),'X-Document-Title':encodeURIComponent(title),'X-Document-Type':purpose,'Idempotency-Key':key})});}
 content(type:BankEvidenceTarget,id:string,doc:string,download=false){return this.http.get(`${this.path(type,id)}/${doc}/content`,{params:{download:download?'1':'0'},responseType:'blob'});}
 archive(type:BankEvidenceTarget,id:string,doc:string,reason:string){return this.http.post(this.path(type,id)+`/${doc}/archive`,{reason});}
}
