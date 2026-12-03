import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { auditRepository } from '../src/modules/audit/audit.repository.js';
import { getAuditLogs } from '../src/modules/audit/audit.service.js';

test('audit queries never overlap on the same PostgreSQL client', async () => {
  const originalWithTenant = auditRepository.withTenant.bind(auditRepository);
  let activeQueries = 0;
  let maximumConcurrentQueries = 0;
  const warnings: Error[] = [];
  const warningListener = (warning: Error) => {
    if (warning.message.includes('client.query()')) warnings.push(warning);
  };
  process.on('warning', warningListener);

  const client = {
    async query() {
      activeQueries += 1;
      maximumConcurrentQueries = Math.max(maximumConcurrentQueries, activeQueries);
      if (activeQueries > 1) {
        process.emitWarning(
          'Calling client.query() when the client is already executing a query is deprecated',
          'DeprecationWarning'
        );
      }
      await new Promise((resolve) => setImmediate(resolve));
      activeQueries -= 1;
      return {
        rowCount: 1,
        rows: [{
          total: 0,
          last24Hours: 0,
          accessEvents: 0,
          securityEvents: 0
        }]
      };
    }
  };

  try {
    auditRepository.withTenant = async (_tenantId, work) =>
      work(client as never);
    let responseBody: unknown;
    const headers = new Map<string, string>();
    let nextError: unknown;
    await getAuditLogs(
      {
        query: {},
        auth: {
          tenantId: '11111111-1111-4111-8111-111111111111',
          userId: '22222222-2222-4222-8222-222222222222'
        }
      } as unknown as Request,
      {
        setHeader(name: string, value: string) { headers.set(name, value); },
        json(body: unknown) {
          responseBody = body;
          return this;
        }
      } as unknown as Response,
      (error?: unknown) => {
        nextError = error;
      }
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(nextError, undefined);
    assert.ok(responseBody);
    assert.equal(headers.get('Cache-Control'), 'private, no-store');
    assert.equal(maximumConcurrentQueries, 1);
    assert.deepEqual(warnings, []);
  } finally {
    auditRepository.withTenant = originalWithTenant;
    process.off('warning', warningListener);
  }
});
