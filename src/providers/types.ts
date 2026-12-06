export interface CertificatePaths {
  fullchainPath: string;
  privkeyPath: string;
}

export interface AutoRenewStatus {
  timerKind: 'certbot.timer' | 'snap.certbot.renew.timer' | 'cron' | 'certup-renew.timer' | 'none';
  deployHookPresent: boolean;
}

export interface CertIssueOptions {
  certName: string;
  domains: string[];
  acmeRoot: string;
  email?: string;
}

export interface CertProvider {
  readonly name: string;
  isInstalled(): boolean;
  ensureInstalled(): void;
  getCertificatePaths(certName: string): CertificatePaths;
  certificateExists(certName: string): boolean;
  issue(options: CertIssueOptions): void;
  deleteCertificate(certName: string): void;
  getAutoRenewStatus(): AutoRenewStatus;
  ensureAutoRenew(reloadHookScript: string): {
    hookPath: string;
    timerKind: AutoRenewStatus['timerKind'];
    timerCreated: boolean;
  };
  renew(options?: { certName?: string; dryRun?: boolean }): string;
  inspectStatus(certName?: string): {
    certificatesOutput: string;
    autoRenew: AutoRenewStatus;
  };
}
