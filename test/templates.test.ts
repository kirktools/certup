import assert from 'node:assert/strict';
import test from 'node:test';
import { renderBootstrapConfig } from '../src/templates/bootstrap.js';
import { renderProxySiteConfig } from '../src/templates/proxy.js';
import { renderStaticSiteConfig } from '../src/templates/static.js';

test('renderBootstrapConfig exposes ACME webroot and returns 404 elsewhere', () => {
  const conf = renderBootstrapConfig(['example.com', 'www.example.com'], '/var/www/certbot');
  assert.match(conf, /server_name example\.com www\.example\.com;/);
  assert.match(conf, /location \^~ \/\.well-known\/acme-challenge\//);
  assert.match(conf, /root \/var\/www\/certbot;/);
  assert.match(conf, /return 404;/);
});

test('renderStaticSiteConfig includes 301 redirect and alt domain server block', () => {
  const conf = renderStaticSiteConfig({
    primaryDomain: 'example.com',
    domains: ['example.com', 'www.example.com'],
    rootDir: '/var/www/site/current',
    acmeRoot: '/var/www/certbot',
    certificatePath: '/etc/letsencrypt/live/example.com/fullchain.pem',
    certificateKeyPath: '/etc/letsencrypt/live/example.com/privkey.pem',
  });
  assert.match(conf, /return 301 https:\/\/example\.com\$request_uri;/);
  assert.match(conf, /root \/var\/www\/site\/current;/);
  assert.match(conf, /server_name www\.example\.com;/);
});

test('renderProxySiteConfig includes proxy headers and upstream', () => {
  const conf = renderProxySiteConfig({
    primaryDomain: 'api.example.com',
    domains: ['api.example.com'],
    upstream: 'http://127.0.0.1:3000',
    acmeRoot: '/var/www/certbot',
    certificatePath: '/etc/letsencrypt/live/api.example.com/fullchain.pem',
    certificateKeyPath: '/etc/letsencrypt/live/api.example.com/privkey.pem',
  });
  assert.match(conf, /proxy_pass http:\/\/127\.0\.0\.1:3000;/);
  assert.match(conf, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.doesNotMatch(conf, /server_name\s+www\./);
});
