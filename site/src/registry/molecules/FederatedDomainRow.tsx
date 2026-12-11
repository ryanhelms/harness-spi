import { StatePill, Surface, Tag } from '@ryanhelms/ui';
import type { FederatedDomainView } from '../types';
import s from '../registry.module.css';

export interface FederatedDomainRowProps {
  readonly domain: FederatedDomainView;
}

export function FederatedDomainRow({ domain }: FederatedDomainRowProps) {
  const pillTone = domain.lastError
    ? 'crit'
    : domain.verified && domain.status === 'active'
      ? 'ok'
      : 'warn';

  const pillLabel = domain.lastError
    ? 'sync error'
    : domain.verified
      ? domain.status
      : 'pending verification';

  return (
    <Surface as="article" depth="flat" padding="md">
      <div className={s.domainRow}>
        <div className={s.domainInfo}>
          <div className={s.badgeRow}>
            <span className={s.domainName}>{domain.domain}</span>
            <StatePill tone={pillTone}>{pillLabel}</StatePill>
            <Tag tone="brand">{domain.contractCount} contract{domain.contractCount === 1 ? '' : 's'}</Tag>
            {domain.catalogVersion && <Tag tone="neutral">catalog v{domain.catalogVersion}</Tag>}
          </div>
          <a
            className={s.inlineLink}
            href={domain.wellKnownUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {domain.wellKnownUrl}
          </a>
          {domain.lastError && (
            <span className={s.paramDesc}>Last error: {domain.lastError}</span>
          )}
        </div>

        <div className={s.badgeRow}>
          {domain.registryId && <span className={s.monoMeta}>id: {domain.registryId}</span>}
          {domain.lastSyncedAt && (
            <span className={s.monoMeta}>· synced {domain.lastSyncedAt.slice(0, 10)}</span>
          )}
        </div>
      </div>
    </Surface>
  );
}
