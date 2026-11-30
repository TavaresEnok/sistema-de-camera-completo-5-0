'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startCentral } = require('./helpers/central-server');

test('corpo lento não ocupa a fila de mutações e readiness continua real', async (t) => {
  const central = await startCentral({ DRAC_CENTRAL_BODY_TIMEOUT_MS: '1000' });
  t.after(() => central.stop());
  let slow;
  const pending = new Promise((resolve, reject) => {
    slow = http.request(`${central.base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '100' },
    }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    slow.on('error', reject);
    slow.write('{');
  });
  t.after(() => slow.destroy());
  await new Promise(resolve => setTimeout(resolve, 100));
  const [ready, installations] = await Promise.all([
    fetch(`${central.base}/api/ready`),
    fetch(`${central.base}/api/admin/installations`, { headers: central.adminHeaders() }),
  ]);
  assert.equal(ready.status, 200);
  assert.equal(installations.status, 200);
  assert.equal(await pending, 408);
});

test('POST /api/agent/backup aceita payload binário acima do limite JSON sem passar por readBody', async (t) => {
  const central = await startCentral();
  t.after(() => central.stop());
  const created = await fetch(`${central.base}/api/admin/provision`, {
    method: 'POST',
    headers: central.adminHeaders(),
    body: JSON.stringify({ installationId: 'backup-bin-test', customerName: 'Cliente Teste' }),
  });
  assert.equal(created.status, 201);
  const provisioned = await created.json();
  const instId = provisioned.installation?.id || provisioned.installationId || 'backup-bin-test';
  const licenseKey = provisioned.licenseKey || provisioned.installation?.licenseKey;
  const payload = Buffer.concat([Buffer.from('PGDMP\x01\x0f\x00'), Buffer.alloc(2 * 1024 * 1024, 0xab)]);
  const res = await fetch(`${central.base}/api/agent/backup`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-drac-installation-id': instId,
      'x-drac-license-key': licenseKey,
    },
    body: payload,
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.bytes, payload.length);
});
