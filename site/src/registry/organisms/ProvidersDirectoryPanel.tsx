import { useMemo, useState } from 'react';
import { Button, EmptyState, LabeledSelect, Surface, TextField, type SelectOption } from '@ryanhelms/ui';
import { ProviderCard } from '../molecules/ProviderCard';
import type { ProviderAttestationView } from '../types';
import s from '../registry.module.css';

export interface ProvidersDirectoryPanelProps {
  readonly providers: readonly ProviderAttestationView[];
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRefresh?: () => void;
}

const PROVIDER_TRUST_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All trust tiers' },
  { value: 'official', label: 'Official' },
  { value: 'verified', label: 'Verified' },
  { value: 'community', label: 'Community' },
];

export function ProvidersDirectoryPanel({
  providers,
  loading = false,
  error = null,
  onRefresh,
}: ProvidersDirectoryPanelProps) {
  const [contractFilter, setContractFilter] = useState('');
  const [trustFilter, setTrustFilter] = useState('all');

  const filtered = useMemo(() => {
    const q = contractFilter.trim().toLowerCase();
    return providers.filter((p) => {
      if (trustFilter !== 'all' && p.trust.toLowerCase() !== trustFilter) return false;
      if (q) {
        const hay = `${p.providerId} ${p.contractId} ${p.pluginName} ${p.publisherHandle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [providers, contractFilter, trustFilter]);

  return (
    <div className={s.tabPanelBody}>
      <Surface depth="flat" padding="md" className={s.searchBarCard}>
        <div className={s.formRow}>
          <div className={s.formGrow}>
            <TextField
              label="Filter providers"
              value={contractFilter}
              placeholder="Filter by contract ID, provider ID, or plugin name..."
              onChange={setContractFilter}
            />
          </div>
          <LabeledSelect
            label="Trust"
            size="sm"
            value={trustFilter}
            options={PROVIDER_TRUST_OPTIONS}
            onChange={setTrustFilter}
          />
          {onRefresh && (
            <Button type="button" variant="secondary" busy={loading} onClick={onRefresh}>
              Refresh
            </Button>
          )}
        </div>
      </Surface>

      {error && (
        <EmptyState
          title="Unable to load provider attestations"
          body={error}
          action={
            onRefresh ? (
              <Button type="button" variant="secondary" onClick={onRefresh}>
                Retry
              </Button>
            ) : undefined
          }
        />
      )}

      {!error && filtered.length === 0 && (
        <EmptyState
          title={loading ? 'Loading attested providers...' : 'No matching provider attestations'}
          body="Run `harness-spi verify <contract> <provider>` and submit an attestation to register a verified provider."
        />
      )}

      {!error && filtered.length > 0 && (
        <div className={s.cardGrid}>
          {filtered.map((prov) => (
            <ProviderCard key={prov.id} provider={prov} />
          ))}
        </div>
      )}
    </div>
  );
}
