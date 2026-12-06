import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../src/cli.js';
import { normalizeDomains, normalizeUpstream } from '../src/core/validation.js';
import { resolveAddMode } from '../src/core/workflow.js';

test('parseCliArgs: simplest `certup add example.com` defaults to cert-only', () => {
  const parsed = parseCliArgs(['add', 'example.com']);
  assert.equal(parsed.command, 'add');
  assert.equal(parsed.provider, 'certbot');
  assert.deepEqual(parsed.add?.domains, ['example.com']);
  assert.equal(parsed.add?.includeWww, false);
  assert.equal(resolveAddMode(parsed.add!), 'cert-only');
});

test('parseCliArgs: supports multiple domains and --www flag', () => {
  const parsed = parseCliArgs(['add', 'example.com', 'api.example.com', '--www']);
  assert.deepEqual(parsed.add?.domains, ['example.com', 'api.example.com']);
  assert.deepEqual(normalizeDomains(parsed.add!.domains, true), [
    'example.com',
    'api.example.com',
    'www.example.com',
  ]);
});

test('parseCliArgs: infers static mode from --root and proxy mode from --proxy', () => {
  const staticParsed = parseCliArgs(['add', 'example.com', '--root', '/var/www/site']);
  assert.equal(resolveAddMode(staticParsed.add!), 'static');

  const proxyParsed = parseCliArgs(['add', 'api.example.com', '--proxy', '3000']);
  assert.equal(resolveAddMode(proxyParsed.add!), 'proxy');
  assert.equal(normalizeUpstream(proxyParsed.add!.proxy!), 'http://127.0.0.1:3000');
});

test('resolveAddMode: rejects conflicting --root and --proxy', () => {
  assert.throws(
    () => resolveAddMode({ root: '/var/www/site', proxy: '3000' }),
    /不能同时指定/,
  );
});

test('parseCliArgs: parses status and renew commands', () => {
  const statusParsed = parseCliArgs(['status', 'example.com']);
  assert.equal(statusParsed.command, 'status');
  assert.equal(statusParsed.status?.certName, 'example.com');

  const renewParsed = parseCliArgs(['renew', 'example.com', '--dry-run']);
  assert.equal(renewParsed.command, 'renew');
  assert.equal(renewParsed.renew?.certName, 'example.com');
  assert.equal(renewParsed.renew?.dryRun, true);
});

test('parseCliArgs: parses remove and rm alias commands', () => {
  const removed = parseCliArgs(['remove', 'abc.example.com', '--keep-cert', '--dry-run']);
  assert.equal(removed.command, 'remove');
  assert.equal(removed.remove?.domain, 'abc.example.com');
  assert.equal(removed.remove?.keepCert, true);
  assert.equal(removed.remove?.dryRun, true);

  const alias = parseCliArgs(['rm', 'abc.example.com', '-y']);
  assert.equal(alias.command, 'remove');
  assert.equal(alias.remove?.yes, true);
});

test('parseCliArgs: rejects unsupported provider', () => {
  assert.throws(
    () => parseCliArgs(['add', 'example.com', '--provider', 'unknown']),
    /暂不支持的证书引擎/,
  );
});
