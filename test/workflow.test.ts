import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CommandResult, CommandRunner } from '../src/core/command.js';
import { runAddWorkflow, runRemoveWorkflow } from '../src/core/workflow.js';
import { CertbotWebrootProvider } from '../src/providers/certbot.js';
import { NginxAdapter } from '../src/proxies/nginx.js';

function createTestEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'certup-workflow-test-'));
  const confDir = path.join(root, 'nginx-conf');
  const acmeRoot = path.join(root, 'acme');
  const letsencryptDir = path.join(root, 'letsencrypt');
  const systemdDir = path.join(root, 'systemd');
  fs.mkdirSync(confDir, { recursive: true });

  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = {
    which(bin) {
      if (bin === 'nginx') return '/usr/sbin/nginx';
      if (bin === 'certbot') return '/usr/bin/certbot';
      if (bin === 'systemctl') return '/bin/systemctl';
      return null;
    },
    run(cmd, args): CommandResult {
      calls.push({ cmd, args });
      if (cmd === 'certbot' && args[0] === 'certonly') {
        const idx = args.indexOf('--cert-name');
        const certName = args[idx + 1]!;
        const liveDir = path.join(letsencryptDir, 'live', certName);
        fs.mkdirSync(liveDir, { recursive: true });
        fs.writeFileSync(path.join(liveDir, 'fullchain.pem'), 'dummy-cert');
        fs.writeFileSync(path.join(liveDir, 'privkey.pem'), 'dummy-key');
      }
      if (cmd === 'certbot' && args[0] === 'delete') {
        const idx = args.indexOf('--cert-name');
        const certName = args[idx + 1]!;
        fs.rmSync(path.join(letsencryptDir, 'live', certName), { recursive: true, force: true });
      }
      if (cmd === 'systemctl' && args[0] === 'cat' && args[1] === 'certbot.timer') {
        return { status: 0, stdout: '[Timer]', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  };

  const proxy = new NginxAdapter({ runner, nginxBin: '/usr/sbin/nginx', nginxConfDir: confDir });
  const provider = new CertbotWebrootProvider({
    runner,
    letsencryptDir,
    systemdDir,
    cronPath: path.join(root, 'cron'),
  });

  return {
    root,
    confDir,
    acmeRoot,
    calls,
    proxy,
    provider,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('runAddWorkflow: cert-only default issues cert without writing business site conf', async () => {
  const env = createTestEnv();
  try {
    const result = await runAddWorkflow(
      {
        domains: ['example.com'],
        acmeRoot: env.acmeRoot,
        yes: true,
      },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
      },
    );

    assert.equal(result.applied, true);
    assert.equal(result.plan.mode, 'cert-only');
    assert.equal(result.certificateIssued, true);
    assert.equal(fs.readdirSync(env.confDir).length, 0);
    assert.equal(result.verifications.length, 0);
    assert.equal(
      env.calls.some((c) => c.cmd === 'certbot' && c.args[0] === 'renew'),
      false,
    );
  } finally {
    env.cleanup();
  }
});

test('runAddWorkflow: proxy mode writes Nginx config and runs verifier', async () => {
  const env = createTestEnv();
  try {
    const result = await runAddWorkflow(
      {
        domains: ['api.example.com'],
        proxy: '3000',
        acmeRoot: env.acmeRoot,
        yes: true,
      },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
        verifyFn: async () => [
          { url: 'https://api.example.com/', ok: true, status: 200 },
          {
            url: 'http://api.example.com/',
            ok: true,
            status: 301,
            location: 'https://api.example.com/',
          },
        ],
      },
    );

    assert.equal(result.applied, true);
    assert.equal(result.plan.mode, 'proxy');
    const siteFile = path.join(env.confDir, 'api-example-com.conf');
    assert.equal(fs.existsSync(siteFile), true);
    assert.match(fs.readFileSync(siteFile, 'utf8'), /proxy_pass http:\/\/127\.0\.0\.1:3000;/);
    assert.equal(result.verifications.length, 2);
    assert.equal(
      env.calls.some((c) => c.cmd === 'certbot' && c.args[0] === 'renew' && c.args.includes('--dry-run')),
      true,
    );
  } finally {
    env.cleanup();
  }
});

test('runAddWorkflow: dry-run makes no changes and does not require root', async () => {
  const env = createTestEnv();
  try {
    const result = await runAddWorkflow(
      {
        domains: ['example.com'],
        root: '/var/www/site/current',
        acmeRoot: env.acmeRoot,
        dryRun: true,
      },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => false,
      },
    );

    assert.equal(result.applied, false);
    assert.equal(result.plan.mode, 'static');
    assert.equal(fs.readdirSync(env.confDir).length, 0);
  } finally {
    env.cleanup();
  }
});

test('runAddWorkflow: rejects non-root execution when applying changes', async () => {
  const env = createTestEnv();
  try {
    await assert.rejects(
      () =>
        runAddWorkflow(
          {
            domains: ['example.com'],
            acmeRoot: env.acmeRoot,
            yes: true,
          },
          {
            proxy: env.proxy,
            provider: env.provider,
            log: () => {},
            isRoot: () => false,
          },
        ),
      /root 权限/,
    );
  } finally {
    env.cleanup();
  }
});

test('runRemoveWorkflow: removes managed site config and deletes certificate', async () => {
  const env = createTestEnv();
  try {
    await runAddWorkflow(
      {
        domains: ['api.example.com'],
        proxy: '3000',
        acmeRoot: env.acmeRoot,
        yes: true,
        verify: false,
      },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
      },
    );

    const siteFile = path.join(env.confDir, 'api-example-com.conf');
    assert.equal(fs.existsSync(siteFile), true);
    assert.equal(env.provider.certificateExists('api.example.com'), true);

    const removed = await runRemoveWorkflow(
      { domain: 'api.example.com', yes: true },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
      },
    );

    assert.equal(removed.applied, true);
    assert.equal(removed.siteRemoved, true);
    assert.equal(removed.certificateDeleted, true);
    assert.equal(fs.existsSync(siteFile), false);
    assert.equal(env.provider.certificateExists('api.example.com'), false);
  } finally {
    env.cleanup();
  }
});

test('runRemoveWorkflow: preserves non-certup custom Nginx config while deleting certificate', async () => {
  const env = createTestEnv();
  try {
    await runAddWorkflow(
      {
        domains: ['custom.example.com'],
        acmeRoot: env.acmeRoot,
        yes: true,
      },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
      },
    );

    const customSite = path.join(env.confDir, 'custom-example-com.conf');
    fs.writeFileSync(customSite, '# Hand-written business nginx config\nserver {}\n');

    const removed = await runRemoveWorkflow(
      { domain: 'custom.example.com', yes: true },
      {
        proxy: env.proxy,
        provider: env.provider,
        log: () => {},
        isRoot: () => true,
      },
    );

    assert.equal(removed.applied, true);
    assert.equal(removed.siteRemoved, false);
    assert.equal(removed.certificateDeleted, true);
    assert.equal(fs.existsSync(customSite), true);
    assert.equal(env.provider.certificateExists('custom.example.com'), false);
  } finally {
    env.cleanup();
  }
});
