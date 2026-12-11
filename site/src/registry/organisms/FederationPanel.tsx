import { Button, EmptyState } from '@ryanhelms/ui';
import { FederatedDomainRow } from '../molecules/FederatedDomainRow';
import type { FederatedDomainView } from '../types';
import s from '../registry.module.css';

export interface FederationPanelProps {
  readonly domains: readonly FederatedDomainView[];
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRefresh?: () => void;
  readonly onOpenRegisterGuide?: () => void;
}

export function FederationPanel({
  domains,
  loading = false,
  error = null,
  onRefresh,
  onOpenRegisterGuide,
}: FederationPanelProps) {
  return (
    <div className={s.tabPanelBody}>
      <div className={s.searchMetaBar}>
        <span>
          {domains.length} federated domain{domains.length === 1 ? '' : 's'} synced via `/.well-known/harness-spi.json`
        </span>
        <div className={s.badgeRow}>
          {onOpenRegisterGuide && (
            <Button type="button" size="sm" variant="primary" tone="brand" onClick={onOpenRegisterGuide}>
              Register domain →
            </Button>
          )}
          {onRefresh && (
            <Button type="button" size="sm" variant="secondary" busy={loading} onClick={onRefresh}>
              Refresh
            </Button>
          )}
        </div>
      </div>

      {error && (
        <EmptyState
          title="Unable to load federated domains"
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

      {!error && domains.length === 0 && (
        <EmptyState
          title={loading ? 'Loading federated domains...' : 'No federated domains registered'}
          body="Self-host a static or Worker catalog at https://<domain>/.well-known/harness-spi.json and register it to join the index."
          action={
            onOpenRegisterGuide ? (
              <Button type="button" variant="primary" tone="brand" onClick={onOpenRegisterGuide}>
                Federate a domain
              </Button>
            ) : undefined
          }
        />
      )}

      {!error && domains.length > 0 && (
        <div className={s.domainList}>
          {domains.map((domain) => (
            <FederatedDomainRow key={domain.domain} domain={domain} />
          ))}
        </div>
      )}
    </div>
  );
}
