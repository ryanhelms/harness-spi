import { Tag, type TagTone } from '@ryanhelms/ui';

export interface CardinalityPillProps {
  readonly cardinality: string | null | undefined;
  readonly failMode?: string | null;
}

const CARDINALITY_TONES: Readonly<Record<string, TagTone>> = {
  singleton: 'neutral',
  collection: 'brand',
  pipeline: 'warn',
};

export function CardinalityPill({ cardinality, failMode }: CardinalityPillProps) {
  if (!cardinality) return null;
  const normalized = cardinality.toLowerCase();
  const tone: TagTone = CARDINALITY_TONES[normalized] ?? 'neutral';
  const label = failMode ? `${cardinality} · ${failMode}` : cardinality;

  return (
    <Tag tone={tone} title={`Cardinality: ${cardinality}${failMode ? ` (${failMode})` : ''}`}>
      {label}
    </Tag>
  );
}
