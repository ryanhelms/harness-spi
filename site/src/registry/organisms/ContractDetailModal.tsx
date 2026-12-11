import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  FactList,
  NoticeBar,
  StatePill,
  Surface,
  Tag,
  type DataTableColumn,
  type Fact,
} from '@ryanhelms/ui';
import {
  contractSlug,
  fetchContractSpec,
  fetchContractTckSummary,
  fetchContractVersions,
  fetchProviders,
  RegistryApiError,
} from '../api';
import { CardinalityPill } from '../atoms/CardinalityPill';
import { IntegrityDigest } from '../atoms/IntegrityDigest';
import { TrustBadge } from '../atoms/TrustBadge';
import { CliSnippetTabs } from '../molecules/CliSnippetTabs';
import { ProviderCard } from '../molecules/ProviderCard';
import type {
  ContractOperationView,
  ContractRevisionView,
  ContractSchemaFieldView,
  ContractSpecView,
  ProviderAttestationView,
  SearchHit,
  TckSuiteSummaryView,
  VersionsResponse,
} from '../types';
import s from '../registry.module.css';

export interface ContractDetailModalProps {
  readonly hit: SearchHit | null;
  readonly open: boolean;
  readonly onClose: () => void;
}

function formatSchemaType(field: ContractSchemaFieldView): string {
  if (field.$ref) {
    const refName = field.$ref.split('/').pop() ?? field.$ref;
    return `$ref(${refName})`;
  }
  if (field.oneOf && field.oneOf.length > 0) {
    return field.oneOf.map(formatSchemaType).join(' | ');
  }
  if (field.anyOf && field.anyOf.length > 0) {
    return field.anyOf.map(formatSchemaType).join(' | ');
  }
  if (field.enum && field.enum.length > 0) {
    return `enum(${field.enum.map((v) => String(v)).join(' | ')})`;
  }
  const base = Array.isArray(field.type)
    ? field.type.join(' | ')
    : typeof field.type === 'string'
      ? field.type
      : 'any-json';
  if (base === 'array' && field.items) {
    return `${formatSchemaType(field.items)}[]`;
  }
  return field.format ? `${base}<${field.format}>` : base;
}

function SchemaFieldsList({
  title,
  schema,
}: {
  readonly title: string;
  readonly schema?: ContractSchemaFieldView;
}) {
  const entries = schema?.properties ? Object.entries(schema.properties) : [];
  const requiredSet = new Set(schema?.required ?? []);

  return (
    <div className={s.schemaBox}>
      <span className={s.schemaTitle}>{title}</span>
      {entries.length === 0 ? (
        <span className={s.paramDesc}>
          {schema ? `Schema type: ${formatSchemaType(schema)}` : 'No structured fields declared.'}
        </span>
      ) : (
        <ul className={s.schemaParamList}>
          {entries.map(([fieldName, fieldDef]) => (
            <li key={fieldName} className={s.schemaParamItem}>
              <div className={s.schemaParamTop}>
                <span className={s.paramName}>{fieldName}</span>
                <span className={s.paramType}>{formatSchemaType(fieldDef)}</span>
                {requiredSet.has(fieldName) && <Tag tone="brand">required</Tag>}
                {fieldDef.deprecated && <Tag tone="warn">deprecated</Tag>}
              </div>
              {fieldDef.description && <span className={s.paramDesc}>{fieldDef.description}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ContractDetailModal({ hit, open, onClose }: ContractDetailModalProps) {
  const [spec, setSpec] = useState<ContractSpecView | null>(null);
  const [versions, setVersions] = useState<VersionsResponse | null>(null);
  const [tck, setTck] = useState<TckSuiteSummaryView | null>(null);
  const [providers, setProviders] = useState<readonly ProviderAttestationView[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !hit) return;
    const controller = new AbortController();
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);
      setSpec(null);
      setVersions(null);
      setTck(null);
      setProviders([]);
      setSelectedVersion(hit.revision);

      try {
        const specPromise = fetchContractSpec(hit.id, { signal: controller.signal }).catch((err: unknown) => {
          if (err instanceof RegistryApiError && err.status === 404) return null;
          throw err;
        });
        const versionsPromise = fetchContractVersions(hit.id, { signal: controller.signal }).catch(() => null);
        const tckPromise = fetchContractTckSummary(hit.id, null, { signal: controller.signal }).catch(() => null);
        const providersPromise = fetchProviders({ contract: hit.id }, { signal: controller.signal }).catch(() => ({
          ok: true,
          count: 0,
          items: [],
        }));

        const [loadedSpec, loadedVersions, loadedTck, loadedProviders] = await Promise.all([
          specPromise,
          versionsPromise,
          tckPromise,
          providersPromise,
        ]);
        if (cancelled) return;
        setSpec(loadedSpec);
        setVersions(loadedVersions);
        setTck(loadedTck);
        setProviders(loadedProviders.items);
        if (loadedVersions?.latest) {
          setSelectedVersion(loadedVersions.latest);
        } else if (loadedSpec?.version) {
          setSelectedVersion(loadedSpec.version);
        }
      } catch (err: unknown) {
        if (cancelled || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load contract details');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, hit]);

  const activeVersion = selectedVersion ?? spec?.version ?? hit?.revision ?? '1.0.0';
  const slug = hit ? contractSlug(hit.id) : '';
  const activeRevisionRow = versions?.versions.find((v) => v.version === activeVersion) ?? null;

  const isYanked = activeRevisionRow?.status === 'yanked' || spec?.status === 'yanked' || hit?.status === 'yanked';
  const isDeprecated =
    Boolean(spec?.deprecation?.deprecated) || spec?.status === 'deprecated' || hit?.status === 'deprecated';

  const metadataFacts: readonly Fact[] = useMemo(() => {
    if (!hit) return [];
    const facts: Fact[] = [
      { term: 'Contract ID', value: hit.id, mono: true },
      { term: 'Active Version', value: activeVersion, mono: true },
      { term: 'Kind', value: hit.kind, mono: true },
      { term: 'Cardinality', value: spec?.cardinality ?? hit.facets.cardinality ?? 'singleton', mono: true },
      { term: 'Fail Mode', value: spec?.failMode ?? hit.facets.failMode ?? 'fail-open', mono: true },
      {
        term: 'Transports',
        value:
          (spec?.supportedTransports.length ? spec.supportedTransports : hit.facets.transports).join(', ') || 'exec',
        mono: true,
      },
    ];
    if (spec?.features.required.length) {
      facts.push({ term: 'Required Features', value: spec.features.required.join(', '), mono: true });
    }
    if (spec?.features.optional.length) {
      facts.push({ term: 'Optional Features', value: spec.features.optional.join(', '), mono: true });
    }
    if (hit.sourceDomain) {
      facts.push({ term: 'Source Domain', value: hit.sourceDomain, mono: true });
    }
    return facts;
  }, [hit, spec, activeVersion]);

  const revisionColumns: readonly DataTableColumn<ContractRevisionView>[] = useMemo(
    () => [
      {
        key: 'version',
        header: 'Version',
        accessor: 'version',
        mono: true,
        render: (row) => (
          <Button
            type="button"
            size="xs"
            variant={row.version === activeVersion ? 'primary' : 'secondary'}
            tone={row.version === activeVersion ? 'brand' : 'neutral'}
            onClick={() => setSelectedVersion(row.version)}
          >
            v{row.version}
          </Button>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        accessor: 'status',
        render: (row) => (
          <StatePill
            tone={row.status === 'yanked' ? 'crit' : row.status === 'deprecated' ? 'warn' : 'ok'}
          >
            {row.status}
          </StatePill>
        ),
      },
      {
        key: 'trust',
        header: 'Trust',
        accessor: 'trust',
        render: (row) => <TrustBadge trust={row.trust} />,
      },
      {
        key: 'publisher',
        header: 'Publisher',
        accessor: 'publisher',
        mono: true,
      },
      {
        key: 'contractSha256',
        header: 'Contract Digest',
        accessor: 'contractSha256',
        render: (row) => <IntegrityDigest sha256={row.contractSha256} label="Contract SHA-256" />,
      },
      {
        key: 'publishedAt',
        header: 'Published',
        accessor: 'publishedAt',
        mono: true,
        render: (row) => row.publishedAt.slice(0, 10) || '—',
      },
    ],
    [activeVersion],
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="wide"
      title={spec?.name ?? hit?.title ?? 'Contract Details'}
      description={hit ? `${hit.id} · v${activeVersion}` : undefined}
      footer={
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {hit && (
        <div className={s.modalBody}>
          {error && <NoticeBar text={`Could not load full specification: ${error}`} onDismiss={() => setError(null)} />}

          {isYanked && (
            <div className={s.bannerCrit} role="alert">
              <strong>Revision Yanked ({activeVersion})</strong>
              <span>
                {activeRevisionRow?.yankedReason ??
                  'This contract revision has been yanked. Pin a non-yanked stable release in your lockfile.'}
              </span>
            </div>
          )}

          {isDeprecated && (
            <div className={s.bannerWarn} role="status">
              <strong>Contract Deprecated</strong>
              <span>
                {spec?.deprecation?.reason ?? 'This contract is deprecated and scheduled for retirement.'}
                {spec?.deprecation?.replacementId
                  ? ` Recommended replacement: ${spec.deprecation.replacementId}.`
                  : ''}
              </span>
            </div>
          )}

          <div className={s.badgeRow}>
            <TrustBadge trust={spec?.trust ?? hit.trust} />
            <CardinalityPill cardinality={spec?.cardinality ?? hit.facets.cardinality} failMode={spec?.failMode ?? hit.facets.failMode} />
            <StatePill tone={isYanked ? 'crit' : isDeprecated ? 'warn' : 'ok'}>
              {spec?.status ?? hit.status}
            </StatePill>
            <IntegrityDigest sha256={activeRevisionRow?.contractSha256 ?? spec?.sha256 ?? hit.sha256} />
          </div>

          <p className={s.cardSummary}>{spec?.summary ?? hit.summary}</p>

          <Surface depth="quiet" padding="md">
            <FactList facts={metadataFacts} dense />
          </Surface>

          {loading && <p className={s.monoMeta}>Loading specification, revisions, and TCK attestations...</p>}

          {spec && spec.operations.length > 0 && (
            <section className={s.modalSection} aria-label="Contract operations">
              <h3 className={s.sectionHeading}>Operations ({spec.operations.length})</h3>
              {spec.operations.map((op: ContractOperationView) => (
                <Surface key={op.name} depth="flat" padding="md" className={s.opCard}>
                  <div className={s.opHeader}>
                    <div className={s.badgeRow}>
                      <span className={s.opName}>{op.name}</span>
                      <Tag tone={op.required ? 'brand' : 'neutral'}>
                        {op.required ? 'required' : 'optional'}
                      </Tag>
                      {op.feature && <Tag tone="neutral">feature: {op.feature}</Tag>}
                      {op.deprecated && <Tag tone="warn">deprecated</Tag>}
                    </div>
                    {op.errors.length > 0 && (
                      <span className={s.monoMeta}>errors: {op.errors.join(', ')}</span>
                    )}
                  </div>
                  {op.summary && <p className={s.cardSummary}>{op.summary}</p>}
                  <div className={s.schemaSplit}>
                    <SchemaFieldsList title="Input Parameters" schema={op.inputSchema} />
                    <SchemaFieldsList title="Output Properties" schema={op.outputSchema} />
                  </div>
                </Surface>
              ))}
            </section>
          )}

          {spec && spec.events.length > 0 && (
            <section className={s.modalSection} aria-label="Contract events">
              <h3 className={s.sectionHeading}>Typed Events ({spec.events.length})</h3>
              <div className={s.badgeRow}>
                {spec.events.map((ev) => (
                  <Tag key={ev.type} tone={ev.deprecated ? 'warn' : 'neutral'} title={ev.summary}>
                    {ev.type}
                  </Tag>
                ))}
              </div>
            </section>
          )}

          <section className={s.modalSection} aria-label="SemVer revision history">
            <h3 className={s.sectionHeading}>
              SemVer Revisions {versions ? `(${versions.versions.length})` : ''}
            </h3>
            {versions && versions.versions.length > 0 ? (
              <DataTable
                rows={[...versions.versions]}
                columns={[...revisionColumns]}
                rowKey={(row) => row.version}
                caption={`Published SemVer revisions for ${hit.id}`}
              />
            ) : (
              <EmptyState
                tone="plain"
                title="No archived SemVer history"
                body={`Floating revision v${activeVersion} is active.`}
              />
            )}
          </section>

          <section className={s.modalSection} aria-label="TCK and attested providers">
            <h3 className={s.sectionHeading}>
              TCK Conformance &amp; Attested Providers ({providers.length})
            </h3>
            {tck && (
              <Surface depth="quiet" padding="sm">
                <div className={s.badgeRow}>
                  <StatePill tone="ok">TCK Suite</StatePill>
                  <Tag tone="brand">{tck.checkCount} checks</Tag>
                  <Tag tone="neutral">{tck.fixtureCount} fixtures</Tag>
                  <Tag tone="neutral">{tck.negativeCount} negative</Tag>
                  <span className={s.cardSummary}>{tck.summary}</span>
                </div>
              </Surface>
            )}
            {providers.length > 0 ? (
              <div className={s.cardGrid}>
                {providers.map((prov) => (
                  <ProviderCard key={prov.id} provider={prov} />
                ))}
              </div>
            ) : (
              <EmptyState
                tone="plain"
                title="No attested providers registered yet"
                body="Run `harness-spi verify` and publish a provider attestation to appear here."
              />
            )}
          </section>

          <section className={s.modalSection} aria-label="CLI and codegen snippets">
            <h3 className={s.sectionHeading}>CLI &amp; SDK Snippets</h3>
            <CliSnippetTabs
              contractId={hit.id}
              version={activeVersion}
              slug={slug}
              idPrefix="modal-cli"
            />
          </section>
        </div>
      )}
    </Dialog>
  );
}
