import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeInfraServices } from '../src/cloud-connector/infra-services.helper';

test('o heartbeat repassa só serviços vms-* com estados conhecidos', () => {
  const result = sanitizeInfraServices([
    { name: 'vms-api', state: 'running', health: 'unhealthy', startedAt: '2026-12-03T14:11:25.648123456Z', restartCount: 3 },
    { name: 'vms-redis', state: 'exited', health: 'none', startedAt: '0001-01-01T00:00:00Z', restartCount: 0 },
    { name: 'vms-web', state: 'missing', health: 'none', startedAt: null, restartCount: null },
    { name: 'postgres; rm -rf /', state: 'running' },
    { name: 'vms-ai-service', state: '<script>', health: 'weird', startedAt: 'ontem', restartCount: -2, env: 'SECRET=1' },
  ]);
  assert.deepEqual(result, [
    { name: 'vms-api', state: 'running', health: 'unhealthy', startedAt: '2026-12-03T14:11:25.648Z', restartCount: 3 },
    { name: 'vms-redis', state: 'exited', health: 'none', startedAt: null, restartCount: 0 },
    { name: 'vms-web', state: 'missing', health: 'none', startedAt: null, restartCount: null },
    { name: 'vms-ai-service', state: 'unknown', health: 'none', startedAt: null, restartCount: null },
  ]);
});

test('watchdog antigo, sem services, continua aceito', () => {
  assert.deepEqual(sanitizeInfraServices(undefined), []);
  assert.deepEqual(sanitizeInfraServices({}), []);
});
