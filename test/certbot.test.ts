import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CommandResult, CommandRunner } from '../src/core/command.js';
import { CertbotWebrootProvider } from '../src/providers/certbot.js';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'certup-certbot-test-'));
}

test('CertbotWebrootProvider issues cert with webroot and never uses --nginx', () => {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    which: (bin) => (bin === 'certbot' ? '/usr/bin/certbot' : null),
    run(cmd, args): CommandResult {
      calls.push({ cmd, args });
      return { status: 0, stdout: '', stderr: '' };
    },
  };

  const provider = new CertbotWebrootProvider({ runner });
  provider.issue({
    certName: 'example.com',
    domains: ['example.com', 'www.example.com'],
    acmeRoot: '/var/www/certbot',
    email: 'ops@example.com',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.cmd, 'certbot');
  assert.deepEqual(calls[0]!.args, [
    'certonly',
    '--webroot',
    '-w',
    '/var/www/certbot',
    '--non-interactive',
    '--agree-tos',
    '--keep-until-expiring',
    '--cert-name',
    'example.com',
    '--email',
    'ops@example.com',
    '-d',
    'example.com',
    '-d',
    'www.example.com',
  ]);
  assert.equal(calls[0]!.args.includes('--nginx'), false);
});

test('CertbotWebrootProvider installs deploy hook and fallback systemd timer when none exist', () => {
  const dir = createTempDir();
  const letsencryptDir = path.join(dir, 'letsencrypt');
  const systemdDir = path.join(dir, 'systemd');
  const cronPath = path.join(dir, 'cron-certbot');

  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    which(bin) {
      if (bin === 'systemctl') return '/bin/systemctl';
      if (bin === 'certbot') return '/usr/bin/certbot';
      return null;
    },
    run(cmd, args): CommandResult {
      calls.push({ cmd, args });
      if (cmd === 'systemctl' && args[0] === 'cat') {
        return { status: 1, stdout: '', stderr: 'No files found' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  };

  const provider = new CertbotWebrootProvider({
    runner,
    letsencryptDir,
    systemdDir,
    cronPath,
  });

  const result = provider.ensureAutoRenew('#!/usr/bin/env bash\nnginx -s reload\n');
  assert.equal(result.timerKind, 'certup-renew.timer');
  assert.equal(result.timerCreated, true);
  assert.equal(fs.existsSync(result.hookPath), true);
  assert.equal(fs.existsSync(path.join(systemdDir, 'certup-renew.service')), true);
  assert.equal(fs.existsSync(path.join(systemdDir, 'certup-renew.timer')), true);
  assert.ok(calls.some((c) => c.cmd === 'systemctl' && c.args[0] === 'daemon-reload'));
  assert.ok(
    calls.some((c) => c.cmd === 'systemctl' && c.args.join(' ') === 'enable --now certup-renew.timer'),
  );

  fs.rmSync(dir, { recursive: true, force: true });
});
