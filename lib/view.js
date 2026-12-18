// @ts-check
// Pure view model for the ACP Registry page: the summary line, filter chips
// and one row per visible agent with its status, hint and actions. No DOM or
// host imports, so node --test covers every branch.

import { agentStatus, filterAgents, selectDistribution } from './registry.js';

/** @typedef {import('./registry.js').Agent} Agent */
/** @typedef {import('./registry.js').ProgramEntry} ProgramEntry */
/** @typedef {'all' | 'installed' | 'npx' | 'uvx' | 'binary'} FilterId */

export const FILTERS = /** @type {const} */ ([
  { id: 'all', label: 'All' },
  { id: 'installed', label: 'Installed' },
  { id: 'npx', label: 'npx' },
  { id: 'uvx', label: 'uvx' },
  { id: 'binary', label: 'Binary' },
]);

/**
 * Quiet inline status pill — omitted for plain `available` rows so the list
 * stays calm and scannable.
 * @param {'built-in' | 'added' | 'update-available' | 'available'} status
 * @returns {{ label: string } | null}
 */
function statusPill(status) {
  if (status === 'available') return null;
  const label =
    status === 'built-in' ? 'Built-in' : status === 'added' ? 'Installed' : 'Update available';
  return { label };
}

/**
 * v1 installs nothing from archives; an Add button for a binary agent only
 * makes sense when its command already resolves on PATH (via programs.list).
 * @param {Agent} agent
 * @param {ProgramEntry[]} programs
 * @returns {boolean}
 */
export function binaryOnPath(agent, programs) {
  const cmd = agent.distribution?.binary?.cmd;
  if (!cmd) return false;
  const base = String(cmd).split(/[\\/]/).pop();
  if (!base) return false;
  return programs.some(
    (entry) => entry.installed && String(entry.command).split(/[\\/]/).pop() === base,
  );
}

/**
 * @typedef {{
 *   id: string, name: string, version: string, description: string,
 *   runner: string, line: string, binaryNote: string,
 *   status: 'built-in' | 'added' | 'update-available' | 'available',
 *   pill: { label: string } | null, hint: string, busy: boolean,
 *   meta: string, showAdd: boolean, addLabel: string, addName: string,
 *   showUpdate: boolean, updateLabel: string, updateName: string,
 *   showRemove: boolean, removeLabel: string, removeName: string,
 *   repository: string | null, repoName: string,
 * }} RowModel
 *
 * @typedef {{
 *   summary: string, empty: string, rows: RowModel[], total: number, visible: number,
 *   installed: number,
 *   filters: { id: FilterId, label: string, selected: boolean }[],
 * }} ViewModel
 */

/**
 * @param {Agent} agent
 * @param {ProgramEntry[]} programs
 * @param {Record<string, string>} busy
 * @returns {RowModel}
 */
function rowModel(agent, programs, busy) {
  const status = agentStatus(agent, programs);
  const canAdd =
    status.line !== null && (status.runner !== 'binary' || binaryOnPath(agent, programs));
  const action = busy[agent.id];
  const adding = action === 'add';
  const removing = action === 'remove';
  let hint = '';
  if (
    (status.status === 'added' || status.status === 'update-available') &&
    status.runner !== 'binary'
  ) {
    const saved = programs.find(
      (entry) => entry.source === 'saved' && entry.label === status.savedName,
    );
    if (saved && !saved.installed) {
      const tool = status.runner === 'npx' ? 'Node.js (npx)' : 'uv (uvx)';
      hint = `Install ${tool} to run this agent.`;
    }
  }
  const binaryNote =
    status.line === null && (status.status === 'available' || status.status === 'built-in')
      ? 'Binary distribution — install from repository'
      : '';
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    description: agent.description ?? '',
    runner: status.runner,
    line: status.line ?? '',
    binaryNote,
    status: status.status,
    pill: statusPill(status.status),
    hint,
    busy: adding || removing,
    meta: `v${agent.version} · ${status.runner}`,
    showAdd: (status.status === 'available' || status.status === 'built-in') && canAdd,
    addLabel: adding ? 'Adding…' : status.status === 'built-in' ? 'Add copy' : 'Add',
    addName: adding
      ? `Adding ${agent.name}`
      : status.status === 'built-in'
        ? `Add a copy of ${agent.name}`
        : `Add ${agent.name}`,
    showUpdate: status.status === 'update-available' && status.line !== null,
    updateLabel: adding ? 'Updating…' : 'Update',
    updateName: adding ? `Updating ${agent.name}` : `Update ${agent.name}`,
    showRemove: status.status === 'added' || status.status === 'update-available',
    removeLabel: removing ? 'Removing…' : 'Remove',
    removeName: removing ? `Removing ${agent.name}` : `Remove ${agent.name}`,
    repository: agent.repository ?? null,
    repoName: `Open ${agent.name} repository`,
  };
}

/**
 * @param {{ agents?: Agent[], programs?: ProgramEntry[], query?: string,
 *   filter?: FilterId, busy?: Record<string, string> }} [input]
 * @returns {ViewModel}
 */
export function viewModel(input = {}) {
  const agents = Array.isArray(input.agents) ? input.agents : [];
  const programs = Array.isArray(input.programs) ? input.programs : [];
  const query = typeof input.query === 'string' ? input.query : '';
  const filter = /** @type {FilterId} */ (input.filter ?? 'all');
  const busy =
    input.busy && typeof input.busy === 'object' && !Array.isArray(input.busy) ? input.busy : {};

  let installed = 0;
  for (const agent of agents) {
    const status = agentStatus(agent, programs).status;
    if (status === 'added' || status === 'update-available' || status === 'built-in') {
      installed += 1;
    }
  }
  const visible = filterAgents(agents, query).filter((agent) => {
    if (filter === 'all') return true;
    if (filter === 'installed') {
      const status = agentStatus(agent, programs).status;
      return status === 'added' || status === 'update-available' || status === 'built-in';
    }
    return selectDistribution(agent).runner === filter;
  });
  const summary =
    agents.length === 0
      ? 'Agent Client Protocol catalog'
      : query.trim() || filter !== 'all'
        ? `Showing ${visible.length} of ${agents.length} agents`
        : `${agents.length} agents · ${installed} installed`;
  const empty =
    agents.length === 0
      ? 'No agents in the catalog yet. Refresh to try again.'
      : 'No agents match your filter.';
  return {
    summary,
    empty,
    rows: visible.map((agent) => rowModel(agent, programs, busy)),
    total: agents.length,
    visible: visible.length,
    installed,
    filters: FILTERS.map((entry) => ({ ...entry, selected: filter === entry.id })),
  };
}
