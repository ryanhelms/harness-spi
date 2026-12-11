import { StatePill, Surface, Tag } from '@ryanhelms/ui';
import { IntegrityDigest } from '../atoms/IntegrityDigest';
import { TrustBadge } from '../atoms/TrustBadge';
import type { ProviderAttestationView } from '../types';
import s from '../registry.module.css';

export interface ProviderCardProps {
  readonly provider: ProviderAttestationView;
}

export function ProviderCard({ provider }: ProviderCardProps) {
  return (
    <Surface as="article" depth="flat" padding="md" className={s.itemCard}>
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <div>
            <h3 className={s.cardTitle}>{provider.pluginName || provider.providerId}</h3>
            <span className={s.cardId}>
              {provider.providerId} → {provider.contractId}
            </span>
          </div>
          <StatePill tone={provider.tckPassed ? 'ok' : 'crit'}>
            {provider.tckPassed
              ? `TCK ${provider.tckChecksPassed}/${provider.tckChecksTotal}`
              : `TCK failed (${provider.tckChecksPassed}/${provider.tckChecksTotal})`}
          </StatePill>
        </div>

        <div className={s.badgeRow}>
          <TrustBadge trust={provider.trust} />
          <Tag tone="neutral">contract v{provider.contractVersion}</Tag>
          <Tag tone="neutral">plugin v{provider.pluginVersion}</Tag>
          <Tag tone="neutral">@{provider.publisherHandle}</Tag>
        </div>

        {provider.summary && <p className={s.cardSummary}>{provider.summary}</p>}
      </div>

      <div className={s.cardFooter}>
        <div className={s.badgeRow}>
          <IntegrityDigest sha256={provider.tckSha256} verified={provider.tckPassed ? 'verified' : 'mismatch'} label="TCK SHA-256" />
          {provider.marketplace && <span className={s.monoMeta}>{provider.marketplace}</span>}
        </div>
        {provider.repositoryUrl && (
          <a
            className={s.inlineLink}
            href={provider.repositoryUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Source →
          </a>
        )}
      </div>
    </Surface>
  );
}
