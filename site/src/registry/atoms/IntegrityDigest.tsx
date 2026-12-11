import { DigestBadge, type DigestVerifyState } from '@ryanhelms/ui';

export interface IntegrityDigestProps {
  readonly sha256: string | null | undefined;
  readonly verified?: DigestVerifyState;
  readonly label?: string;
}

export function IntegrityDigest({ sha256, verified = 'idle', label }: IntegrityDigestProps) {
  if (!sha256) return null;
  const title = label ? `${label}: ${sha256}` : `SHA-256: ${sha256}`;

  return <DigestBadge digest={sha256} verified={verified} length={10} title={title} />;
}
