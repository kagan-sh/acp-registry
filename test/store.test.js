// lib/store.js: icon path confinement, cache TTL, and corrupt JSON fallback.
// Run with: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ID_RE, CACHE_TTL_MS } from '../lib/registry.js';
import { cachePath, iconPath, iconRel, isFresh, readCache, writeCache } from '../lib/store.js';

test('icon paths stay one flat file inside icons/', () => {
  assert.equal(iconRel('demo-agent'), 'icons/demo-agent.svg');
  assert.equal(iconPath('/data', 'demo-agent'), '/data/icons/demo-agent.svg');
  for (const bad of ['../x', '..', '/etc/passwd', 'a/b', 'A B', '', 'a_b', '.hidden', 42, null]) {
    assert.throws(() => iconRel(bad), /bad agent id/, JSON.stringify(bad));
  }
  assert.ok(AGENT_ID_RE.test('demo-agent'));
});

test('cache entries go stale after 24 hours', () => {
  assert.equal(CACHE_TTL_MS, 24 * 60 * 60 * 1000);
  const now = Date.now();
  assert.equal(isFresh({ fetchedAt: now }, now), true);
  assert.equal(isFresh({ fetchedAt: now - CACHE_TTL_MS + 1000 }, now), true);
  assert.equal(isFresh({ fetchedAt: now - CACHE_TTL_MS - 1 }, now), false);
  assert.equal(isFresh(null), false);
  assert.equal(isFresh({}), false);
  assert.equal(isFresh({ fetchedAt: 'yesterday' }), false);
});

test('missing, corrupt, or shapeless caches read as null', async () => {
  const missing = { readFile: async () => Promise.reject(new Error('ENOENT')) };
  assert.equal(await readCache(missing, '/data'), null);
  const corrupt = { readFile: async () => 'not json{{' };
  assert.equal(await readCache(corrupt, '/data'), null);
  const shapeless = { readFile: async () => JSON.stringify({ nope: true }) };
  assert.equal(await readCache(shapeless, '/data'), null);
  const noAgents = { readFile: async () => JSON.stringify({ fetchedAt: 1 }) };
  assert.equal(await readCache(noAgents, '/data'), null);
  const payload = { fetchedAt: 123, agents: [] };
  const good = { readFile: async () => JSON.stringify(payload) };
  assert.deepEqual(await readCache(good, '/data'), payload);
});

test('writeCache skips an empty dataDir and makes the dir otherwise', async () => {
  let writes = 0;
  const noop = { writeFile: async () => Promise.reject(new Error('must not write')) };
  await writeCache(noop, '', { fetchedAt: 1, agents: [] });
  assert.equal(writes, 0);
  const seen = {};
  const fs = {
    mkdir: async (path, opts) => {
      seen.mkdir = path;
      assert.deepEqual(opts, { recursive: true });
    },
    writeFile: async (path, data) => {
      seen.write = path;
      writes += 1;
      assert.match(data, /"agents":\[\]/);
    },
  };
  await writeCache(fs, '/data', { fetchedAt: 1, agents: [] });
  assert.equal(seen.mkdir, '/data');
  assert.equal(seen.write, cachePath('/data'));
  assert.equal(writes, 1);
});
