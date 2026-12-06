export interface ProxySiteTemplateOptions {
  primaryDomain: string;
  domains: string[];
  upstream: string;
  acmeRoot: string;
  certificatePath: string;
  certificateKeyPath: string;
}

export function renderProxySiteConfig(options: ProxySiteTemplateOptions): string {
  const { primaryDomain, domains, upstream, acmeRoot, certificatePath, certificateKeyPath } = options;
  const serverNames = domains.join(' ');
  const altDomains = domains.filter((d) => d !== primaryDomain);

  const blocks: string[] = [
    '# Managed by certup (reverse proxy)',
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
    '    location / {',
    `        proxy_pass ${upstream};`,
    '        proxy_http_version 1.1;',
    '        proxy_set_header Upgrade $http_upgrade;',
    '        proxy_set_header Connection "upgrade";',
    '        proxy_set_header Host $http_host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_set_header X-Forwarded-Host $http_host;',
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
