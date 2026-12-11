import { Badge, type BadgeTone } from '@ryanhelms/ui';

export interface TrustBadgeProps {
  readonly trust: string;
  readonly title?: string;
}

const TRUST_TONES: Readonly<Record<string, BadgeTone>> = {
  official: 'brand',
  verified: 'ok',
  community: 'neutral',
  local: 'neutral',
  deprecated: 'warn',
  yanked: 'crit',
};

const TRUST_LABELS: Readonly<Record<string, string>> = {
  official: 'official',
  verified: 'verified',
  community: 'community',
  local: 'local',
  deprecated: 'deprecated',
  yanked: 'yanked',
};

export function TrustBadge({ trust, title }: TrustBadgeProps) {
  const normalized = trust.toLowerCase();
  const tone: BadgeTone = TRUST_TONES[normalized] ?? 'neutral';
  const label = TRUST_LABELS[normalized] ?? trust;

  return (
    <Badge tone={tone} title={title ?? `Trust tier: ${label}`}>
      {label}
    </Badge>
  );
}
