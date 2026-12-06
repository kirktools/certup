export interface StaticSiteTemplateOptions {
  primaryDomain: string;
  domains: string[];
  rootDir: string;
  acmeRoot: string;
  certificatePath: string;
  certificateKeyPath: string;
}

export function renderStaticSiteConfig(options: StaticSiteTemplateOptions): string {
  const { primaryDomain, domains, rootDir, acmeRoot, certificatePath, certificateKeyPath } = options;
  const serverNames = domains.join(' ');
  const altDomains = domains.filter((d) => d !== primaryDomain);

  const blocks: string[] = [
    '# Managed by certup (static site)',
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${serverNames};`,
    '',
    '    location ^~ /.well-known/acme-challenge/ {',
    `        root ${acmeRoot};`,
    '        default_type text/plain;',
    '        try_files $uri =404;',
    '    }',
    '',
    '    location / {',
    `        return 301 https://${primaryDomain}$request_uri;`,
    '    }',
    '}',
    '',
    'server {',
    '    listen 443 ssl http2;',
    '    listen [::]:443 ssl http2;',
    `    server_name ${primaryDomain};`,
    '',
    `    ssl_certificate ${certificatePath};`,
    `    ssl_certificate_key ${certificateKeyPath};`,
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '    ssl_prefer_server_ciphers off;',
    '    ssl_session_cache shared:SSL:10m;',
    '    ssl_session_timeout 1d;',
    '',
    `    root ${rootDir};`,
    '    index index.html;',
    '',
    '    location / {',
    '        try_files $uri $uri/ =404;',
    '    }',
    '}',
  ];

  if (altDomains.length > 0) {
    blocks.push(
      '',
      'server {',
      '    listen 443 ssl http2;',
      '    listen [::]:443 ssl http2;',
      `    server_name ${altDomains.join(' ')};`,
      '',
      `    ssl_certificate ${certificatePath};`,
      `    ssl_certificate_key ${certificateKeyPath};`,
      '    ssl_protocols TLSv1.2 TLSv1.3;',
      '',
      `    return 301 https://${primaryDomain}$request_uri;`,
      '}',
    );
  }

  return `${blocks.join('\n')}\n`;
}
