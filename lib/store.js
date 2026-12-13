// @ts-check
// On-disk cache under the plugin data dir: one registry JSON file with a
// 24h stale-while-revalidate TTL, plus one validated SVG per added agent.
// The fs seam defaults to node:fs/promises so node --test can inject fakes.

import { AGENT_ID_RE, CACHE_TTL_MS } from './registry.js';

export const CACHE_FILE = 'registry-cache.json';
export const ICONS_DIR = 'icons';

/**
 * @typedef {import('./registry.js').Agent} Agent
 * @typedef {{ fetchedAt: number, etag?: string, agents: Agent[] }} CachePayload
 */

/** @param {string} dataDir */
export function cachePath(dataDir) {
  return `${dataDir}/${CACHE_FILE}`;
}

/**
 * Relative icon path for programs.save. The id check keeps it one flat
 * filename inside icons/, so a hostile registry id cannot escape dataDir.
 * @param {string} id
 * @returns {string}
 */
export function iconRel(id) {
  if (typeof id !== 'string' || !AGENT_ID_RE.test(id)) {
    throw new Error(`bad agent id ${JSON.stringify(id)}`);
  }
  return `${ICONS_DIR}/${id}.svg`;
}

/** @param {string} dataDir @param {string} id */
export function iconPath(dataDir, id) {
  return `${dataDir}/${iconRel(id)}`;
}

/**
 * Read and lightly validate the cache. Missing, corrupt, or shapeless files
 * read as null so the caller refetches instead of crashing.
 * @param {{ readFile: (path: string, encoding: string) => Promise<string> }} fs
 * @param {string} dataDir
 * @returns {Promise<CachePayload | null>}
 */
export async function readCache(fs, dataDir) {
  let text;
  try {
    text = await fs.readFile(cachePath(dataDir), 'utf8');
  } catch {
    return null;
  }
  try {
    const data = JSON.parse(text);
    if (typeof data !== 'object' || data === null || !Array.isArray(data.agents)) return null;
    if (typeof data.fetchedAt !== 'number') return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * @param {{ writeFile: (path: string, data: string) => Promise<void>,
 *   mkdir?: (path: string, opts: { recursive: boolean }) => Promise<unknown> }} fs
 * @param {string} dataDir
 * @param {CachePayload} payload
 */
export async function writeCache(fs, dataDir, payload) {
  if (!dataDir) return;
  await fs.mkdir?.(dataDir, { recursive: true });
  await fs.writeFile(cachePath(dataDir), JSON.stringify(payload));
}

/**
 * @param {CachePayload | null} cache
 * @param {number} [now]
 */
export function isFresh(cache, now = Date.now()) {
  if (!cache || typeof cache.fetchedAt !== 'number') return false;
  return now - cache.fetchedAt < CACHE_TTL_MS;
}

/**
 * @param {{ writeFile: (path: string, data: string | Uint8Array) => Promise<void>,
 *   mkdir: (path: string, opts: { recursive: boolean }) => Promise<unknown> }} fs
 * @param {string} dataDir
 * @param {string} id
 * @param {string} svgText already validated by lib/svg.js
 */
export async function writeIcon(fs, dataDir, id, svgText) {
  await fs.mkdir(`${dataDir}/${ICONS_DIR}`, { recursive: true });
  await fs.writeFile(iconPath(dataDir, id), svgText);
}
