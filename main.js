// @ts-check
// ACP Registry plugin: browse the agent catalog, add agents as saved ACP
// programs, and remove them again. All network and disk work is async; the
// page only draws the in-memory catalog below.

import { log, openPanel, openUrl } from 'kagan/host';
import { fail, next, reply } from 'kagan/jobs';
import { post } from 'kagan/panel';
import { list as listPrograms, remove as removeProgram, save as saveProgram } from 'kagan/programs';
import proc from 'process';
import { mkdir, readFile, writeFile } from 'fs/promises';
import {
  REGISTRY_URL,
  agentStatus,
  parseRegistry,
  selectDistribution,
} from './lib/registry.js';
import { validateIconUrl, validateSvgBytes } from './lib/svg.js';
import { iconRel, isFresh, readCache, writeCache, writeIcon } from './lib/store.js';

const PANEL = 'registry';
const fs = { mkdir, readFile, writeFile };
const dataDir = () => /** @type {{ dataDir?: string }} */ (proc).dataDir ?? '';

/**
 * Shared in-memory catalog. Page jobs and commands replace it, then poke the
 * open page through notify().
 * @typedef {import('./lib/registry.js').Agent} Agent
 * @typedef {import('./lib/registry.js').ProgramEntry} ProgramEntry
 * @typedef {{ agents: Agent[], skipped: number, fetchedAt: number, etag?: string,
 *   programs: ProgramEntry[], loading: boolean, error: string }} Catalog
 */

/** @type {Catalog} */
const catalog = {
  agents: [],
  skipped: 0,
  fetchedAt: 0,
  etag: undefined,
  programs: [],
  loading: false,
  error: '',
};

/** Agents with a row action in flight. @type {Set<string>} */
const busy = new Set();

/** Bumped on every notify so the page can ignore a stale state reply. */
let revision = 0;

function pageState() {
  return {
    rev: revision,
    agents: catalog.agents,
    skipped: catalog.skipped,
    fetchedAt: catalog.fetchedAt,
    programs: catalog.programs,
    loading: catalog.loading,
    error: catalog.error,
    busy: [...busy],
  };
}

function notify() {
  revision += 1;
  try {
    void post(PANEL, pageState()).catch(() => {});
  } catch (error) {
    log('error', error instanceof Error ? error.message : String(error));
  }
}

async function refreshPrograms() {
  catalog.programs = await listPrograms();
}

/** In-flight catalog load shared by concurrent callers. */
let inflight = null;
/** A refresh asked for while a load was running; reruns once it lands. */
let refreshQueued = false;

/**
 * Load the catalog: cache first (stale-while-revalidate), network when stale
 * or forced. Never throws; the page shows the error instead. Concurrent
 * callers share one load instead of returning early with an empty catalog.
 * @param {{ refresh?: boolean }} [options]
 */
export async function ensureCatalog(options = {}) {
  if (inflight) {
    if (options.refresh) refreshQueued = true;
    return inflight;
  }
  inflight = loadCatalog(!!options.refresh);
  try {
    await inflight;
  } finally {
    inflight = null;
    if (refreshQueued) {
      refreshQueued = false;
      await ensureCatalog({ refresh: true });
    }
  }
}

/** @param {boolean} refresh */
async function loadCatalog(refresh) {
  if (catalog.agents.length > 0 && !refresh && isFresh({ fetchedAt: catalog.fetchedAt })) {
    return;
  }
  catalog.loading = true;
  catalog.error = '';
  notify();
  try {
    const cached = await readCache(fs, dataDir());
    await refreshPrograms();
    if (cached && cached.agents.length > 0) {
      catalog.agents = cached.agents;
      catalog.fetchedAt = cached.fetchedAt;
      catalog.etag = cached.etag;
      notify();
    }
    if (!refresh && isFresh(cached)) return;
    const headers = cached?.etag ? { 'If-None-Match': cached.etag } : {};
    const response = await fetch(REGISTRY_URL, { headers });
    if (response.status === 304 && cached) {
      catalog.agents = cached.agents;
      catalog.fetchedAt = Date.now();
      await writeCache(fs, dataDir(), {
        fetchedAt: catalog.fetchedAt,
        etag: cached.etag,
        agents: cached.agents,
      });
      return;
    }
    if (!response.ok) {
      if (cached && cached.agents.length > 0) {
        catalog.error = `Refresh failed (HTTP ${response.status}); showing cached list.`;
        return;
      }
      throw new Error(`registry fetch failed: HTTP ${response.status}`);
    }
    const { agents, skipped } = parseRegistry(await response.text());
    catalog.agents = agents;
    catalog.skipped = skipped.length;
    catalog.fetchedAt = Date.now();
    const etag = readHeader(response.headers, 'etag');
    catalog.etag = etag ?? undefined;
    await writeCache(fs, dataDir(), {
      fetchedAt: catalog.fetchedAt,
      etag: catalog.etag,
      agents,
    });
    if (skipped.length > 0) log('warn', `skipped ${skipped.length} malformed registry entries`);
  } catch (error) {
    catalog.error = error instanceof Error ? error.message : String(error);
    if (catalog.agents.length === 0) log('error', catalog.error);
  } finally {
    catalog.loading = false;
    notify();
  }
}

/**
 * Add one agent: cache its icon when possible, then save the command line as
 * an ACP program. A bad icon never blocks the add; the save without icon
 * still draws the letter fallback.
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function addAgent(id) {
  const agent = catalog.agents.find((entry) => entry.id === id);
  if (!agent) throw new Error(`unknown agent ${id}; refresh the list first`);
  const picked = selectDistribution(agent);
  if (!picked.line) throw new Error(`agent ${id} has no usable distribution`);
  let icon;
  if (agent.icon) {
    try {
      validateIconUrl(agent.icon);
      const response = await fetch(agent.icon);
      if (!response.ok) throw new Error(`icon fetch failed: HTTP ${response.status}`);
      const svg = validateSvgBytes(new Uint8Array(await response.arrayBuffer()));
      await writeIcon(fs, dataDir(), agent.id, svg);
      icon = iconRel(agent.id);
    } catch (error) {
      log('warn', `icon for ${id} skipped: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (icon) {
    await saveProgram({ name: agent.name, line: picked.line, acp: true, icon });
  } else {
    await saveProgram({ name: agent.name, line: picked.line, acp: true });
  }
  await refreshPrograms();
  notify();
  return `Added ${agent.name} (${picked.runner}).${icon ? '' : ' No icon; using the letter mark.'}`;
}

/**
 * Remove one added agent. kagan asks the person before deleting, so this
 * waits for that approval like every other program removal.
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function removeAgent(id) {
  const agent = catalog.agents.find((entry) => entry.id === id);
  const status = agent ? agentStatus(agent, catalog.programs) : null;
  const savedById = catalog.programs.find(
    (entry) => entry.source === 'saved' && entry.label === id,
  );
  const name = status?.savedName ?? savedById?.label ?? agent?.name ?? id;
  await removeProgram(name);
  await refreshPrograms();
  notify();
  return `Asked to remove ${name}.`;
}

/** @param {string[]} argv */
export function parseListArgs(argv) {
  const args = { refresh: false };
  for (const arg of argv) {
    if (arg === '--refresh') args.refresh = true;
    else return { usage: `unknown option ${arg}` };
  }
  return args;
}

/**
 * @param {Agent} agent
 * @returns {string}
 */
function rowFor(agent) {
  const status = agentStatus(agent, catalog.programs);
  return `${agent.id}\t${agent.name}\t${agent.version}\t${status.runner}\t${status.status}`;
}

/** @param {import('kagan/jobs').Job} job */
async function handleCli(job) {
  const argv = Array.isArray(job.argv) ? job.argv.map(String) : [];
  if (job.command === 'list') {
    const args = parseListArgs(argv);
    if ('usage' in args) {
      return { exitCode: 2, stdout: '', stderr: `usage: kg acp-registry list [--refresh]\n${args.usage}\n` };
    }
    await ensureCatalog({ refresh: args.refresh });
    if (catalog.error && catalog.agents.length === 0) {
      return { exitCode: 1, stdout: '', stderr: `${catalog.error}\n` };
    }
    const rows = catalog.agents.map(rowFor);
    return { exitCode: 0, stdout: `id\tname\tversion\trunner\tstatus\n${rows.join('\n')}\n`, stderr: '' };
  }
  if (job.command === 'add') {
    if (argv.length !== 1) {
      return { exitCode: 2, stdout: '', stderr: 'usage: kg acp-registry add <agent-id>\n' };
    }
    await ensureCatalog();
    try {
      return { exitCode: 0, stdout: `${await addAgent(argv[0])}\n`, stderr: '' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, stdout: '', stderr: `${message}\n` };
    }
  }
  if (job.command === 'remove') {
    if (argv.length !== 1) {
      return { exitCode: 2, stdout: '', stderr: 'usage: kg acp-registry remove <agent-id>\n' };
    }
    await ensureCatalog();
    try {
      return { exitCode: 0, stdout: `${await removeAgent(argv[0])}\n`, stderr: '' };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, stdout: '', stderr: `${message}\n` };
    }
  }
  return { exitCode: 2, stdout: '', stderr: `unknown command ${job.command}\n` };
}

/**
 * @param {string} id
 * @param {() => Promise<unknown>} work
 */
function runRowAction(id, work) {
  busy.add(id);
  notify();
  void (async () => {
    try {
      await work();
    } catch (error) {
      catalog.error = error instanceof Error ? error.message : String(error);
    } finally {
      busy.delete(id);
      notify();
    }
  })();
}

/** @param {unknown} raw */
async function handlePage(raw) {
  const request = /** @type {{ type?: unknown, id?: unknown, url?: unknown }} */ (
    raw && typeof raw === 'object' ? raw : {}
  );
  if (request.type === 'state') {
    void ensureCatalog();
    return pageState();
  }
  if (request.type === 'refresh') {
    void ensureCatalog({ refresh: true });
    return null;
  }
  if (request.type === 'add' || request.type === 'remove') {
    const id = typeof request.id === 'string' ? request.id : '';
    if (!id) throw new Error(`${request.type} needs an agent id`);
    if (request.type === 'add') runRowAction(id, () => addAgent(id));
    else runRowAction(id, () => removeAgent(id));
    return null;
  }
  if (request.type === 'openUrl') {
    await openUrl(typeof request.url === 'string' ? request.url : '');
    return null;
  }
  throw new Error(`Unknown page message ${String(request.type)}`);
}

/** @param {import('kagan/jobs').Job} job */
async function handle(job) {
  if (job.kind === 'command' && job.command === 'open') {
    void ensureCatalog();
    await openPanel(PANEL);
    return null;
  }
  if (job.kind === 'command' && job.command === 'refresh') {
    void ensureCatalog({ refresh: true });
    await openPanel(PANEL);
    return null;
  }
  if (job.kind === 'page') return handlePage(job.message);
  if (job.kind === 'cli') return handleCli(job);
  throw new Error(`Unknown job ${job.kind}`);
}

/**
 * Read a header from either a Fetch Headers object or a plain object map.
 * @param {any} headers
 * @param {string} name
 * @returns {string | null}
 */
function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const value = headers[key];
      return typeof value === 'string' ? value : null;
    }
  }
  return null;
}

for (;;) {
  const job = await next();
  handle(job).then(
    (value) => reply(job.id, value === undefined ? null : value),
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      log('error', message);
      fail(job.id, message);
    },
  );
}
