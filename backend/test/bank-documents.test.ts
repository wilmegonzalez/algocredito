import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBankDocument} from '../src/modules/accounts/bank-document.service.js';
const pdf=Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');
test('bank evidence reuses file byte/MIME/extension validation',()=>{
 assert.equal(validateBankDocument(pdf,'recibo.pdf','application/pdf').mimeType,'application/pdf');
 assert.equal(validateBankDocument(Buffer.from([255,216,255,0,255,217]),'cheque.jpg','image/jpeg').extension,'jpg');
 assert.equal(validateBankDocument(Buffer.from('89504e470d0a1a0a','hex'),'cheque.png','image/png').extension,'png');
 for(const [body,name,mime] of [[pdf,'../recibo.pdf','application/pdf'],[pdf,'recibo.png','application/pdf'],[pdf,'recibo.pdf','image/png'],[Buffer.from('<html>bad</html>'),'recibo.pdf','application/pdf'],[Buffer.alloc(0),'empty.pdf','application/pdf']] as const)assert.throws(()=>validateBankDocument(body,name,mime));
 assert.throws(()=>validateBankDocument(Buffer.alloc(101*1024*1024),'grande.pdf','application/pdf'));
});
test('bank evidence refuses active/obfuscated/encrypted and compressed object PDFs',()=>{
 for(const token of ['/JS','/JavaScript','/J#61vaScript','/OpenAction','/AA','/Launch','/EmbeddedFile','/Encrypt','/ObjStm','/XFA'])assert.throws(()=>validateBankDocument(Buffer.from(`%PDF-1.4\n${token} test\n%%EOF`),'activo.pdf','application/pdf'));
 assert.throws(()=>validateBankDocument(Buffer.from('%PDF-1.4 invalid'),'cortado.pdf','application/pdf'));
});
