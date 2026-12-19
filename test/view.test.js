// @ts-check
// lib/view.js: summary, filter chips, row statuses, hints and actions.
// Run with: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILTERS, binaryOnPath, viewModel } from '../lib/view.js';

/** @param {object} fields */
const agent = (fields = {}) => ({
  id: 'demo-agent',
  name: 'Demo Agent',
  version: '1.2.3',
  description: 'Runs demos over ACP.',
  repository: 'https://example.com/demo',
  icon: null,
  distribution: { npx: { package: '@demo/agent', args: ['--acp'] } },
  ...fields,
});

/** @param {object} fields */
const saved = (fields = {}) => ({
  command: 'npx -y @demo/agent --acp',
  label: 'Demo Agent',
  source: 'saved',
  installed: true,
  acp: true,
  ...fields,
});

test('summary starts as the catalog line and counts installed agents', () => {
  assert.equal(viewModel({}).summary, 'Agent Client Protocol catalog');
  const agents = [
    agent(),
    agent({ id: 'other', name: 'Other', distribution: { uvx: { package: 'other' } } }),
    agent({ id: 'bin', name: 'Bin', distribution: { binary: { cmd: 'bin' } } }),
  ];
  const model = viewModel({ agents, programs: [] });
  assert.equal(model.summary, '3 agents · 0 installed');
  assert.equal(model.total, 3);
  assert.equal(model.visible, 3);
  assert.equal(model.installed, 0);

  const installed = viewModel({
    agents,
    programs: [saved({ command: 'uvx other', label: 'Other' })],
  });
  assert.equal(installed.installed, 1);
  assert.equal(installed.summary, '3 agents · 1 installed');
});

test('a search or filter says how many agents remain', () => {
  const agents = [
    agent(),
    agent({
      id: 'other',
      name: 'Other',
      description: 'Nothing alike',
      distribution: { uvx: { package: 'other' } },
    }),
  ];
  assert.equal(viewModel({ agents, query: 'alike' }).summary, 'Showing 1 of 2 agents');
  assert.equal(viewModel({ agents, query: '  ' }).summary, '2 agents · 0 installed');
  assert.equal(viewModel({ agents, filter: 'uvx' }).summary, 'Showing 1 of 2 agents');
  assert.equal(viewModel({ agents, filter: 'npx' }).summary, 'Showing 1 of 2 agents');
  assert.equal(viewModel({ agents, filter: 'binary' }).summary, 'Showing 0 of 2 agents');
  assert.deepEqual(
    viewModel({ agents, filter: 'uvx' }).filters,
    FILTERS.map((entry) => ({ ...entry, selected: entry.id === 'uvx' })),
  );
});

test('an empty catalog is explained separately from a filter with no matches', () => {
  assert.equal(viewModel({}).empty, 'No agents in the catalog yet. Refresh to try again.');
  assert.equal(
    viewModel({ agents: [agent()], query: 'nothing-like-this' }).empty,
    'No agents match your filter.',
  );
  assert.equal(
    viewModel({ agents: [agent()], filter: 'binary' }).empty,
    'No agents match your filter.',
  );
});

test('the installed filter shows built-in, added and updateable agents only', () => {
  const agents = [
    agent({ id: 'builtin', name: 'Built In' }),
    agent({ id: 'added', name: 'Added' }),
    agent({ id: 'update', name: 'Update', distribution: { uvx: { package: 'update' } } }),
    agent({ id: 'free', name: 'Free', distribution: { binary: { cmd: 'free' } } }),
  ];
  const programs = [
    { command: 'builtin', label: 'Built In', source: 'known', installed: true, acp: true },
    saved({ label: 'Added' }),
    saved({
      command: 'uvx old',
      label: 'Update',
      installed: true,
    }),
  ];
  const model = viewModel({ agents, programs, filter: 'installed' });
  assert.deepEqual(
    model.rows.map((row) => row.id),
    ['builtin', 'added', 'update'],
  );
});

test('rows carry status pills and the actions for each state', () => {
  const programs = [
    { command: 'builtin', label: 'Built In', source: 'known', installed: true, acp: true },
  ];
  const available = viewModel({ agents: [agent()], programs: [] }).rows[0];
  assert.equal(available.status, 'available');
  assert.equal(available.pill, null);
  assert.equal(available.meta, 'v1.2.3 · npx');
  assert.equal(available.line, 'npx -y @demo/agent --acp');
  assert.equal(available.showAdd, true);
  assert.equal(available.addLabel, 'Add');
  assert.equal(available.addName, 'Add Demo Agent');
  assert.equal(available.updateLabel, 'Update');
  assert.equal(available.updateName, 'Update Demo Agent');
  assert.equal(available.removeLabel, 'Remove');
  assert.equal(available.removeName, 'Remove Demo Agent');
  assert.equal(available.showUpdate, false);
  assert.equal(available.showRemove, false);
  assert.equal(available.repository, 'https://example.com/demo');
  assert.equal(available.repoName, 'Open Demo Agent repository');

  const builtIn = viewModel({
    agents: [agent({ id: 'builtin', name: 'Built In' })],
    programs,
  }).rows[0];
  assert.equal(builtIn.status, 'built-in');
  assert.deepEqual(builtIn.pill, { label: 'Built-in' });
  assert.equal(builtIn.showAdd, true);
  assert.equal(builtIn.addLabel, 'Add copy');
  assert.equal(builtIn.addName, 'Add a copy of Built In');

  const added = viewModel({ agents: [agent()], programs: [saved()] }).rows[0];
  assert.equal(added.status, 'added');
  assert.deepEqual(added.pill, { label: 'Installed' });
  assert.equal(added.showAdd, false);
  assert.equal(added.showUpdate, false);
  assert.equal(added.showRemove, true);

  const update = viewModel({
    agents: [agent()],
    programs: [saved({ command: 'npx -y @demo/agent --old' })],
  }).rows[0];
  assert.equal(update.status, 'update-available');
  assert.deepEqual(update.pill, { label: 'Update available' });
  assert.equal(update.showUpdate, true);
  assert.equal(update.showRemove, true);

  const adding = viewModel({
    agents: [agent()],
    programs: [],
    busy: { [agent().id]: 'add' },
  }).rows[0];
  assert.equal(adding.busy, true);
  assert.equal(adding.addLabel, 'Adding…');
  assert.equal(adding.addName, 'Adding Demo Agent');

  const updating = viewModel({
    agents: [agent()],
    programs: [saved({ command: 'npx -y @demo/agent --old' })],
    busy: { [agent().id]: 'add' },
  }).rows[0];
  assert.equal(updating.busy, true);
  assert.equal(updating.updateLabel, 'Updating…');
  assert.equal(updating.updateName, 'Updating Demo Agent');
  assert.equal(updating.removeLabel, 'Remove');
  assert.equal(updating.removeName, 'Remove Demo Agent');

  const removing = viewModel({
    agents: [agent()],
    programs: [saved()],
    busy: { [agent().id]: 'remove' },
  }).rows[0];
  assert.equal(removing.busy, true);
  assert.equal(removing.removeLabel, 'Removing…');
  assert.equal(removing.removeName, 'Removing Demo Agent');
});

test('a saved runner that is not installed says what to install', () => {
  const npx = viewModel({
    agents: [agent()],
    programs: [saved({ installed: false })],
  }).rows[0];
  assert.equal(npx.hint, 'Install Node.js (npx) to run this agent.');
  const uvxAgent = agent({ distribution: { uvx: { package: 'demo' } } });
  const uvx = viewModel({
    agents: [uvxAgent],
    programs: [saved({ command: 'uvx demo', installed: false })],
  }).rows[0];
  assert.equal(uvx.hint, 'Install uv (uvx) to run this agent.');
  const installed = viewModel({ agents: [agent()], programs: [saved()] }).rows[0];
  assert.equal(installed.hint, '');
});

test('binary rows only offer Add when the command is already on PATH', () => {
  const platform = agent({
    id: 'platform',
    distribution: { binaryPlatform: true },
  });
  const archived = viewModel({ agents: [platform], programs: [] }).rows[0];
  assert.equal(archived.line, '');
  assert.equal(archived.binaryNote, 'Binary distribution — install from repository');
  assert.equal(archived.showAdd, false);

  const flat = agent({
    id: 'flat',
    distribution: { binary: { cmd: 'demo-bin', args: ['--acp'] } },
  });
  assert.equal(binaryOnPath(flat, []), false);
  const missing = viewModel({ agents: [flat], programs: [] }).rows[0];
  assert.equal(missing.line, 'demo-bin --acp');
  assert.equal(missing.binaryNote, '');
  assert.equal(missing.showAdd, false);

  const present = viewModel({
    agents: [flat],
    programs: [
      { command: '/usr/local/bin/demo-bin', label: 'Demo', source: 'saved', installed: true },
    ],
  }).rows[0];
  assert.equal(binaryOnPath(flat, [{ command: '/usr/local/bin/demo-bin', installed: true }]), true);
  assert.equal(present.showAdd, true);
});

test('rows keep untrusted text out of the model markup', () => {
  const hostile = agent({
    id: 'hostile',
    name: '<img src=x onerror=alert(1)>',
    description: '<script>alert(1)</script>',
    repository: null,
  });
  const row = viewModel({ agents: [hostile], programs: [] }).rows[0];
  assert.equal(row.name, '<img src=x onerror=alert(1)>');
  assert.equal(row.description, '<script>alert(1)</script>');
  assert.equal(row.repository, null);
});
