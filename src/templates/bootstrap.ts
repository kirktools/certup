export function renderBootstrapConfig(domains: string[], acmeRoot: string): string {
  const serverNames = domains.join(' ');
  return [
    '# Managed temporarily by certup for ACME HTTP-01 verification.',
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
    '        return 404;',
    '    }',
    '}',
    '',
  ].join('\n');
}
