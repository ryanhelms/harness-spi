import { useEffect, useState, type FormEvent } from 'react';
import {
  Button,
  CodeBlock,
  CommandBox,
  FactList,
  NoticeBar,
  Surface,
  TabRail,
  TabRailContainer,
  TextField,
  type Fact,
  type TabItem,
} from '@ryanhelms/ui';
import { registerFederatedDomain, validateExternalWellKnown } from '../api';
import type { FederatedDomainView, GuideTabId, WellKnownManifest } from '../types';
import s from '../registry.module.css';

export interface PublishAndSelfHostGuideProps {
  readonly initialTab?: GuideTabId;
  readonly onDomainRegistered?: (domain: FederatedDomainView) => void;
}

const GUIDE_TABS: readonly TabItem[] = [
  { id: 'publish-org', label: 'Publish @org' },
  { id: 'self-host-static', label: 'Self-Host Static Registry' },
  { id: 'writable-worker', label: 'Writable Server & Worker' },
  { id: 'federate-domain', label: 'Federate Domain' },
];

const STATIC_MANIFEST_EXAMPLE = `{
  "spiVersion": "0.2",
  "registryId": "acme-spi-catalog",
  "name": "Acme Corp Internal SPI Registry",
  "catalogVersion": "1.0.0",
  "baseUrl": "https://spi.acme.dev",
  "integrity": {
    "algorithm": "sha256",
    "manifestUrl": "/v0.1/integrity.json"
  },
  "endpoints": {
    "contracts": "/v0.1/contracts/index.json",
    "searchIndex": "/v0.1/search-index.json"
  }
}`;

export function PublishAndSelfHostGuide({ initialTab, onDomainRegistered }: PublishAndSelfHostGuideProps) {
  const [tab, setTab] = useState<GuideTabId>(initialTab ?? 'publish-org');

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  const [wellKnownUrl, setWellKnownUrl] = useState('https://');
  const [validating, setValidating] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [previewManifest, setPreviewManifest] = useState<WellKnownManifest | null>(null);
  const [statusBanner, setStatusBanner] = useState<{ readonly kind: 'ok' | 'err'; readonly message: string } | null>(
    null,
  );

  const handleTabSelect = (nextId: string) => {
    if (
      nextId === 'publish-org' ||
      nextId === 'self-host-static' ||
      nextId === 'writable-worker' ||
      nextId === 'federate-domain'
    ) {
      setTab(nextId);
    }
  };

  const validateUrlInput = (): string | null => {
    const trimmed = wellKnownUrl.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        return 'Federated registries MUST use https://';
      }
      if (parsed.pathname !== '/.well-known/harness-spi.json') {
        return 'URL path MUST end with /.well-known/harness-spi.json';
      }
      return null;
    } catch {
      return 'Enter a valid HTTPS URL like https://spi.example.com/.well-known/harness-spi.json';
    }
  };

  const handleValidateManifest = async () => {
    const validationErr = validateUrlInput();
    if (validationErr) {
      setStatusBanner({ kind: 'err', message: validationErr });
      return;
    }
    setValidating(true);
    setStatusBanner(null);
    setPreviewManifest(null);
    try {
      const manifest = await validateExternalWellKnown(wellKnownUrl.trim());
      setPreviewManifest(manifest);
      setStatusBanner({
        kind: 'ok',
        message: `Manifest verified: ${manifest.name} (${manifest.registryId}, catalog v${manifest.catalogVersion})`,
      });
    } catch (err: unknown) {
      setStatusBanner({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Unable to fetch manifest',
      });
    } finally {
      setValidating(false);
    }
  };

  const handleRegisterSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validationErr = validateUrlInput();
    if (validationErr) {
      setStatusBanner({ kind: 'err', message: validationErr });
      return;
    }
    setRegistering(true);
    setStatusBanner(null);
    try {
      const res = await registerFederatedDomain(wellKnownUrl.trim());
      setStatusBanner({
        kind: 'ok',
        message: `Federated ${res.domain}: synced ${res.contracts} contract(s).`,
      });
      onDomainRegistered?.({
        domain: res.domain,
        wellKnownUrl: res.wellKnownUrl,
        registryId: previewManifest?.registryId ?? res.domain,
        catalogVersion: previewManifest?.catalogVersion ?? null,
        verified: true,
        status: 'active',
        contractCount: res.contracts,
        lastEtag: null,
        lastSyncedAt: new Date().toISOString(),
        lastError: null,
        createdAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      setStatusBanner({
        kind: 'err',
        message: err instanceof Error ? err.message : 'Federation registration failed',
      });
    } finally {
      setRegistering(false);
    }
  };

  const previewFacts: readonly Fact[] = previewManifest
    ? [
        { term: 'Registry ID', value: previewManifest.registryId, mono: true },
        { term: 'Name', value: previewManifest.name },
        { term: 'Catalog Version', value: previewManifest.catalogVersion, mono: true },
        { term: 'SPI Version', value: previewManifest.spiVersion, mono: true },
        { term: 'Contracts', value: String(previewManifest.counts.contract ?? 0), mono: true },
      ]
    : [];

  return (
    <div className={s.snippetStack}>
      <TabRail
        label="Publish and self-host options"
        items={GUIDE_TABS}
        selectedId={tab}
        onSelect={handleTabSelect}
        orientation="horizontal"
        idPrefix="publish-guide"
      />

      <TabRailContainer tabId={tab} idPrefix="publish-guide">
        {tab === 'publish-org' && (
          <div className={s.guideGrid}>
            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>1. Authenticate &amp; Scaffold @org Contract</h3>
              <p className={s.cardSummary}>
                Register via GitHub OIDC or personal token (`0600` stored in `~/.config/harness-spi/credentials.json`)
                and scaffold a SemVer compatibility-epoch contract + companion TCK suite.
              </p>
              <CommandBox
                label="Authenticate publisher"
                prompt="$"
                command="harness-spi auth register --handle my-org --github-token $GITHUB_TOKEN"
              />
              <CommandBox
                label="Scaffold @org contract + TCK"
                prompt="$"
                command="harness-spi contract init @my-org/ticket-sync@1 --cardinality collection"
              />
            </Surface>

            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>2. Lint, Diff &amp; Publish Immutable Revision</h3>
              <p className={s.cardSummary}>
                The registry runs server-side schema linting, deep recursive breaking-change verification, and archives
                immutable R2 SemVer artifacts with Ed25519 manifest signing.
              </p>
              <CommandBox
                label="Lint & publish"
                prompt="$"
                command="harness-spi contract lint ./my-org__ticket-sync@1 && harness-spi contract publish ./my-org__ticket-sync@1"
              />
              <CommandBox
                label="Deprecate or yank if needed"
                prompt="$"
                command="harness-spi contract yank @my-org/ticket-sync@1 1.0.1 --reason 'Regression in query'"
              />
            </Surface>
          </div>
        )}

        {tab === 'self-host-static' && (
          <div className={s.guideGrid}>
            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>Static HTTPS Catalog Layout</h3>
              <p className={s.cardSummary}>
                Any static CDN, GitHub Pages, or S3 bucket serving `/.well-known/harness-spi.json` and
                `/v0.1/contracts/index.json` works directly as a read-only SPI registry or federated domain.
              </p>
              <CommandBox
                label="Build & serve local/static catalog"
                prompt="$"
                command="harness-spi serve --catalog-dir ./dist/catalog --port 4173"
              />
              <CommandBox
                label="Add private/org catalog to client config"
                prompt="$"
                command="harness-spi config catalog-add --id acme --source https://spi.acme.dev --scopes '@acme/*'"
              />
            </Surface>

            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>Sample /.well-known/harness-spi.json</h3>
              <CodeBlock
                label="manifest.json"
                language="json"
                code={STATIC_MANIFEST_EXAMPLE}
              />
            </Surface>
          </div>
        )}

        {tab === 'writable-worker' && (
          <div className={s.guideGrid}>
            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>Cloudflare Worker + D1 + R2 + Vectorize v2</h3>
              <p className={s.cardSummary}>
                Run your own writable Harness SPI Edge Registry with hybrid semantic + BM25 search, immutable R2 SemVer
                storage, publisher tokens, and Cron-driven domain federation.
              </p>
              <CommandBox
                label="Apply D1 migrations & deploy worker"
                prompt="$"
                command="cd site && npx wrangler d1 migrations apply harness-spi-db --remote && npm run deploy"
              />
            </Surface>

            <Surface depth="flat" padding="md" className={s.snippetStack}>
              <h3 className={s.cardTitle}>Seed Catalog &amp; Verify Deployment</h3>
              <p className={s.cardSummary}>
                Populate official contracts, base objects, TCK suites, and embeddings into D1/R2/Vectorize v2.
              </p>
              <CommandBox
                label="Seed core catalog"
                prompt="$"
                command="REGISTRY_ADMIN_TOKEN=$TOKEN node site/scripts/seed-registry.mjs"
              />
            </Surface>
          </div>
        )}

        {tab === 'federate-domain' && (
          <Surface depth="flat" padding="md" className={s.snippetStack}>
            <h3 className={s.cardTitle}>Register &amp; Verify a Federated Domain</h3>
            <p className={s.cardSummary}>
              Domains hosting `https://&lt;domain&gt;/.well-known/harness-spi.json` may publish reverse-DNS contracts
              (`&lt;domain&gt;/&lt;name&gt;@&lt;major&gt;`). Validate your manifest live or register for hourly sync.
            </p>

            {statusBanner && (
              <NoticeBar
                text={statusBanner.message}
                onDismiss={() => setStatusBanner(null)}
              />
            )}

            <form onSubmit={handleRegisterSubmit} className={s.snippetStack}>
              <div className={s.formRow}>
                <div className={s.formGrow}>
                  <TextField
                    label="Well-Known Manifest URL"
                    value={wellKnownUrl}
                    placeholder="https://spi.example.com/.well-known/harness-spi.json"
                    onChange={setWellKnownUrl}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  busy={validating}
                  onClick={handleValidateManifest}
                >
                  Validate Manifest
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  tone="brand"
                  busy={registering}
                >
                  Register Federated Domain
                </Button>
              </div>
            </form>

            {previewManifest && (
              <Surface depth="quiet" padding="md">
                <FactList facts={previewFacts} dense />
              </Surface>
            )}
          </Surface>
        )}
      </TabRailContainer>
    </div>
  );
}
