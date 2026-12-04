import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { authenticatedTransfer, invalidateAuthRequests, request, setTokenRefreshHandler, setUnauthorizedHandler } from '../src/services/api';
import { clearStreamUrlsCache, requestCachedStreamUrls } from '../src/services/stream-urls-cache';
beforeEach(() => invalidateAuthRequests());

test('resposta atrasada nunca usa a credencial da próxima conta', async () => {
  const original = global.fetch;
  let complete!: (r: Response) => void;
  let calls = 0;
  let renewed = 0;
  global.fetch = async () => { calls++; return new Promise(resolve => { complete = resolve; }); };
  try {
    setTokenRefreshHandler(async () => { renewed++; return 'conta-A-nova'; });
    const old = request('https://a.invalid', '/private', 'conta-A');
    invalidateAuthRequests();
    setTokenRefreshHandler(async () => { renewed++; return 'conta-B'; });
    complete(new Response('{}', { status: 401 }));
    await assert.rejects(old, /cancelada/);
    assert.equal(calls, 1); assert.equal(renewed, 0);
  } finally { global.fetch = original; setTokenRefreshHandler(null); }
});

test('logout durante refresh impede retry e restauração da chamada antiga', async () => {
  const original = global.fetch;
  let complete!: (token: string) => void;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  global.fetch = async () => { calls++; return new Response('{}', { status: 401 }); };
  try {
    setTokenRefreshHandler(() => { started(); return new Promise(resolve => { complete = resolve; }); });
    const pending = request('https://a.invalid', '/private', 'old');
    await ready;
    invalidateAuthRequests(); complete('new');
    await assert.rejects(pending, /cancelada/); assert.equal(calls, 1);
  } finally { global.fetch = original; setTokenRefreshHandler(null); }
});

test('indisponibilidade na renovação preserva sessão', async () => {
  const original = global.fetch;
  let logouts = 0;
  global.fetch = async () => new Response('{}', { status: 401 });
  setUnauthorizedHandler(() => { logouts++; });
  setTokenRefreshHandler(async () => { throw new Error('offline'); });
  try {
    await assert.rejects(request('https://a.invalid', '/private', 'old'), /offline/);
    assert.equal(logouts, 0);
  } finally { global.fetch = original; setTokenRefreshHandler(null); setUnauthorizedHandler(null); }
});

test('URLs de vídeo renovam token e preservam erro HTTP', async () => {
  const original = global.fetch;
  const headers: string[] = [];
  global.fetch = async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    headers.push((init?.headers as Record<string, string>).Authorization);
    return headers.length === 1 ? new Response('{}', { status: 401 }) : new Response('{"ok":true}');
  };
  setTokenRefreshHandler(async () => 'new');
  try {
    const value = await requestCachedStreamUrls('https://a.invalid', 'camera', 'old');
    assert.deepEqual(value, { ok: true });
    assert.deepEqual(headers, ['Bearer old', 'Bearer new']);
    global.fetch = async () => new Response('{}', { status: 403 });
    await assert.rejects(requestCachedStreamUrls('https://a.invalid', 'other', 'old'), { status: 403 });
  } finally { clearStreamUrlsCache(); global.fetch = original; setTokenRefreshHandler(null); }
});

test('download nativo renova uma vez e não continua após logout', async () => {
  setTokenRefreshHandler(async () => 'renewed');
  const tokens: string[] = [];
  try {
    const result = await authenticatedTransfer('https://a.invalid', 'old', async token => {
      tokens.push(token); return { status: token === 'old' ? 401 : 200 };
    });
    assert.equal(result.status, 200); assert.deepEqual(tokens, ['old', 'renewed']);
    await assert.rejects(authenticatedTransfer('https://a.invalid', 'old', async () => {
      invalidateAuthRequests(); return { status: 401 };
    }), /cancelada/);
  } finally { setTokenRefreshHandler(null); }
});

test('tempo limite inclui renovação e bloqueia retry atrasado', async (t) => {
  let complete!: (token: string) => void;
  let started!: () => void;
  const refreshing = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  t.mock.method(global, 'fetch', async () => {
    calls++;
    return new Response('{}', { status: 401 });
  });
  setTokenRefreshHandler(() => {
    started();
    return new Promise(resolve => { complete = resolve; });
  });
  t.after(() => setTokenRefreshHandler(null));

  const pending = request('https://a.invalid', '/private', 'old', { timeoutMs: 50 });
  const rejection = assert.rejects(pending, /Tempo esgotado/);
  await refreshing;
  await rejection;
  complete('new');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
});

test('cancelar uma requisição durante refresh não interrompe as demais', async (t) => {
  let complete!: (token: string) => void;
  let started!: () => void;
  const refreshing = new Promise<void>(resolve => { started = resolve; });
  let renewals = 0;
  const calls: string[] = [];
  t.mock.method(global, 'fetch', async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const credential = (init?.headers as Record<string, string>).Authorization;
    calls.push(credential);
    return new Response('{}', { status: credential === 'Bearer old' ? 401 : 200 });
  });
  setTokenRefreshHandler(() => {
    renewals++;
    started();
    return new Promise(resolve => { complete = resolve; });
  });
  t.after(() => setTokenRefreshHandler(null));
  const controller = new AbortController();
  const first = request('https://a.invalid', '/first', 'old', { signal: controller.signal });
  const second = request('https://a.invalid', '/second', 'old');
  const rejection = assert.rejects(first, /cancelada/);
  await refreshing;
  controller.abort();
  await rejection;
  complete('new');
  await second;
  assert.equal(renewals, 1);
  assert.deepEqual(calls, ['Bearer old', 'Bearer old', 'Bearer new']);
});
