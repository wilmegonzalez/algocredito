import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  requestId: string;
  ipAddress?: string;
  userAgent?: string;
  clientType?: 'WEB' | 'MOBILE';
}

const requestContext = new AsyncLocalStorage<RequestContext>();

export const runWithRequestContext = (
  context: RequestContext,
  next: () => void
): void => requestContext.run(context, next);

export const currentRequestContext = (): RequestContext | undefined =>
  requestContext.getStore();

export function setRequestClientType(clientType: 'web' | 'mobile' | undefined): void {
  const context = currentRequestContext();
  if (context) context.clientType = clientType === 'mobile' ? 'MOBILE' : 'WEB';
}
