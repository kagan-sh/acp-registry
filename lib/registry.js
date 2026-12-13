// @ts-check
// Pure catalog logic: parse and validate the ACP registry, pick a distribution,
// build the exact command line kagan saves, and compare against installed programs.
// No host imports, so node --test covers every branch.

export const REGISTRY_URL =
  'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

/** Saved program names hold at most 40 chars; longer names are truncated. */
export const SAVED_NAME_MAX = 40;

/** Stale-while-revalidate TTL for the on-disk registry cache. */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const AGENT_ID_RE = /^[a-z][a-z0-9-]*$/;

// Control chars plus Unicode bidi/format chars (same set kagan's host checks).
const STRIP_RE =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\x00-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/**
 * Strip control/bidi chars, trim, and truncate to SAVED_NAME_MAX chars.
 * @param {unknown} name
 * @returns {string}
 */
export function sanitizeName(name) {
  return Array.from(
    String(name ?? '')
      .replace(STRIP_RE, '')
      .trim(),
  )
    .slice(0, SAVED_NAME_MAX)
    .join('')
    .trim();
}

/**
 * The validated shape of one registry agent.
 * Platform-keyed `binary` archives (darwin-aarch64, linux-x86_64, ...) are
 * accepted but marked `binaryPlatform`: v1 installs nothing from them and the
 * panel falls back to the repository link instead of an Add button.
 * @typedef {{
 *   id: string, name: string, version: string, description: string,
 *   repository: string | null, icon: string | null,
 *   distribution: { npx?: { package: string, args: string[] },
 *     uvx?: { package: string, args: string[] },
 *     binary?: { cmd: string, args: string[] }, binaryPlatform?: true },
 * }} Agent
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * @param {unknown} value
 * @returns {string[] | null} null when the shape is wrong
 */
function checkArgs(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  for (const arg of value) {
    if (typeof arg !== 'string' || /[\x00-\x1f\x7f]/.test(arg)) return null;
  }
  return /** @type {string[]} */ (value);
}

/**
 * @param {unknown} raw
 * @returns {{ package: string, args: string[] } | null}
 */
function checkRunnerDist(raw) {
  if (!isObject(raw)) return null;
  // Control chars would crash the panel render; a blank package is not runnable.
  // eslint-disable-next-line no-control-regex
  if (!isNonEmptyString(raw.package) || /[\x00-\x1f\x7f]/.test(raw.package)) return null;
  if (raw.package.trim() === '') return null;
  const args = checkArgs(raw.args);
  if (args === null) return null;
  return { package: raw.package, args };
}

/**
 * @param {unknown} raw
 * @returns {{ cmd: string, args: string[] } | null}
 */
function checkBinaryDist(raw) {
  if (!isObject(raw)) return null;
  const cmd = raw.cmd ?? raw.command ?? raw.name;
  // eslint-disable-next-line no-control-regex
  if (!isNonEmptyString(cmd) || /[\x00-\x1f\x7f]/.test(cmd)) return null;
  if (cmd.trim() === '') return null;
  const args = checkArgs(raw.args);
  if (args === null) return null;
  return { cmd, args };
}

/** Platform archive keys in the real registry (`darwin-aarch64`, ...). */
const PLATFORM_KEY_RE = /^[a-z0-9]+(-[a-z0-9_]+)+$/;

/**
 * A platform-keyed `binary` object maps platform names to per-platform
 * archives (`{ archive, cmd, sha256 }`). v1 cannot install those, but they
 * must not fail an entry that is otherwise valid.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isPlatformBinaryDist(raw) {
  if (!isObject(raw)) return false;
  if ('cmd' in raw || 'command' in raw || 'name' in raw || 'args' in raw) return false;
  const keys = Object.keys(raw);
  if (keys.length === 0) return false;
  return keys.every(
    (key) =>
      PLATFORM_KEY_RE.test(key) && (isObject(raw[key]) || isNonEmptyString(raw[key])),
  );
}

/**
 * Validate one raw registry entry. Throws on the first problem.
 * @param {unknown} raw
 * @returns {Agent}
 */
export function validateAgent(raw) {
  if (!isObject(raw)) throw new Error('agent entry must be an object');
  if (!isNonEmptyString(raw.id) || !AGENT_ID_RE.test(raw.id)) {
    throw new Error(`bad agent id ${JSON.stringify(raw.id)}`);
  }
  const name = sanitizeName(raw.name);
  if (!name) throw new Error(`agent ${raw.id} has an empty name`);
  if (!isNonEmptyString(raw.version)) throw new Error(`agent ${raw.id} has no version`);
  if (typeof raw.description !== 'string') {
    throw new Error(`agent ${raw.id} has no description`);
  }
  let repository = null;
  if (raw.repository !== undefined && raw.repository !== null && raw.repository !== '') {
    if (typeof raw.repository !== 'string') throw new Error(`agent ${raw.id} has a bad repository`);
    let url;
    try {
      url = new URL(raw.repository);
    } catch {
      throw new Error(`agent ${raw.id} has a bad repository URL`);
    }
    if (url.protocol !== 'https:') {
      throw new Error(`agent ${raw.id} repository must be https://`);
    }
    repository = raw.repository;
  }
  let icon = null;
  if (raw.icon !== undefined && raw.icon !== null && raw.icon !== '') {
    if (!isNonEmptyString(raw.icon)) throw new Error(`agent ${raw.id} has a bad icon URL`);
    icon = raw.icon;
  }
  if (!isObject(raw.distribution)) throw new Error(`agent ${raw.id} has no distribution`);
  const distribution = {};
  const npx = raw.distribution.npx === undefined ? null : checkRunnerDist(raw.distribution.npx);
  const uvx = raw.distribution.uvx === undefined ? null : checkRunnerDist(raw.distribution.uvx);
  let binary = null;
  let binaryPlatform = false;
  if (raw.distribution.binary !== undefined) {
    binary = checkBinaryDist(raw.distribution.binary);
    if (binary === null) {
      if (isPlatformBinaryDist(raw.distribution.binary)) {
        binaryPlatform = true;
      } else {
        throw new Error(`agent ${raw.id} has a bad binary distribution`);
      }
    }
  }
  if (raw.distribution.npx !== undefined && npx === null) {
    throw new Error(`agent ${raw.id} has a bad npx distribution`);
  }
  if (raw.distribution.uvx !== undefined && uvx === null) {
    throw new Error(`agent ${raw.id} has a bad uvx distribution`);
  }
  if (!npx && !uvx && !binary && !binaryPlatform) {
    throw new Error(`agent ${raw.id} has no usable distribution`);
  }
  if (npx) distribution.npx = npx;
  if (uvx) distribution.uvx = uvx;
  if (binary) distribution.binary = binary;
  if (binaryPlatform) distribution.binaryPlatform = true;
  return {
    id: raw.id,
    name,
    version: raw.version,
    description: raw.description,
    repository,
    icon,
    distribution,
  };
}

/**
 * Parse registry JSON text. Malformed entries are skipped and counted, so one
 * bad agent cannot hide the whole catalog. Throws only when the document
 * itself is not a registry.
 * @param {string} text
 * @returns {{ agents: Agent[], skipped: { index: number, error: string }[] }}
 */
export function parseRegistry(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('registry is not valid JSON');
  }
  const list = Array.isArray(data) ? data : isObject(data) ? data.agents : null;
  if (!Array.isArray(list)) throw new Error('registry has no agents array');
  const agents = [];
  const skipped = [];
  list.forEach((raw, index) => {
    try {
      agents.push(validateAgent(raw));
    } catch (error) {
      skipped.push({ index, error: error instanceof Error ? error.message : String(error) });
    }
  });
  return { agents, skipped };
}

/**
 * Quote one argv token so kagan's split_program reads it back as one token.
 * split_program treats `\` as an ordinary char and never unescapes, so this
 * never backslash-escapes: args with `"` are single-quoted, args with `'`
 * are double-quoted, and args with both use adjacent quoted runs (which
 * split_program joins into one word). Rejects control chars, not quoting them.
 * @param {string} arg
 * @returns {string}
 */
export function quoteArg(arg) {
  if (typeof arg !== 'string') throw new Error('argument must be a string');
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(arg)) throw new Error('argument holds a control character');
  if (arg === '') return '""';
  if (/^[A-Za-z0-9_@:%+=,./-]+$/.test(arg)) return arg;
  if (!arg.includes("'")) {
    if (arg.includes('"')) return `'${arg}'`;
    return `"${arg}"`;
  }
  if (!arg.includes('"')) return `"${arg}"`;
  let out = '';
  let run = '';
  const flush = () => {
    if (run) {
      out += `"${run}"`;
      run = '';
    }
  };
  for (const ch of arg) {
    if (ch === "'") {
      flush();
      out += `"'"`;
    } else if (ch === '"') {
      flush();
      out += `'\"'`;
    } else {
      run += ch;
    }
  }
  flush();
  return out;
}

/**
 * Pick the distribution in priority order: npx > uvx > binary.
 * v1.0 never executes anything; binary entries only name a command whose
 * install state kagan/programs list() already reports.
 * @param {Agent} agent
 * @returns {{ runner: 'npx' | 'uvx' | 'binary' | 'none', line: string | null,
 *   package?: string, cmd?: string }}
 */
export function selectDistribution(agent) {
  const dist = agent.distribution ?? {};
  if (dist.npx) {
    const parts = ['npx', '-y', quoteArg(dist.npx.package)];
    for (const arg of dist.npx.args ?? []) parts.push(quoteArg(arg));
    return { runner: 'npx', line: parts.join(' '), package: dist.npx.package };
  }
  if (dist.uvx) {
    const parts = ['uvx', quoteArg(dist.uvx.package)];
    for (const arg of dist.uvx.args ?? []) parts.push(quoteArg(arg));
    return { runner: 'uvx', line: parts.join(' '), package: dist.uvx.package };
  }
  if (dist.binary) {
    const parts = [quoteArg(dist.binary.cmd)];
    for (const arg of dist.binary.args ?? []) parts.push(quoteArg(arg));
    return { runner: 'binary', line: parts.join(' '), cmd: dist.binary.cmd };
  }
  // Platform-keyed archives have no runnable line in v1; the panel falls back
  // to the repository link instead of an Add button.
  if (dist.binaryPlatform) return { runner: 'binary', line: null };
  return { runner: 'none', line: null };
}

/**
 * @typedef {{ command: string, label: string,
 *   source: 'known' | 'shell' | 'saved', installed: boolean, acp?: boolean }} ProgramEntry
 */

/**
 * Compare one agent against programs.list(). Saved matches win over built-in
 * ones: a person who added an agent on purpose keeps seeing Add/Update/Remove.
 * @param {Agent} agent
 * @param {ProgramEntry[]} programs
 * @returns {{ status: 'built-in' | 'added' | 'update-available' | 'available',
 *   line: string | null, runner: string, savedName: string | null }}
 */
export function agentStatus(agent, programs) {
  const picked = selectDistribution(agent);
  const list = Array.isArray(programs) ? programs : [];
  const saved = list.filter((entry) => entry.source === 'saved' && entry.acp !== false);
  const byName = saved.find(
    (entry) => entry.label === agent.name || entry.label === agent.id,
  );
  if (byName) {
    const sameLine =
      picked.line !== null && byName.command.trim() === picked.line.trim();
    return {
      status: sameLine ? 'added' : 'update-available',
      line: picked.line,
      runner: picked.runner,
      savedName: byName.label,
    };
  }
  const byLine =
    picked.line !== null &&
    saved.find((entry) => entry.command.trim() === /** @type {string} */ (picked.line).trim());
  if (byLine) {
    return { status: 'added', line: picked.line, runner: picked.runner, savedName: byLine.label };
  }
  const builtin = list.find(
    (entry) =>
      entry.source === 'known' &&
      entry.acp !== false &&
      (entry.label.toLowerCase() === agent.name.toLowerCase() ||
        entry.label.toLowerCase() === agent.id.toLowerCase() ||
        (picked.line !== null && entry.command.trim() === picked.line.trim())),
  );
  if (builtin) {
    return { status: 'built-in', line: picked.line, runner: picked.runner, savedName: null };
  }
  return { status: 'available', line: picked.line, runner: picked.runner, savedName: null };
}

/**
 * Case-insensitive substring filter over id, name and description.
 * @param {Agent[]} agents
 * @param {string} query
 * @returns {Agent[]}
 */
export function filterAgents(agents, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return agents;
  return agents.filter(
    (agent) =>
      agent.id.toLowerCase().includes(q) ||
      agent.name.toLowerCase().includes(q) ||
      agent.description.toLowerCase().includes(q),
  );
}
