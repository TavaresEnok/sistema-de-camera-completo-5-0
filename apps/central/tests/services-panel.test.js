'use strict';

// Lógica de estado do painel "Serviços do servidor" (aba Manutenção). As
// funções vivem no index.html; aqui são extraídas e executadas isoladas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PANEL = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

function fonte(nome) {
  const inicio = PANEL.indexOf(`function ${nome}(`);
  assert.ok(inicio > -1, `função ${nome} não encontrada`);
  const proxima = PANEL.indexOf('\n      function ', inicio + 1);
  return PANEL.slice(inicio, proxima);
}
function bloco(declaracao) {
  const inicio = PANEL.indexOf(declaracao);
  assert.ok(inicio > -1, `${declaracao} não encontrado`);
  return PANEL.slice(inicio, PANEL.indexOf('\n      ];', inicio) + 9);
}
const ctx = vm.createContext({ Date });
vm.runInContext([bloco('const SERVICE_CATALOG = ['), fonte('timeAgo'), fonte('serviceRuntime'), fonte('serviceState'),
  'this.SERVICE_CATALOG = SERVICE_CATALOG; this.serviceRuntime = serviceRuntime; this.serviceState = serviceState;'].join('\n'), ctx);
const { SERVICE_CATALOG, serviceRuntime, serviceState } = ctx;
const entry = (name) => SERVICE_CATALOG.find((svc) => svc.name === name);
const online = (infraHealth) => ({ status: 'ONLINE', metrics: { infraHealth } });

test('banco e Redis nunca oferecem reinício remoto; os demais usam só ações da fila', () => {
  assert.equal(entry('vms-postgres').action, null);
  assert.equal(entry('vms-redis').action, null);
  const permitidas = new Set(Object.keys(require('../src/operations').ACTIONS));
  for (const svc of SERVICE_CATALOG) if (svc.action) assert.ok(permitidas.has(svc.action), svc.action);
});

test('com a lista de serviços do watchdog novo, travado e parado ficam em vermelho', () => {
  const runtime = serviceRuntime(online({ status: 'degraded', stale: false, issues: ['container:vms-api:running|unhealthy'], services: [
    { name: 'vms-api', state: 'running', health: 'unhealthy', startedAt: new Date().toISOString(), restartCount: 2 },
    { name: 'vms-ai-service', state: 'exited', health: 'none', startedAt: null, restartCount: 0 },
    { name: 'vms-web', state: 'running', health: 'healthy', startedAt: new Date().toISOString(), restartCount: 0 },
  ] }));
  assert.deepEqual([serviceState(entry('vms-api'), runtime).tone, serviceState(entry('vms-api'), runtime).text], ['bad', 'Travado']);
  assert.equal(serviceState(entry('vms-ai-service'), runtime).text, 'Parado');
  assert.equal(serviceState(entry('vms-web'), runtime).tone, 'ok');
});

test('watchdog antigo, só com issues, ainda marca o serviço com problema', () => {
  const runtime = serviceRuntime(online({ status: 'degraded', stale: false, issues: ['container:vms-mediamtx:exited|none', 'web:unreachable'] }));
  assert.equal(serviceState(entry('vms-mediamtx'), runtime).tone, 'bad');
  assert.equal(serviceState(entry('vms-web'), runtime).tone, 'bad');
  assert.equal(serviceState(entry('vms-api'), runtime).tone, 'ok');
});

test('sem comunicação ou com watchdog parado o painel não afirma que está tudo bem', () => {
  const offline = serviceRuntime({ status: 'OFFLINE', metrics: { infraHealth: { stale: false, issues: [] } } });
  const stale = serviceRuntime(online({ stale: true, issues: [] }));
  const missing = serviceRuntime({ status: 'ONLINE', metrics: {} });
  for (const runtime of [offline, stale, missing]) {
    assert.equal(runtime.known, false);
    assert.equal(serviceState(entry('vms-api'), runtime).tone, 'neutral');
  }
});

test('o painel bloqueia nova ação enquanto outra está pendente e confirma na API', () => {
  const corpo = fonte('renderServicesPanel');
  assert.match(corpo, /!agentOnline \|\| Boolean\(active\) \|\| Boolean\(recent\)/);
  assert.match(fonte('queueOperation'), /body: JSON\.stringify\(\{ action, confirmation \}\)/);
});
