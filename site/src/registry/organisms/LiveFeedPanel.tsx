import { Button, EmptyState, Surface, Tag } from '@ryanhelms/ui';
import { TrustBadge } from '../atoms/TrustBadge';
import type { FeedEventView } from '../types';
import s from '../registry.module.css';

export interface LiveFeedPanelProps {
  readonly items: readonly FeedEventView[];
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRefresh?: () => void;
}

export function LiveFeedPanel({
  items,
  loading = false,
  error = null,
  onRefresh,
}: LiveFeedPanelProps) {
  return (
    <div className={s.tabPanelBody}>
      <div className={s.searchMetaBar}>
        <span>Recent catalog publishes, federation syncs, and lifecycle events</span>
        {onRefresh && (
          <Button type="button" size="sm" variant="secondary" busy={loading} onClick={onRefresh}>
            Refresh feed
          </Button>
        )}
      </div>

      {error && (
        <EmptyState
          title="Unable to load live feed"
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

      {!error && items.length === 0 && (
        <EmptyState
          title={loading ? 'Loading live feed...' : 'No changelog events yet'}
          body="Contract publishes, updates, yanks, and domain syncs appear here in real time."
        />
      )}

      {!error && items.length > 0 && (
        <div className={s.feedList}>
          {items.map((ev) => (
            <Surface key={ev.id} as="article" depth="flat" padding="md">
              <div className={s.feedRow}>
                <div className={s.feedMain}>
                  <div className={s.badgeRow}>
                    <Tag tone="brand">{ev.eventType}</Tag>
                    {ev.trust && <TrustBadge trust={ev.trust} />}
                    {ev.contractId && <span className={s.cardId}>{ev.contractId}</span>}
                    {ev.version && <Tag tone="neutral">v{ev.version}</Tag>}
                  </div>
                  <p className={s.cardSummary}>{ev.summary}</p>
                </div>

                <div className={s.badgeRow}>
                  {ev.actor && <span className={s.monoMeta}>@{ev.actor}</span>}
                  {ev.createdAt && <span className={s.monoMeta}>{ev.createdAt.slice(0, 19).replace('T', ' ')}</span>}
                </div>
              </div>
            </Surface>
          ))}
        </div>
      )}
    </div>
  );
}
