// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('kagan.json', root), 'utf8'));

test('the manifest runs as a 0.27 web plugin with safe icons', () => {
  assert.equal(manifest.kagan, '>=0.27.0');
  const [panel] = manifest.ui.panels;
  const open = manifest.commands.find((command) => command.id === 'open');
  assert.equal(panel.view, undefined);
  assert.equal(panel.web, 'ui/index.html');
  assert.equal(panel.icon, 'icon.svg');
  assert.equal(open?.icon, 'icon.svg');
  assert.equal(manifest.icon, 'icon.svg');
  const html = readFileSync(new URL(panel.web, root), 'utf8');
  assert.doesNotMatch(html, /<style\b|<script(?![^>]*\bsrc=)/i);
  const icon = new URL('icon.svg', root);
  assert.ok(statSync(icon).size <= 4096);
  const svg = readFileSync(icon, 'utf8');
  assert.match(svg, /^<svg\b[^>]*\bcurrentColor\b/);
  assert.doesNotMatch(svg, /<script|<foreignObject|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?:https?:|\/\/)/i);
});
