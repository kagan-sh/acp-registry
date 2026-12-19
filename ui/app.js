// @ts-check
// The ACP Registry page: draws the catalog the plugin sends and forwards row
// actions. The page asks once for state and then listens for plugin pushes; it
// never polls.

import { FILTERS, viewModel } from '../lib/view.js';

/** @typedef {import('../lib/registry.js').Agent} Agent */
/** @typedef {import('../lib/registry.js').ProgramEntry} ProgramEntry */
/** @typedef {import('../lib/view.js').FilterId} FilterId */
/** @typedef {import('../lib/view.js').RowModel} RowModel */
/** @typedef {import('../lib/view.js').ViewModel} ViewModel */
/** @typedef {{ rev: number, agents: Agent[], programs: ProgramEntry[],
 *   loading: boolean, error: string, busy: Record<string, string> }} State */

/** @type {State} */
let state = { rev: -1, agents: [], programs: [], loading: true, error: '', busy: {} };
/** @type {string} */
let query = '';
/** @type {FilterId} */
let filter = 'all';
/** @type {string} */
let requestError = '';
/** @type {string} */
let renderedRows = '';
/** @type {string} */
let renderedNotices = '';

const summary = /** @type {HTMLElement} */ (document.getElementById('registry-summary'));
const refresh = /** @type {HTMLButtonElement} */ (document.getElementById('registry-refresh'));
const search = /** @type {HTMLInputElement} */ (document.getElementById('registry-search'));
const filters = /** @type {HTMLElement} */ (document.getElementById('registry-filters'));
const notices = /** @type {HTMLElement} */ (document.getElementById('registry-notices'));
const list = /** @type {HTMLElement} */ (document.getElementById('registry-list'));

/** @type {Map<string, HTMLButtonElement>} */
const filterButtons = new Map();
for (const entry of FILTERS) {
  const node = document.createElement('button');
  node.type = 'button';
  node.id = `registry-filter-${entry.id}`;
  node.className = 'kagan-button filter';
  node.textContent = entry.label;
  node.dataset.focusKey = node.id;
  node.addEventListener('click', () => {
    filter = entry.id;
    render();
  });
  filterButtons.set(entry.id, node);
  filters.append(node);
}

refresh.addEventListener('click', () => {
  send({ type: 'refresh' });
});

search.addEventListener('input', () => {
  query = search.value;
  render();
});

/**
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [text]
 */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** @param {unknown} error */
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** @param {unknown} value @returns {value is State} */
function isState(value) {
  if (!value || typeof value !== 'object') return false;
  const candidate = /** @type {Record<string, unknown>} */ (value);
  return (
    typeof candidate.rev === 'number' &&
    Array.isArray(candidate.agents) &&
    Array.isArray(candidate.programs) &&
    typeof candidate.busy === 'object' &&
    candidate.busy !== null &&
    !Array.isArray(candidate.busy) &&
    typeof candidate.loading === 'boolean' &&
    typeof candidate.error === 'string'
  );
}

/** @param {State} next */
function accept(next) {
  if (next.rev < state.rev) return;
  state = next;
  requestError = '';
  render();
}

/** @param {unknown} raw */
function send(message) {
  requestError = '';
  window.kagan.request(message).catch((error) => {
    requestError = errorText(error);
    render();
  });
}

/** @param {ViewModel} model */
function render(model = viewModel({ agents: state.agents, programs: state.programs, query, filter, busy: state.busy })) {
  summary.textContent = model.summary;
  refresh.disabled = state.loading;
  refresh.setAttribute('aria-busy', state.loading ? 'true' : 'false');
  for (const entry of model.filters) {
    const node = filterButtons.get(entry.id);
    if (!node) continue;
    node.setAttribute('aria-pressed', entry.selected ? 'true' : 'false');
  }
  renderNotices(model);
  renderRows(model);
}

/** @param {ViewModel} model */
function renderNotices(model) {
  const alerts = [];
  if (requestError) alerts.push(['registry-request-error', 'Registry unavailable', requestError]);
  if (state.loading && state.agents.length === 0) {
    alerts.push(['loading']);
  } else if (state.error && state.agents.length === 0) {
    alerts.push(['registry-error', 'Registry unavailable', state.error]);
  } else {
    if (state.error) alerts.push(['registry-stale', 'Showing cached list', state.error]);
    if (model.rows.length === 0) alerts.push(['empty', model.empty]);
  }
  const key = JSON.stringify(alerts);
  if (key === renderedNotices) return;
  renderedNotices = key;
  const nodes = [];
  for (const item of alerts) {
    if (item[0] === 'loading') {
      const row = el('div', 'loading-row');
      const status = el('span', 'kagan-status', 'Loading agents…');
      status.dataset.status = 'starting';
      row.append(status);
      nodes.push(row);
    } else if (item[0] === 'empty') {
      const empty = el('div', 'kagan-empty', item[1] ?? '');
      empty.id = 'registry-empty';
      nodes.push(empty);
    } else {
      const card = el('div', 'notice error');
      card.id = item[0];
      card.setAttribute('role', 'alert');
      card.append(el('div', 'notice-title', item[1] ?? ''), el('div', 'notice-body', item[2] ?? ''));
      nodes.push(card);
    }
  }
  notices.replaceChildren(...nodes);
}

/**
 * @param {string} id
 * @param {string} label
 * @param {string} name
 * @param {string} className
 * @param {boolean} busy
 * @param {() => void} onClick
 */
function actionButton(id, label, name, className, busy, onClick) {
  const node = document.createElement('button');
  node.type = 'button';
  node.id = id;
  node.className = `kagan-button ${className}`.trim();
  node.textContent = label;
  node.setAttribute('aria-label', name);
  node.dataset.focusKey = id;
  node.disabled = busy;
  if (busy) node.setAttribute('aria-busy', 'true');
  node.addEventListener('click', onClick);
  return node;
}

/** @param {RowModel} row */
function rowNode(row) {
  const card = el('div', 'agent-row');
  card.id = `registry-card-${row.id}`;
  card.dataset.agent = row.id;
  const main = el('div', 'agent-main');
  const titleRow = el('div', 'title-row');
  const name = el('div', 'agent-name', row.name);
  name.id = `registry-name-${row.id}`;
  const meta = el('span', 'meta', row.meta);
  titleRow.append(name, meta);
  if (row.pill) {
    titleRow.append(el('span', `kagan-chip pill pill-${row.status}`, row.pill.label));
  }
  main.append(titleRow);
  if (row.description) {
    const description = el('div', 'description', row.description);
    description.id = `registry-desc-${row.id}`;
    main.append(description);
  }
  if (row.line) {
    const line = el('div', 'line command', row.line);
    line.id = `registry-line-${row.id}`;
    main.append(line);
  } else if (row.binaryNote) {
    const note = el('div', 'line', row.binaryNote);
    note.id = `registry-binary-${row.id}`;
    main.append(note);
  }
  if (row.hint) {
    const hint = el('div', 'hint', row.hint);
    hint.id = `registry-hint-${row.id}`;
    main.append(hint);
  }
  const actions = el('div', 'actions');
  actions.id = `registry-actions-${row.id}`;
  if (row.showAdd) {
    actions.append(
      actionButton(
        `registry-add-${row.id}`,
        row.addLabel,
        row.addName,
        '',
        row.busy,
        () => send({ type: 'add', id: row.id }),
      ),
    );
  }
  if (row.showUpdate) {
    actions.append(
      actionButton(
        `registry-update-${row.id}`,
        row.updateLabel,
        row.updateName,
        'primary',
        row.busy,
        () => send({ type: 'add', id: row.id }),
      ),
    );
  }
  if (row.showRemove) {
    actions.append(
      actionButton(
        `registry-remove-${row.id}`,
        row.removeLabel,
        row.removeName,
        'ghost',
        row.busy,
        () => send({ type: 'remove', id: row.id }),
      ),
    );
  }
  if (row.repository) {
    const url = row.repository;
    actions.append(
      actionButton(`registry-repo-${row.id}`, 'Repo', row.repoName, 'ghost', false, () => {
        send({ type: 'openUrl', url });
      }),
    );
  }
  card.append(main, actions);
  return card;
}

/** @param {ViewModel} model */
function renderRows(model) {
  const key = JSON.stringify(model.rows);
  if (key === renderedRows) return;
  renderedRows = key;
  const focusedKey =
    document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focusKey : undefined;
  list.replaceChildren(...model.rows.map(rowNode));
  if (focusedKey) {
    const restored = list.querySelector(`[data-focus-key="${CSS.escape(focusedKey)}"]`);
    if (restored instanceof HTMLElement) restored.focus({ preventScroll: true });
  }
}

window.addEventListener('kagan', (event) => {
  const detail = /** @type {CustomEvent} */ (event).detail;
  if (isState(detail)) accept(detail);
});

window.kagan.request({ type: 'state' }).then(
  (value) => {
    if (isState(value)) accept(value);
  },
  (error) => {
    requestError = errorText(error);
    render();
  },
);

render();
