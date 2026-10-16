import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { list } from '../src/modules/numbering/numbering.controller.js';
import { numberingRepository } from '../src/modules/numbering/numbering.repository.js';
test('schema pendiente produce aviso controlado; otros errores conservan su diagnóstico',async()=>{
  const original=numberingRepository.withTenant;
  const req={auth:{tenantId:'synthetic',userId:'synthetic',role:'OWNER',permissions:['*']}} as unknown as Request;
  try {
    for(const code of ['42P01','42703','XX000']) {
      const failure=Object.assign(new Error('commercial_numbering_formats missing'),{code});
      numberingRepository.withTenant=async()=>{throw failure;};
      let captured: unknown;
      await list(req,{} as Response,error=>{captured=error;});
      if(code==='XX000') assert.equal(captured,failure);
      else {
        assert.equal((captured as {code:string}).code,'NUMBERING_UPGRADE_REQUIRED');
        assert.equal((captured as {status:number}).status,503);
        assert.doesNotMatch((captured as Error).message,/commercial_numbering_formats/);
      }
    }
  }finally{numberingRepository.withTenant=original;}
});
