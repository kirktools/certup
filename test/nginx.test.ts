import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CommandResult, CommandRunner } from '../src/core/command.js';
import { NginxAdapter } from '../src/proxies/nginx.js';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'certup-nginx-test-'));
}

test('NginxAdapter detects config dir from nginx -T output', () => {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    which(bin) {
      return bin === 'nginx' ? '/usr/sbin/nginx' : null;
    },
    run(cmd, args): CommandResult {
      calls.push({ cmd, args });
      if (args[0] === '-T') {
        return { status: 0, stdout: 'include /www/server/nginx/conf/vhost/*.conf;', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  };

  const adapter = new NginxAdapter({ runner, nginxBin: undefined, nginxConfDir: undefined });
  const env = adapter.detect();
  assert.equal(env.binaryPath, '/usr/sbin/nginx');
  assert.equal(env.configDir, '/www/server/nginx/conf/vhost');
  assert.equal(calls.length, 1);
});

test('NginxAdapter withAcmeBootstrap cleans up bootstrap file even when task throws', async () => {
  const dir = createTempDir();
  const confDir = path.join(dir, 'conf.d');
  const acmeRoot = path.join(dir, 'acme');
  fs.mkdirSync(confDir, { recursive: true });

  const runner: CommandRunner = {
    which: (bin) => (bin === 'nginx' ? '/usr/sbin/nginx' : null),
    run: () => ({ status: 0, stdout: '', stderr: '' }),
  };

  const adapter = new NginxAdapter({
    runner,
    nginxBin: '/usr/sbin/nginx',
    nginxConfDir: confDir,
  });

  const bootstrapFile = path.join(confDir, '00-certup-acme-bootstrap.conf');
  let sawBootstrapDuringTask = false;

  await assert.rejects(
    () =>
      adapter.withAcmeBootstrap(['example.com'], acmeRoot, () => {
        sawBootstrapDuringTask = fs.existsSync(bootstrapFile);
        throw new Error('simulated certbot failure');
      }),
    /simulated certbot failure/,
  );

  assert.equal(sawBootstrapDuringTask, true);
  assert.equal(fs.existsSync(bootstrapFile), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('NginxAdapter applySite backs up existing config and rolls back when nginx -t fails', () => {
  const dir = createTempDir();
  const confDir = path.join(dir, 'conf.d');
  fs.mkdirSync(confDir, { recursive: true });
  const target = path.join(confDir, 'example-com.conf');
  fs.writeFileSync(target, '# original config\n');

  let testFail = true;
  const runner: CommandRunner = {
    which: (bin) => (bin === 'nginx' ? '/usr/sbin/nginx' : null),
    run(_cmd, args) {
      if (args[0] === '-t' && testFail) {
        testFail = false;
        return { status: 1, stdout: '', stderr: 'invalid directive' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  };

  const adapter = new NginxAdapter({
    runner,
    nginxBin: '/usr/sbin/nginx',
    nginxConfDir: confDir,
    now: () => new Date(2026, 11, 7, 4, 0, 0),
  });

  assert.throws(() => adapter.applySite('example-com.conf', '# broken config\n'), /nginx -t/);
  assert.equal(fs.readFileSync(target, 'utf8'), '# original config\n');
  fs.rmSync(dir, { recursive: true, force: true });
});
