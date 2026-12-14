// @ts-check
// ACP Registry plugin: browse the agent catalog, add agents as saved ACP
// programs, and remove them again. All network and disk work is async; the
// panel render only reads the in-memory catalog below.

import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { ErrorAlert, Input, InputState, KgButton, Spinner } from 'gpui-component';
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

/**
 * Quiet inline status pill — omitted for plain `available` rows so the list
 * stays calm and scannable like kagan's native pages.
 * @param {'built-in' | 'added' | 'update-available' | 'available'} status
 * @param {Record<string, any>} colors
 */
function statusPill(status, colors) {
  if (status === 'available') return null;
  const label =
    status === 'built-in' ? 'Built-in' : status === 'added' ? 'Installed' : 'Update available';
  const color =
    status === 'added'
      ? colors.primary
      : status === 'update-available'
        ? colors.warning ?? colors.primary
        : colors.muted_foreground;
  return div()
    .px(6)
    .py(1)
    .rounded(4)
    .bg(colors.secondary)
    .text_size(11)
    .font_medium()
    .text_color(color)
    .child(label);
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

const FILTERS = /** @type {const} */ ([
  { id: 'all', label: 'All' },
  { id: 'installed', label: 'Installed' },
  { id: 'npx', label: 'npx' },
  { id: 'uvx', label: 'uvx' },
  { id: 'binary', label: 'Binary' },
]);

export class RegistryPanel extends View {
  /** @param {import('gpui-shell').Props | undefined} _props @param {import('gpui-kit').AsyncContext} cx */
  init(_props, cx) {
    this.search = InputState('Search agents');
    this.query = '';
    /** @type {'all' | 'installed' | 'npx' | 'uvx' | 'binary'} */
    this.filter = 'all';
    /** @type {Set<string>} */
    this.busy = new Set();
    this.sync = () => cx.notify();
    watchCatalog(this.sync);
    void ensureCatalog();
  }

  /**
   * @param {string} id
   * @param {() => Promise<unknown>} work
   * @param {import('gpui-kit').AsyncContext} cx
   */
  runRowAction(id, work, cx) {
    this.busy.add(id);
    cx.notify();
    cx.spawn(async () => {
      try {
        await work();
      } catch (error) {
        catalog.error = error instanceof Error ? error.message : String(error);
      } finally {
        this.busy.delete(id);
        notify();
      }
    });
  }

  /**
   * @param {Agent} agent
   * @param {Record<string, any>} colors
   */
  row(agent, colors) {
    const status = agentStatus(agent, catalog.programs);
    const busy = this.busy.has(agent.id);
    const pill = statusPill(status.status, colors);
    const titleRow = h_flex()
      .id(`registry-name-${agent.id}`)
      .items_center()
      .gap(8)
      .child(
        div()
          .id(`registry-title-${agent.id}`)
          .text_size(14)
          .font_medium()
          .text_color(colors.foreground)
          .child(agent.name),
      )
      .child(
        div()
          .text_size(11)
          .text_color(colors.muted_foreground)
          .child(`v${agent.version} · ${status.runner}`),
      );
    if (pill) titleRow.child(pill);

    const left = v_flex()
      .flex_1()
      .min_w_0()
      .gap(4)
      .child(titleRow);

    if (agent.description) {
      left.child(
        div()
          .id(`registry-desc-${agent.id}`)
          .text_size(12)
          .text_color(colors.muted_foreground)
          .whitespace_normal()
          .child(agent.description),
      );
    }

    const canAdd =
      status.line !== null && (status.runner !== 'binary' || binaryOnPath(agent));
    if (status.line) {
      left.child(
        div()
          .id(`registry-line-${agent.id}`)
          .text_size(11)
          .text_color(colors.muted_foreground)
          .child(status.line),
      );
    } else if (status.status === 'available' || status.status === 'built-in') {
      left.child(
        div()
          .id(`registry-binary-${agent.id}`)
          .text_size(11)
          .text_color(colors.muted_foreground)
          .child('Binary distribution — install from repository'),
      );
    }

    if (
      (status.status === 'added' || status.status === 'update-available') &&
      status.runner !== 'binary'
    ) {
      const saved = catalog.programs.find(
        (entry) => entry.source === 'saved' && entry.label === status.savedName,
      );
      if (saved && !saved.installed) {
        const tool = status.runner === 'npx' ? 'Node.js (npx)' : 'uv (uvx)';
        left.child(
          div()
            .id(`registry-hint-${agent.id}`)
            .text_size(11)
            .text_color(colors.warning ?? colors.primary)
            .child(`Install ${tool} to run this agent.`),
        );
      }
    }

    const actions = [];
    if ((status.status === 'available' || status.status === 'built-in') && canAdd) {
      actions.push(
        new KgButton(`registry-add-${agent.id}`)
          .label(status.status === 'built-in' ? 'Add copy' : 'Add')
          .secondary()
          .size('small')
          .loading(busy)
          .on_click((_event, clickCx) => {
            this.runRowAction(agent.id, () => addAgent(agent.id), clickCx);
          }),
      );
    }
    if (status.status === 'added' || status.status === 'update-available') {
      if (status.status === 'update-available' && status.line !== null) {
        actions.push(
          new KgButton(`registry-update-${agent.id}`)
            .label('Update')
            .primary()
            .size('small')
            .loading(busy)
            .on_click((_event, clickCx) => {
              this.runRowAction(agent.id, () => addAgent(agent.id), clickCx);
            }),
        );
      }
      actions.push(
        new KgButton(`registry-remove-${agent.id}`)
          .label('Remove')
          .ghost()
          .size('small')
          .loading(busy)
          .on_click((_event, clickCx) => {
            this.runRowAction(agent.id, () => removeAgent(agent.id), clickCx);
          }),
      );
    }
    if (agent.repository) {
      const repository = agent.repository;
      actions.push(
        new KgButton(`registry-repo-${agent.id}`)
          .label('Repo')
          .ghost()
          .size('small')
          .on_click(() => {
            void openUrl(repository);
          }),
      );
    }

    return h_flex()
      .id(`registry-card-${agent.id}`)
      .w_full()
      .py(12)
      .gap(16)
      .items_start()
      .justify_between()
      .border_b_1()
      .border_color(colors.border)
      .child(left)
      .child(
        h_flex()
          .id(`registry-actions-${agent.id}`)
          .flex_shrink_0()
          .items_center()
          .gap(6)
          .children(actions),
      );
  }

  /** @param {import('gpui-kit').AsyncContext} cx */
  render(cx) {
    const colors = cx.theme().colors;
    let installedCount = 0;
    for (const agent of catalog.agents) {
      const st = agentStatus(agent, catalog.programs).status;
      if (st === 'added' || st === 'update-available' || st === 'built-in') installedCount += 1;
    }

    const visible = filterAgents(catalog.agents, this.query).filter((agent) => {
      if (this.filter === 'all') return true;
      if (this.filter === 'installed') {
        const st = agentStatus(agent, catalog.programs).status;
        return st === 'added' || st === 'update-available' || st === 'built-in';
      }
      return selectDistribution(agent).runner === this.filter;
    });

    const summary =
      catalog.agents.length === 0
        ? 'Agent Client Protocol catalog'
        : this.query.trim() || this.filter !== 'all'
          ? `Showing ${visible.length} of ${catalog.agents.length} agents`
          : `${catalog.agents.length} agents · ${installedCount} installed`;

    const filters = FILTERS.map((entry) =>
      new KgButton(`registry-filter-${entry.id}`)
        .label(entry.label)
        .ghost()
        .size('small')
        .selected(this.filter === entry.id)
        .on_click((_event, clickCx) => {
          this.filter = entry.id;
          clickCx.notify();
        }),
    );

    const inner = v_flex()
      .w_full()
      .max_w(760)
      .gap(12)
      .child(
        h_flex()
          .id('registry-header')
          .w_full()
          .items_center()
          .justify_between()
          .gap(12)
          .child(
            v_flex()
              .gap(2)
              .child(
                div()
                  .text_size(18)
                  .font_semibold()
                  .text_color(colors.foreground)
                  .child('ACP Registry'),
              )
              .child(
                div()
                  .text_size(12)
                  .text_color(colors.muted_foreground)
                  .child(summary),
              ),
          )
          .child(
            new KgButton('registry-refresh')
              .label('Refresh')
              .ghost()
              .size('small')
              .loading(catalog.loading)
              .on_click((_event, clickCx) => {
                clickCx.spawn(() => ensureCatalog({ refresh: true }));
              }),
          ),
      )
      .child(
        div()
          .id('registry-toolbar')
          .w_full()
          .child(
            new Input(this.search)
              .aria_label('Search agents')
              .w_full()
              .on_change((_event, changeCx) => {
                this.query = this.search.value();
                changeCx.notify();
              }),
          ),
      )
      .child(
        h_flex()
          .id('registry-filters')
          .w_full()
          .items_center()
          .gap(4)
          .pb(4)
          .border_b_1()
          .border_color(colors.border)
          .children(filters),
      );

    if (catalog.loading && catalog.agents.length === 0) {
      inner.child(
        h_flex()
          .py(24)
          .items_center()
          .gap(8)
          .child(new Spinner())
          .child(div().text_size(13).text_color(colors.muted_foreground).child('Loading agents…')),
      );
    } else if (catalog.error && catalog.agents.length === 0) {
      inner.child(
        new ErrorAlert('registry-error', catalog.error).title('Registry unavailable'),
      );
    } else {
      if (catalog.error) {
        inner.child(new ErrorAlert('registry-stale', catalog.error).title('Showing cached list'));
      }
      if (visible.length === 0) {
        inner.child(
          div()
            .id('registry-empty')
            .py(24)
            .text_size(13)
            .text_color(colors.muted_foreground)
            .child('No agents match your filter.'),
        );
      } else {
        const list = v_flex().id('registry-list').w_full();
        for (const agent of visible) list.child(this.row(agent, colors));
        inner.child(list);
      }
    }

    return v_flex()
      .id('registry')
      .size_full()
      .overflow_y_scroll()
      .items_center()
      .px(24)
      .py(20)
      .child(inner);
  }
}
