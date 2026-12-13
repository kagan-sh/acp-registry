// Icon URL allowlist, size cap, encoding, and active-content rejection.
// Run with: node --test test/*.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SVG_BYTES, validateIconUrl, validateSvgBytes, validateSvgText } from '../lib/svg.js';

const GOOD_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" fill="currentColor"/></svg>';

test('only https:// URLs on the registry CDN pass', () => {
  const url = validateIconUrl('https://cdn.agentclientprotocol.com/icons/demo.svg');
  assert.equal(url.hostname, 'cdn.agentclientprotocol.com');
  assert.throws(() => validateIconUrl('http://cdn.agentclientprotocol.com/x.svg'), /https/);
  assert.throws(() => validateIconUrl('https://example.com/x.svg'), /host must be/);
  assert.throws(() => validateIconUrl('https://cdn.agentclientprotocol.com.evil.com/x.svg'), /host must be/);
  assert.throws(() => validateIconUrl('https://user@cdn.agentclientprotocol.com/x.svg'), /credentials/);
  assert.throws(() => validateIconUrl('not a url'), /bad icon URL/);
  assert.throws(() => validateIconUrl(''), /must be a string/);
  assert.throws(() => validateIconUrl(null), /must be a string/);
});

test('non-default ports are refused even on the registry host', () => {
  assert.throws(
    () => validateIconUrl('https://cdn.agentclientprotocol.com:8443/x.svg'),
    /host must be/,
  );
  assert.equal(validateIconUrl('https://cdn.agentclientprotocol.com:443/x.svg').port, '');
});

test('a minimal inert SVG passes', () => {
  assert.equal(validateSvgText(GOOD_SVG), GOOD_SVG);
  assert.equal(validateSvgBytes(new TextEncoder().encode(GOOD_SVG)), GOOD_SVG);
  assert.equal(validateSvgBytes(GOOD_SVG), GOOD_SVG);
});

test('xml prologues and comments do not hide a missing root', () => {
  const prologue =
    '<?xml version="1.0" encoding="UTF-8"?><!-- mark -->' +
    '<SVG viewBox="0 0 1 1"><circle r="1"/></SVG>';
  assert.equal(validateSvgText(prologue), prologue);
  assert.throws(() => validateSvgText('<div>nope</div>'), /no <svg> root/);
  assert.throws(() => validateSvgText('<svg viewBox="0 0 1 1">'), /no <\/svg>/);
  assert.throws(() => validateSvgText(''), /empty/);
});

test('active and external-fetch constructs are refused', () => {
  const wrap = (inner) => `<svg viewBox="0 0 1 1">${inner}</svg>`;
  assert.throws(() => validateSvgText(wrap('<script>alert(1)</script>')), /script/);
  assert.throws(() => validateSvgText(wrap('<SCRIPT>x</SCRIPT>')), /script/);
  assert.throws(() => validateSvgText(wrap('<foreignObject/>')), /foreignObject/);
  assert.throws(() => validateSvgText(wrap('<FOREIGNOBJECT/>')), /foreignObject/);
  assert.throws(() => validateSvgText(wrap('<a href="javascript:alert(1)">x</a>')), /javascript:/);
  assert.throws(
    () => validateSvgText(wrap('<image href="data:text/html,<p>x</p>"/>')),
    /data:text\/html/,
  );
  assert.throws(() => validateSvgText(wrap('<rect onclick="go()"/>')), /event attributes/);
  assert.throws(() => validateSvgText(wrap('<rect ONLOAD = "go()"/>')), /event attributes/);
  assert.throws(() => validateSvgText(wrap('<rect onfocus="go()"/>')), /event attributes/);
});

test('standard svg attributes holding on pass the event check', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
    '<pattern patternContentUnits="userSpaceOnUse">' +
    '<rect width="32" height="32" fill="currentColor"/></pattern></svg>';
  assert.equal(validateSvgText(svg), svg);
});

test('bytes are capped at 64 KiB and must be UTF-8', () => {
  assert.equal(MAX_SVG_BYTES, 65536);
  assert.throws(() => validateSvgBytes(new Uint8Array(0)), /1..=65536/);
  const big = new Uint8Array(MAX_SVG_BYTES + 1);
  assert.throws(() => validateSvgBytes(big), /1..=65536/);
  const bad = new Uint8Array([0xff, 0xfe, 0x3c]);
  assert.throws(() => validateSvgBytes(bad), /UTF-8/);
  assert.throws(() => validateSvgBytes(42), /bytes or text/);
});
