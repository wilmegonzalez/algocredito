import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Qué trabajo en segundo plano está corriendo, para el diagnóstico.
 *
 * Las peticiones HTTP llevan `requestId`; los trabajos no tienen ninguno, y
 * una transacción lenta suya salía en el registro con `requestId: null` y
 * nada más. Con esto se anota el nombre del trabajo, la operación y la
 * empresa en curso.
 */
export interface WorkerContext {
  worker: string;
  operation?: string;
  tenantId?: string;
}

const workerContext = new AsyncLocalStorage<WorkerContext>();

export const runWithWorkerContext = <T>(context: WorkerContext, work: () => Promise<T>): Promise<T> =>
  workerContext.run(context, work);

export const currentWorkerContext = (): WorkerContext | undefined => workerContext.getStore();

/** Anota la empresa u operación en curso dentro de la pasada actual. */
export function annotateWorkerContext(patch: Partial<WorkerContext>): void {
  const context = workerContext.getStore();
  if (context) Object.assign(context, patch);
}
