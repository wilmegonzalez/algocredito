import type { RequestHandler } from 'express';
import * as service from './numbering.service.js';
const handle = (action: typeof service.list | typeof service.preview | typeof service.update): RequestHandler => async (req, res, next) => {
  try { res.json(await action(req)); } catch (error) {
    const e=error as {code?: string; message?: string};
    if (['42P01','42703'].includes(e.code ?? '') && /commercial_numbering|sequence_start|sequence_period|sequence_generation|generation/.test(e.message ?? ''))
      next(Object.assign(new Error('Las numeraciones requieren actualizar la base de datos. Solicita al administrador aplicar los upgrades pendientes.'),{status:503,code:'NUMBERING_UPGRADE_REQUIRED'}));
    else next(error);
  }
};
export const list = handle(service.list);
export const preview = handle(service.preview);
export const update = handle(service.update);
