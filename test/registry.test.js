// Catalog parsing, sanitization, distribution choice, quoting, and status.
// Run with: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_ID_RE,
  SAVED_NAME_MAX,
  agentStatus,
  filterAgents,
  isPlatformBinaryDist,
  parseRegistry,
  quoteArg,
  sanitizeName,
  selectDistribution,
  validateAgent,
} from '../lib/registry.js';

/** @param {object} fields */
const agent = (fields = {}) => ({
  id: 'demo-agent',
  name: 'Demo Agent',
  version: '1.2.3',
  description: 'Runs demos over ACP.',
  repository: 'https://example.com/demo',
  icon: 'https://cdn.agentclientprotocol.com/icons/demo.svg',
  distribution: { npx: { package: '@demo/agent', args: ['--acp'] } },
  ...fields,
});

/** @param {string} id */
const known = (id, extra = {}) => ({
  command: id,
  label: id,
  source: 'known',
  installed: true,
  acp: true,
  ...extra,
});

test('a valid agent passes validation unchanged', () => {
  const entry = validateAgent(agent());
  assert.equal(entry.id, 'demo-agent');
  assert.equal(entry.name, 'Demo Agent');
  assert.equal(entry.distribution.npx?.package, '@demo/agent');
});

test('registry ids are lowercase slugs', () => {
  assert.ok(AGENT_ID_RE.test('claude-code'));
  for (const bad of ['Claude', '1agent', '-agent', 'agent_x', '', 42, null]) {
    assert.throws(() => validateAgent(agent({ id: bad })), /bad agent id/);
  }
});

test('malformed entries are rejected with a reason', () => {
  assert.throws(() => validateAgent(null), /must be an object/);
  assert.throws(() => validateAgent(agent({ name: '   ' })), /empty name/);
  assert.throws(() => validateAgent(agent({ version: '' })), /no version/);
  assert.throws(() => validateAgent(agent({ description: 42 })), /no description/);
  assert.throws(() => validateAgent(agent({ repository: 'http://example.com/x' })), /https/);
  assert.throws(() => validateAgent(agent({ distribution: {} })), /no usable distribution/);
  assert.throws(() => validateAgent(agent({ distribution: { npx: {} } })), /bad npx/);
  assert.throws(
    () => validateAgent(agent({ distribution: { binary: { cmd: '' } } })),
    /bad binary/,
  );
});

test('parseRegistry keeps good agents and counts the skipped ones', () => {
  const text = JSON.stringify({
    agents: [agent(), { id: 'Broken entry' }, agent({ id: 'second', name: 'Second' })],
  });
  const { agents, skipped } = parseRegistry(text);
  assert.deepEqual(
    agents.map((entry) => entry.id),
    ['demo-agent', 'second'],
  );
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].index, 1);
  assert.match(skipped[0].error, /bad agent id/);
});

test('parseRegistry accepts a bare array and refuses a shapeless document', () => {
  assert.equal(parseRegistry(JSON.stringify([agent()])).agents.length, 1);
  assert.throws(() => parseRegistry('not json'), /not valid JSON/);
  assert.throws(() => parseRegistry(JSON.stringify({ nope: true })), /no agents array/);
});

test('names are sanitized to 40 printable chars', () => {
  assert.equal(SAVED_NAME_MAX, 40);
  assert.equal(sanitizeName('  Padded Name  '), 'Padded Name');
  assert.equal(sanitizeName('a⁠b‮c'), 'abc');
  assert.equal(sanitizeName(' '), '');
  const long = sanitizeName('x'.repeat(100));
  assert.equal(long.length, 40);
  assert.throws(() => validateAgent(agent({ name: ' ' })), /empty name/);
});

test('names truncate by scalar value without splitting surrogate pairs', () => {
  const emojis = sanitizeName('🎉'.repeat(100));
  assert.equal(Array.from(emojis).length, 40);
  assert.equal(emojis, '🎉'.repeat(40));
});

test('npx wins over uvx wins over binary', () => {
  const both = agent({
    distribution: {
      npx: { package: '@demo/npx' },
      uvx: { package: 'demo-uvx' },
      binary: { cmd: 'demo-bin' },
    },
  });
  assert.equal(selectDistribution(both).runner, 'npx');
  assert.match(selectDistribution(both).line ?? '', /^npx -y /);

  const uvxFirst = agent({
    distribution: { uvx: { package: 'demo-uvx' }, binary: { cmd: 'demo-bin' } },
  });
  assert.equal(selectDistribution(uvxFirst).runner, 'uvx');
  assert.match(selectDistribution(uvxFirst).line ?? '', /^uvx /);

  const binaryOnly = agent({ distribution: { binary: { cmd: 'demo-bin' } } });
  assert.equal(selectDistribution(binaryOnly).runner, 'binary');
  assert.equal(selectDistribution(binaryOnly).line, 'demo-bin');

  assert.deepEqual(selectDistribution({ distribution: {} }).runner, 'none');
});

test('command lines carry the package and args in order', () => {
  const picked = selectDistribution(
    agent({ distribution: { npx: { package: '@demo/agent', args: ['--acp', '--model', 'x'] } } }),
  );
  assert.equal(picked.line, 'npx -y @demo/agent --acp --model x');
  const uvx = selectDistribution(agent({ distribution: { uvx: { package: 'demo' } } }));
  assert.equal(uvx.line, 'uvx demo');
});

test('quoting keeps one token one token and refuses control bytes', () => {
  assert.equal(quoteArg('plain'), 'plain');
  assert.equal(quoteArg('@demo/agent'), '@demo/agent');
  assert.equal(quoteArg('a b'), '"a b"');
  assert.equal(quoteArg(''), '""');
  // split_program never unescapes, so a double quote means single-quote wrap.
  assert.equal(quoteArg('say "hi"'), `'say "hi"'`);
  assert.equal(quoteArg("it's"), `"it's"`);
  assert.equal(quoteArg('back\\slash'), '"back\\slash"');
  for (const bad of ['a\nb', 'a\rb', 'a\x00b', 'a\x1fb', 'a\x7fb']) {
    assert.throws(() => quoteArg(bad), /control character/);
  }
  assert.throws(() => quoteArg(42), /must be a string/);
});

// JS mirror of kagan's split_program (crates/domain/src/program.rs): quotes
// toggle on ' or ", backslash is an ordinary char, and adjacent quoted runs
// join into one word.
function splitWords(line) {
  const words = [];
  let word = null;
  let quote = null;
  for (const ch of line) {
    if (quote !== null && ch === quote) quote = null;
    else if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
      if (word === null) word = '';
    } else if (quote === null && /\s/u.test(ch)) {
      if (word !== null) {
        words.push(word);
        word = null;
      }
    } else {
      if (word === null) word = '';
      word += ch;
    }
  }
  if (quote !== null) throw new Error('unfinished quote');
  if (word !== null) words.push(word);
  return words;
}

test('quoted lines round-trip through split_program rules', () => {
  assert.deepEqual(splitWords('"a b" c'), ['a b', 'c']);
  assert.deepEqual(splitWords(`'a"b'`), ['a"b']);
  assert.deepEqual(splitWords('a"b c"d'), ['ab cd']);
  assert.deepEqual(splitWords('""'), ['']);
  const samples = [
    'plain',
    '@demo/agent',
    'a b',
    '',
    'say "hi"',
    'say "hi there"',
    "it's",
    'back\\slash',
    'C:\\Program Files\\app',
    '"',
    "'",
    `a"b'c`,
    '   ',
    'héllo wörld 🎉',
    '; rm -rf /',
    '--flag=value,other',
  ];
  for (const sample of samples) {
    assert.deepEqual(splitWords(quoteArg(sample)), [sample], JSON.stringify(sample));
  }
  const argv = ['npx', '-y', '@demo/agent', '--opt', 'say "hi" there', "it's", 'back\\slash'];
  assert.deepEqual(
    splitWords(argv.map(quoteArg).join(' ')),
    argv,
  );
});

test('control chars and blank package/cmd are rejected', () => {
  for (const bad of ['a\x00b', 'a\nb', 'a\x1fb', 'a\x7fb', '   ', '\t']) {
    assert.throws(
      () => validateAgent(agent({ distribution: { npx: { package: bad } } })),
      /bad npx/,
      JSON.stringify(bad),
    );
    assert.throws(
      () => validateAgent(agent({ distribution: { binary: { cmd: bad } } })),
      /bad binary/,
      JSON.stringify(bad),
    );
  }
  assert.doesNotThrow(() =>
    validateAgent(agent({ distribution: { npx: { package: 'my package' } } })),
  );
});

test('platform-keyed binary archives do not fail valid entries', () => {
  const platformBinary = {
    'darwin-aarch64': {
      archive: 'https://example.com/a.tar.gz',
      cmd: './agent',
      sha256: 'abc',
    },
    'linux-x86_64-musl': {
      archive: 'https://example.com/b.tar.gz',
      cmd: './agent',
      sha256: 'def',
    },
  };
  assert.equal(isPlatformBinaryDist(platformBinary), true);
  assert.equal(isPlatformBinaryDist({ cmd: 'demo-bin' }), false);
  assert.equal(isPlatformBinaryDist({}), false);
  assert.equal(isPlatformBinaryDist({ archive: 'x' }), false);
  const withNpx = validateAgent(
    agent({ distribution: { npx: { package: '@demo/agent' }, binary: platformBinary } }),
  );
  assert.equal(selectDistribution(withNpx).runner, 'npx');
  const binaryOnly = validateAgent(agent({ distribution: { binary: platformBinary } }));
  const picked = selectDistribution(binaryOnly);
  assert.equal(picked.runner, 'binary');
  assert.equal(picked.line, null);
  const flat = validateAgent(agent({ distribution: { binary: { cmd: 'demo-bin', args: ['--acp'] } } }));
  assert.equal(selectDistribution(flat).line, 'demo-bin --acp');
  assert.throws(
    () => validateAgent(agent({ distribution: { binary: { archive: 'x' } } })),
    /bad binary/,
  );
  assert.throws(() => validateAgent(agent({ distribution: { binary: {} } })), /bad binary/);
});

test('built-in agents are badged, not duplicated', () => {
  const entry = agent({ id: 'claude-code', name: 'Claude Code' });
  const programs = [known('claude', { label: 'Claude Code' })];
  const status = agentStatus(entry, programs);
  assert.equal(status.status, 'built-in');
});

test('added, updated, and available states come from saved programs', () => {
  const entry = agent();
  const line = selectDistribution(entry).line ?? '';
  assert.equal(agentStatus(entry, []).status, 'available');

  const added = agentStatus(entry, [
    { command: line, label: 'Demo Agent', source: 'saved', installed: true, acp: true },
  ]);
  assert.equal(added.status, 'added');

  const updated = agentStatus(entry, [
    { command: 'npx -y @demo/agent --old-flag', label: 'Demo Agent', source: 'saved', installed: true, acp: true },
  ]);
  assert.equal(updated.status, 'update-available');
  assert.equal(updated.savedName, 'Demo Agent');

  const byLine = agentStatus(entry, [
    { command: line, label: 'Renamed', source: 'saved', installed: true, acp: true },
  ]);
  assert.equal(byLine.status, 'added');
  assert.equal(byLine.savedName, 'Renamed');
});

test('the search filter matches id, name, and description', () => {
  const agents = [agent(), agent({ id: 'other', name: 'Other', description: 'Nothing alike' })];
  assert.equal(filterAgents(agents, '').length, 2);
  assert.deepEqual(filterAgents(agents, 'DEMO').map((entry) => entry.id), ['demo-agent']);
  assert.deepEqual(filterAgents(agents, 'alike').map((entry) => entry.id), ['other']);
  assert.deepEqual(filterAgents(agents, 'nope'), []);
});
