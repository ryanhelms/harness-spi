import { Button, StatePill, Surface, Tag } from '@ryanhelms/ui';
import { CardinalityPill } from '../atoms/CardinalityPill';
import { IntegrityDigest } from '../atoms/IntegrityDigest';
import { TrustBadge } from '../atoms/TrustBadge';
import type { SearchHit } from '../types';
import s from '../registry.module.css';

export interface ContractCardProps {
  readonly hit: SearchHit;
  readonly onInspect: (hit: SearchHit) => void;
}

function statusTone(status: string): 'ok' | 'warn' | 'crit' | 'neutral' {
  const norm = status.toLowerCase();
  if (norm === 'stable') return 'ok';
  if (norm === 'deprecated' || norm === 'experimental') return 'warn';
  if (norm === 'yanked' || norm === 'archived') return 'crit';
  return 'neutral';
}

export function ContractCard({ hit, onInspect }: ContractCardProps) {
  const displayTags = hit.facets.tags.slice(0, 4);

  return (
    <Surface as="article" depth="flat" padding="md" className={s.itemCard}>
      <div className={s.cardHeader}>
        <div className={s.cardTitleRow}>
          <div>
            <h3 className={s.cardTitle}>{hit.title}</h3>
            <span className={s.cardId}>{hit.id}</span>
          </div>
          <StatePill tone={statusTone(hit.status)}>{hit.status}</StatePill>
        </div>

        <div className={s.badgeRow}>
          <Tag tone="neutral">{hit.kind}</Tag>
          <TrustBadge trust={hit.trust} />
          <CardinalityPill cardinality={hit.facets.cardinality} failMode={hit.facets.failMode} />
          {hit.sourceDomain && <Tag tone="brand">{hit.sourceDomain}</Tag>}
        </div>

        <p className={s.cardSummary}>{hit.summary}</p>

        {displayTags.length > 0 && (
          <div className={s.badgeRow}>
            {displayTags.map((tag) => (
              <Tag key={tag} tone="neutral">
                {tag}
              </Tag>
            ))}
          </div>
        )}
      </div>

      <div className={s.cardFooter}>
        <div className={s.badgeRow}>
          <span className={s.monoMeta}>v{hit.revision}</span>
          {hit.estimatedTokens > 0 && <span className={s.monoMeta}>· ~{hit.estimatedTokens} tok</span>}
          <IntegrityDigest sha256={hit.sha256} />
        </div>
        <Button type="button" size="sm" variant="secondary" tone="brand" onClick={() => onInspect(hit)}>
          Inspect {hit.kind === 'contract' ? 'contract' : 'artifact'} →
        </Button>
      </div>
    </Surface>
  );
}
