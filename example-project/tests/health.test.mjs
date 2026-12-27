import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/app.mjs';

test('l\'app risponde su /health', async () => {
  const app = await startApp();
  try {
    const res = await fetch(`${app.url}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    await app.close();
  }
});
