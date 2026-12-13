// @ts-check
// Pure SVG gate: icon URLs may only point at the registry CDN, and fetched
// bytes must be a small, inert SVG. No host imports, so node --test covers it.

/** The only host icons may be fetched from (matches powers.fetch). */
export const REGISTRY_HOST = 'cdn.agentclientprotocol.com';

/** Icons are small marks; anything bigger is refused before caching. */
export const MAX_SVG_BYTES = 64 * 1024;

/**
 * The URL must be https:// on exactly the registry CDN host.
 * @param {unknown} value
 * @returns {URL}
 */
export function validateIconUrl(value) {
  if (typeof value !== 'string' || !value) throw new Error('icon URL must be a string');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`bad icon URL ${JSON.stringify(value)}`);
  }
  if (url.protocol !== 'https:') throw new Error('icon URL must be https://');
  if (url.username || url.password) throw new Error('icon URL must not carry credentials');
  // An explicit port is refused even when the hostname matches (powers.fetch only allows 443).
  if (url.port !== '' || url.hostname !== REGISTRY_HOST) {
    throw new Error(`icon host must be ${REGISTRY_HOST}`);
  }
  return url;
}

// Leading prologues kagan's core also skips before looking for <svg.
const PROLOGUE_RE = /^(?:\s|<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->)*/;

/**
 * Validate decoded SVG text: an <svg> root with no active content.
 * Case-insensitive, matching the core validator's blocklist.
 * @param {string} text
 * @returns {string} the same text, validated
 */
export function validateSvgText(text) {
  if (typeof text !== 'string' || !text) throw new Error('icon is empty');
  const rest = text.replace(PROLOGUE_RE, '');
  if (!/^<svg[\s>]/i.test(rest)) {
    throw new Error('icon has no <svg> root');
  }
  if (!/<\/svg\s*>/i.test(text)) throw new Error('icon has no </svg>');
  const lower = text.toLowerCase();
  if (/<\s*script[\s>/]/.test(lower)) throw new Error('icon must not contain <script>');
  if (/<\s*foreignobject[\s>/]/.test(lower)) {
    throw new Error('icon must not contain <foreignObject>');
  }
  if (lower.includes('javascript:')) throw new Error('icon must not contain javascript:');
  if (lower.includes('data:text/html')) throw new Error('icon must not contain data:text/html');
  if (/(?:^|[\s</])on[a-z]+\s*=/u.test(lower)) throw new Error('icon must not contain event attributes');
  return text;
}

/**
 * Validate raw fetched bytes: size cap, UTF-8, then the text rules.
 * @param {Uint8Array | Buffer | string} input
 * @returns {string} the decoded, validated SVG text
 */
export function validateSvgBytes(input) {
  let bytes;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    throw new Error('icon must be bytes or text');
  }
  if (bytes.length < 1 || bytes.length > MAX_SVG_BYTES) {
    throw new Error(`icon must be 1..=${MAX_SVG_BYTES} bytes`);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('icon is not valid UTF-8');
  }
  return validateSvgText(text);
}
