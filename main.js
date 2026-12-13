// @ts-check
// ACP Registry plugin: browse the agent catalog, add agents as saved ACP
// programs, and remove them again. All network and disk work is async; the
// panel render only reads the in-memory catalog below.

import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { ErrorAlert, InputState, KgButton, KgInput, Spinner, Tag } from 'gpui-component';
import { log, openPanel, openUrl } from 'kagan/host';
import { fail, next, reply } from 'kagan/jobs';
import { list as listPrograms, remove as removeProgram, save as saveProgram } from 'kagan/programs';
import proc from 'process';
import { mkdir, readFile, writeFile } from 'fs/promises';
import {
  REGISTRY_URL,
  agentStatus,
  filterAgents,
  parseRegistry,
  selectDistribution,
} from './lib/registry.js';
import { validateIconUrl, validateSvgBytes } from './lib/svg.js';
import { iconRel, isFresh, readCache, writeCache, writeIcon } from './lib/store.js';

const fs = { mkdir, readFile, writeFile };
const dataDir = () => /** @type {{ dataDir?: string }} */ (proc).dataDir ?? '';

/**
 * Shared in-memory catalog. Render reads it; jobs replace it, then poke every
 * open panel through notify().
 * @typedef {import('./lib/registry.js').Agent} Agent
 * @typedef {{ agents: Agent[], skipped: number, fetchedAt: number, etag?: string,
 *   programs: import('./lib/registry.js').ProgramEntry[],
 *   loading: boolean, error: string }} Catalog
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

/** @type {(() => void)[]} */
const watchers = [];

/** @param {() => void} fn */
export function watchCatalog(fn) {
  watchers.push(fn);
}

function notify() {
  for (const fn of [...watchers]) {
    try {
      fn();
    } catch (error) {
      // A closed panel's cx.notify() throws; drop it so one dead view cannot
      // log on every future refresh.
      watchers.splice(watchers.indexOf(fn), 1);
      log('error', error instanceof Error ? error.message : String(error));
    }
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
 * or forced. Never throws; the panel shows the error instead. Concurrent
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
    const etag = response.headers.get('etag');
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

/** @param {import('kagan/jobs').Job} job */
async function handle(job) {
  if (job.kind === 'command' && job.command === 'open') {
    void ensureCatalog();
    await openPanel('registry');
    return null;
  }
  if (job.kind === 'command' && job.command === 'refresh') {
    void ensureCatalog({ refresh: true });
    await openPanel('registry');
    return null;
  }
  if (job.kind === 'cli') return handleCli(job);
  throw new Error(`Unknown job ${job.kind}`);
}

export default class Plugin extends View {
  /** @param {import('gpui-shell').Props | undefined} _props @param {import('gpui-kit').AsyncContext} cx */
  init(_props, cx) {
    cx.spawn(async () => {
      for (;;) {
        const job = await next();
        handle(job).then(
          (value) => reply(job.id, value),
          (error) => {
            const message = error instanceof Error ? error.message : String(error);
            log('error', message);
            fail(job.id, message);
          },
        );
      }
    });
  }

  render() {
    return '';
  }
}

/** @param {'all' | 'npx' | 'uvx' | 'binary'} runner */
function runnerTag(runner) {
  return new Tag().variant('info').child(runner);
}

/**
 * @param {'built-in' | 'added' | 'update-available' | 'available'} status
 */
function statusTag(status) {
  const variant =
    status === 'built-in' ? 'success' : status === 'added' ? 'primary' : status === 'update-available' ? 'warning' : 'secondary';
  return new Tag().variant(variant).child(status);
}

/**
 * v1 installs nothing from archives; an Add button for a binary agent only
 * makes sense when its command already resolves on PATH (via programs.list).
 * @param {Agent} agent
 * @returns {boolean}
 */
function binaryOnPath(agent) {
  const cmd = agent.distribution?.binary?.cmd;
  if (!cmd) return false;
  const base = String(cmd).split(/[\\/]/).pop();
  if (!base) return false;
  return catalog.programs.some(
    (entry) => entry.installed && String(entry.command).split(/[\\/]/).pop() === base,
  );
}

export class RegistryPanel extends View {
  /** @param {import('gpui-shell').Props | undefined} _props @param {import('gpui-kit').AsyncContext} cx */
  init(_props, cx) {
    this.search = InputState.new('Search agents');
    this.query = '';
    this.runner = 'all';
    this.sync = () => cx.notify();
    this.search.on('change', (_event, changeCx) => {
      this.query = this.search.value();
      changeCx.notify();
    });
    watchCatalog(this.sync);
    void ensureCatalog();
  }

  /** @param {Agent} agent */
  card(agent) {
    const status = agentStatus(agent, catalog.programs);
    const rows = [
      h_flex()
        .id(`registry-name-${agent.id}`)
        .gap_1()
        .child(div().id(`registry-title-${agent.id}`).child(`${agent.name} ${agent.version}`))
        .child(runnerTag(status.runner))
        .child(statusTag(status.status)),
      div().id(`registry-desc-${agent.id}`).child(agent.description),
    ];
    if (status.line) {
      rows.push(div().id(`registry-line-${agent.id}`).child(status.line));
    }
    if ((status.status === 'added' || status.status === 'update-available') && status.runner !== 'binary') {
      const saved = catalog.programs.find(
        (entry) => entry.source === 'saved' && entry.label === status.savedName,
      );
      if (saved && !saved.installed) {
        const tool = status.runner === 'npx' ? 'Node.js (npx)' : 'uv (uvx)';
        rows.push(
          div().id(`registry-hint-${agent.id}`).child(`Install ${tool} to run this agent.`),
        );
      }
    }
    const actions = [];
    if (status.status === 'available' || status.status === 'built-in') {
      if (status.line === null || (status.runner === 'binary' && !binaryOnPath(agent))) {
        rows.push(
          div()
            .id(`registry-binary-${agent.id}`)
            .child('Binary distribution — install from repository'),
        );
      } else {
        actions.push(
          new KgButton(`registry-add-${agent.id}`)
            .label(status.status === 'built-in' ? 'Add anyway' : 'Add')
            .primary()
            .on_click((_event, clickCx) => {
              clickCx.spawn(async () => {
                try {
                  await addAgent(agent.id);
                } catch (error) {
                  catalog.error = error instanceof Error ? error.message : String(error);
                  notify();
                }
              });
            }),
        );
      }
    }
    if (status.status === 'added' || status.status === 'update-available') {
      if (status.status === 'update-available' && status.line !== null) {
        actions.push(
          new KgButton(`registry-update-${agent.id}`)
            .label('Update')
            .primary()
            .on_click((_event, clickCx) => {
              clickCx.spawn(async () => {
                try {
                  await addAgent(agent.id);
                } catch (error) {
                  catalog.error = error instanceof Error ? error.message : String(error);
                  notify();
                }
              });
            }),
        );
      }
      actions.push(
        new KgButton(`registry-remove-${agent.id}`)
          .label('Remove')
          .danger()
          .on_click((_event, clickCx) => {
            clickCx.spawn(async () => {
              try {
                await removeAgent(agent.id);
              } catch (error) {
                catalog.error = error instanceof Error ? error.message : String(error);
                notify();
              }
            });
          }),
      );
    }
    if (agent.repository) {
      const repository = agent.repository;
      actions.push(
        new KgButton(`registry-repo-${agent.id}`)
          .label('Open repo')
          .link()
          .on_click(() => {
            void openUrl(repository);
          }),
      );
    }
    rows.push(h_flex().id(`registry-actions-${agent.id}`).gap_1().children(actions));
    return v_flex().id(`registry-card-${agent.id}`).gap_1().children(rows);
  }

  render() {
    const filters = ['all', 'npx', 'uvx', 'binary'].map((runner) =>
      new KgButton(`registry-filter-${runner}`)
        .label(runner)
        .ghost()
        .selected(this.runner === runner)
        .on_click((_event, cx) => {
          this.runner = /** @type {'all' | 'npx' | 'uvx' | 'binary'} */ (runner);
          cx.notify();
        }),
    );
    const column = v_flex().id('registry').gap_2().p_4().overflow_y_scroll();
    column.child(
      h_flex()
        .id('registry-toolbar')
        .gap_1()
        .child(new KgInput(this.search).aria_label('Search agents'))
        .child(
          new KgButton('registry-refresh')
            .label('Refresh')
            .ghost()
            .loading(catalog.loading)
            .on_click((_event, cx) => {
              cx.spawn(() => ensureCatalog({ refresh: true }));
            }),
        ),
    );
    column.child(h_flex().id('registry-filters').gap_1().children(filters));
    if (catalog.loading && catalog.agents.length === 0) {
      return column.child(new Spinner()).child(div().child('Loading agents…'));
    }
    if (catalog.error && catalog.agents.length === 0) {
      return column.child(
        new ErrorAlert('registry-error', catalog.error).title('Registry unavailable'),
      );
    }
    const visible = filterAgents(catalog.agents, this.query).filter((agent) => {
      if (this.runner === 'all') return true;
      return selectDistribution(agent).runner === this.runner;
    });
    // Render reads the in-memory catalog only; every row is plain data.
    /** @type {any[]} */
    const kids = [];
    if (catalog.error) {
      kids.push(new ErrorAlert('registry-stale', catalog.error).title('Showing cached list'));
    }
    if (visible.length === 0) {
      kids.push(div().id('registry-empty').child('No agents match.'));
    } else {
      for (const agent of visible) kids.push(this.card(agent));
    }
    return column.children(kids);
  }
}
