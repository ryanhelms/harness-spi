import { Surface } from '@ryanhelms/ui';
import type { WellKnownManifest } from '../types';
import s from '../registry.module.css';

export interface RegistryStatsBandProps {
  readonly manifest: WellKnownManifest | null;
  readonly providerCount?: number;
  readonly domainCount?: number;
  readonly loading?: boolean;
}

interface StatTile {
  readonly label: string;
  readonly value: string;
  readonly sub: string;
}

export function RegistryStatsBand({
  manifest,
  providerCount,
  domainCount,
  loading = false,
}: RegistryStatsBandProps) {
  const counts = manifest?.counts;
  const resolvedDomains = domainCount ?? counts?.federatedDomains ?? 0;
  const resolvedProviders = providerCount ?? counts?.providers ?? 0;
  const hasSignedJwks = Boolean(manifest?.jwks && manifest.jwks.keys.length > 0);

  const tiles: readonly StatTile[] = [
    {
      label: 'Contracts',
      value: loading && !manifest ? '—' : String(counts?.contract ?? 0),
      sub: `catalog v${manifest?.catalogVersion ?? '0.8.0'}`,
    },
    {
      label: 'TCK Suites',
      value: loading && !manifest ? '—' : String(counts?.tck ?? 0),
      sub: 'conformance pinned',
    },
    {
      label: 'Base Objects',
      value: loading && !manifest ? '—' : String(counts?.['base-object'] ?? 0),
      sub: `${counts?.pattern ?? 0} patterns`,
    },
    {
      label: 'Providers',
      value: loading && !manifest ? '—' : String(resolvedProviders),
      sub: 'TCK attested',
    },
    {
      label: 'Federated Domains',
      value: loading && !manifest ? '—' : String(resolvedDomains),
      sub: hasSignedJwks ? 'Ed25519 JWKS signed' : 'HTTPS /.well-known',
    },
  ];

  return (
    <section aria-label="Registry catalog statistics" className={s.statsGrid}>
      {tiles.map((tile) => (
        <Surface key={tile.label} depth="flat" padding="md" className={s.statCard}>
          <span className={s.statLabel}>{tile.label}</span>
          <span className={s.statValue}>{tile.value}</span>
          <span className={s.statSub}>{tile.sub}</span>
        </Surface>
      ))}
    </section>
  );
}
