import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

test('desligar e religar push durante o registro preserva a última escolha', async (t) => {
  const nodeModule = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const originalLoad = nodeModule._load;
  nodeModule._load = (id, ...args) => {
    if (id === 'react-native') return { Platform: { OS: 'android' } };
    if (id === 'expo-device') return { isDevice: true };
    if (id === 'expo-notifications') return {
      setNotificationHandler() {},
      setNotificationChannelAsync: async () => undefined,
      AndroidImportance: { MAX: 5 },
      AndroidNotificationVisibility: { PRIVATE: 0 },
      getPermissionsAsync: async () => ({ granted: true }),
      getDevicePushTokenAsync: async () => ({ data: 'token-fixture' }),
    };
    return originalLoad.call(nodeModule, id, ...args);
  };
  const { registerForPush, unregisterFromPush } = await import('../src/services/push')
    .finally(() => { nodeModule._load = originalLoad; });

  let finishRegistration!: () => void;
  let registrationStarted!: () => void;
  const blocked = new Promise<void>(resolve => { finishRegistration = resolve; });
  const started = new Promise<void>(resolve => { registrationStarted = resolve; });
  const operations: string[] = [];
  t.mock.method(global, 'fetch', async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(_url).endsWith('/revoke')) return new Response('{}');
    operations.push(init?.method ?? '');
    if (operations.length === 1) {
      registrationStarted();
      await blocked;
      return new Response('{"revocationReceipt":"old-receipt"}');
    }
    return new Response('{}');
  });
  const apiUrl = 'https://push.test';
  const controller = new AbortController();
  const first = registerForPush(apiUrl, 'user-token', controller.signal);
  await started;
  controller.abort();
  const disable = unregisterFromPush(apiUrl, 'user-token');
  const enable = registerForPush(apiUrl, 'user-token');
  assert.deepEqual(operations, ['POST']);
  finishRegistration();
  assert.equal(await first, null);
  await disable;
  assert.equal(await enable, 'fcm:token-fixture');
  assert.deepEqual(operations, ['POST', 'DELETE', 'POST']);
});
