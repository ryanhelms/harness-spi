import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { RegistryPage } from './pages/RegistryPage';

const MOCK_MANIFEST = {
  spiVersion: '0.2',
  registryId: 'open-harness-spi',
  name: 'Harness SPI Official Framework Catalog',
  catalogVersion: '0.8.0',
  baseUrl: 'https://harness-spi.helms.ai',
  updatedAt: '2026-12-11T10:00:00Z',
  integrity: {
    algorithm: 'sha256',
    manifestUrl: '/v0.1/integrity.json',
  },
  jwks: {
    keys: [
      {
        kid: 'hspi-2026-12',
        kty: 'OKP',
        crv: 'Ed25519',
        alg: 'EdDSA',
        use: 'sig',
        x: 'abc1234',
      },
    ],
  },
  endpoints: {
    search: '/v0.1/search',
    contracts: '/v0.1/contracts/index.json',
    providers: '/v0.1/providers/index.json',
    federate: '/api/v0.1/federate',
    feed: '/v0.1/feed.json',
  },
  counts: {
    contract: 11,
    'base-object': 6,
    pattern: 4,
    tck: 12,
    federatedDomains: 1,
    providers: 2,
  },
};

const MOCK_HITS = [
  {
    chunkId: 'contract:harness-discovery@1',
    kind: 'contract',
    id: 'harness-discovery@1',
    revision: '1.1.0',
    trust: 'official',
    status: 'stable',
    namespace: 'core',
    sourceDomain: null,
    title: 'Harness Discovery (harness-discovery@1)',
    url: '/v0.1/contracts/harness-discovery@1.json',
    summary: 'Discover installed AI coding harnesses, config paths, and rule watchers.',
    estimatedTokens: 420,
    sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    facets: {
      kind: 'contract',
      cardinality: 'singleton',
      failMode: 'fail-open',
      trust: 'official',
      transports: ['exec', 'state', 'hybrid'],
      languages: ['ts', 'python', 'go'],
      features: ['detect', 'resolve-homes'],
      tags: ['harness', 'discovery'],
    },
    score: 0.99,
  },
  {
    chunkId: 'contract:@acme/ticket-sync@1',
    kind: 'contract',
    id: '@acme/ticket-sync@1',
    revision: '1.0.0',
    trust: 'community',
    status: 'deprecated',
    namespace: 'org',
    sourceDomain: null,
    title: 'Ticket Sync (@acme/ticket-sync@1)',
    url: '/v0.1/contracts/@acme__ticket-sync@1.json',
    summary: 'Synchronize issue trackers into workspace context.',
    estimatedTokens: 310,
    sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    facets: {
      kind: 'contract',
      cardinality: 'collection',
      failMode: 'fail-open',
      trust: 'community',
      transports: ['exec'],
      languages: ['ts'],
      features: ['list'],
      tags: ['tickets'],
    },
    score: 0.72,
  },
];

const MOCK_CONTRACT_SPEC = {
  id: 'harness-discovery@1',
  name: 'Harness Discovery',
  version: '1.1.0',
  spiVersion: '0.2',
  status: 'deprecated',
  deprecationReason: 'Use harness-discovery@2 for v2 multi-workspace snapshots.',
  replacementId: 'harness-discovery@2',
  cardinality: 'singleton',
  failMode: 'fail-open',
  summary: 'Discover installed AI coding harnesses and config paths.',
  tags: ['harness', 'discovery'],
  synonyms: ['detect ai tools'],
  supportedTransports: ['exec', 'state', 'hybrid'],
  features: {
    required: ['detect', 'resolve-homes'],
    optional: ['scan'],
  },
  operations: {
    detect: {
      required: true,
      summary: 'Return detected harness IDs and config summaries.',
      errors: ['INVALID_PARAMS', 'UNAVAILABLE'],
      inputSchema: {
        type: 'object',
        required: ['scope'],
        properties: {
          scope: {
            type: 'string',
            enum: ['global', 'project'],
            description: 'Discovery scope.',
          },
          repoRoot: {
            type: ['string', 'null'],
            description: 'Optional workspace root path.',
          },
        },
      },
      outputSchema: {
        type: 'object',
        required: ['detectedIds'],
        properties: {
          detectedIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Detected harness identifiers.',
          },
        },
      },
    },
  },
  events: [
    {
      type: 'harness.changed',
      summary: 'Emitted when harness config files change.',
    },
  ],
};

const MOCK_VERSIONS = {
  spiVersion: '0.2',
  contract: 'harness-discovery@1',
  latest: '1.1.0',
  latestStable: '1.1.0',
  versions: [
    {
      version: '1.1.0',
      status: 'stable',
      trust: 'official',
      publisher: 'open-harness-spi',
      publishedAt: '2026-12-11T09:00:00Z',
      contractUrl: '/v0.1/contracts/harness-discovery@1/1.1.0/contract.json',
      contractSha256: '1111111111111111111111111111111111111111111111111111111111111111',
      tckUrl: '/v0.1/contracts/harness-discovery@1/1.1.0/tck.json',
      tckSha256: '2222222222222222222222222222222222222222222222222222222222222222',
    },
    {
      version: '1.0.0',
      status: 'yanked',
      trust: 'official',
      publisher: 'open-harness-spi',
      publishedAt: '2026-12-01T09:00:00Z',
      contractUrl: '/v0.1/contracts/harness-discovery@1/1.0.0/contract.json',
      contractSha256: '0000000000000000000000000000000000000000000000000000000000000000',
      tckUrl: null,
      tckSha256: null,
      yankedReason: 'Missing nullable configDir schema',
    },
  ],
};

const MOCK_PROVIDERS = {
  spiVersion: '0.2',
  count: 2,
  items: [
    {
      id: 'att-1',
      providerId: 'harness-detection',
      contractId: 'harness-discovery@1',
      contractVersion: '1.1.0',
      pluginName: 'harness-detection',
      pluginVersion: '0.3.1',
      repositoryUrl: 'https://github.com/ryanhelms/harness-detection',
      marketplace: 'ryanhelms/marketplace',
      tckPassed: true,
      tckChecksPassed: 10,
      tckChecksTotal: 10,
      tckSha256: '3333333333333333333333333333333333333333333333333333333333333333',
      publisherHandle: 'ryanhelms',
      trust: 'official',
      summary: 'Zero-dep harness discovery state + exec provider.',
      updatedAt: '2026-12-11T09:15:00Z',
    },
    {
      id: 'att-2',
      providerId: 'acme-tickets',
      contractId: '@acme/ticket-sync@1',
      contractVersion: '1.0.0',
      pluginName: 'acme-tickets',
      pluginVersion: '0.1.0',
      repositoryUrl: null,
      marketplace: null,
      tckPassed: true,
      tckChecksPassed: 4,
      tckChecksTotal: 4,
      tckSha256: '4444444444444444444444444444444444444444444444444444444444444444',
      publisherHandle: 'acme',
      trust: 'community',
      summary: 'Community ticket sync adapter.',
      updatedAt: '2026-12-11T08:00:00Z',
    },
  ],
};

const MOCK_DOMAINS = {
  ok: true,
  domains: [
    {
      domain: 'spi.acme.dev',
      well_known_url: 'https://spi.acme.dev/.well-known/harness-spi.json',
      registry_id: 'acme-spi',
      catalog_version: '1.2.0',
      verified: 1,
      status: 'active',
      contract_count: 3,
      last_etag: '"spi-abc"',
      last_synced_at: '2026-12-11T09:20:00Z',
      last_error: null,
      created_at: '2026-12-10T12:00:00Z',
    },
  ],
};

const MOCK_FEED = {
  ok: true,
  spiVersion: '0.2',
  items: [
    {
      id: 'ev-1',
      event_type: 'contract.published',
      contract_id: 'harness-discovery@1',
      version: '1.1.0',
      trust: 'official',
      summary: 'Published harness-discovery@1 v1.1.0 with nullable configDir schema',
      actor: 'open-harness-spi',
      created_at: '2026-12-11T09:00:00Z',
    },
  ],
};

function makeJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('RegistryPage & /registry routing', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    // Polyfill HTMLDialogElement.showModal/close in jsdom
    if (typeof HTMLDialogElement !== 'undefined') {
      HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      };
      HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
        this.removeAttribute('open');
      };
    }

    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(urlStr, 'https://harness-spi.helms.ai');
      const path = url.pathname;

      if (urlStr === 'https://spi.partner.dev/.well-known/harness-spi.json') {
        return makeJsonResponse({
          ...MOCK_MANIFEST,
          registryId: 'partner-spi',
          name: 'Partner SPI Catalog',
          catalogVersion: '2.0.0',
        });
      }

      if (path === '/.well-known/harness-spi.json') {
        return makeJsonResponse(MOCK_MANIFEST);
      }

      if (path === '/v0.1/search') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const trust = url.searchParams.get('trust');
        const kind = url.searchParams.get('kind');
        const cardinality = url.searchParams.get('cardinality');
        const status = url.searchParams.get('status');
        const lang = url.searchParams.get('lang');

        const filtered = MOCK_HITS.filter((hit) => {
          if (q && !`${hit.id} ${hit.title} ${hit.summary}`.toLowerCase().includes(q)) return false;
          if (trust && hit.trust !== trust) return false;
          if (kind && hit.kind !== kind) return false;
          if (cardinality && hit.facets.cardinality !== cardinality) return false;
          if (status && hit.status !== status) return false;
          if (lang && !hit.facets.languages.includes(lang)) return false;
          return true;
        });

        return makeJsonResponse({
          ok: true,
          mode: q ? 'hybrid-rrf' : 'facet-browse',
          query: q,
          totalMatches: filtered.length,
          returned: filtered.length,
          estimatedTokensTotal: filtered.reduce((sum, h) => sum + h.estimatedTokens, 0),
          results: filtered,
        });
      }

      if (path === '/v0.1/contracts/harness-discovery@1.json') {
        return makeJsonResponse(MOCK_CONTRACT_SPEC);
      }

      if (path === '/v0.1/contracts/harness-discovery@1/versions.json') {
        return makeJsonResponse(MOCK_VERSIONS);
      }

      if (path === '/v0.1/tck/harness-discovery@1.tck.json') {
        return makeJsonResponse({
          contract: 'harness-discovery@1',
          version: '1.1.0',
          summary: '10 checks covering detect, resolve-homes, and get-harness.',
          checks: new Array(10).fill({ id: 'chk' }),
          fixtures: [{ id: 'fix-1' }],
          negative: [{ id: 'neg-1' }],
          requiredFeatures: ['detect', 'resolve-homes'],
        });
      }

      if (path === '/v0.1/providers/index.json') {
        const contractParam = url.searchParams.get('contract');
        const items = contractParam
          ? MOCK_PROVIDERS.items.filter((p) => p.contractId === contractParam)
          : MOCK_PROVIDERS.items;
        return makeJsonResponse({ spiVersion: '0.2', count: items.length, items });
      }

      if (path === '/api/v0.1/federate') {
        if (init?.method === 'POST') {
          return makeJsonResponse({
            ok: true,
            domain: 'spi.partner.dev',
            wellKnownUrl: 'https://spi.partner.dev/.well-known/harness-spi.json',
            contracts: 4,
          });
        }
        return makeJsonResponse(MOCK_DOMAINS);
      }

      if (path === '/v0.1/feed.json') {
        return makeJsonResponse(MOCK_FEED);
      }

      return makeJsonResponse({ ok: false, error: `Not found: ${path}` }, 404);
    });

    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('navigates from landing page header and CTA to /registry and renders SiteHeader + RegistryPage', async () => {
    render(<App />);
    const exploreLink = screen.getByRole('link', { name: /explore live registry/i });
    expect(exploreLink).toHaveAttribute('href', '/registry');

    const landingNav = screen.getByRole('navigation', { name: 'Primary' });
    fireEvent.click(within(landingNav).getByRole('link', { name: 'Registry' }));

    expect(window.location.pathname).toBe('/registry');
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /harness spi official framework catalog/i })).toBeInTheDocument();
    });
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/');
    expect(within(nav).getByRole('link', { name: 'Registry' })).toHaveAttribute('href', '/registry');
    expect(within(nav).getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', '/docs');
    expect(screen.getByRole('link', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('filters catalog results via search input and facet selects', async () => {
    render(<RegistryPage />);

    await waitFor(() => {
      expect(screen.getByText('Harness Discovery (harness-discovery@1)')).toBeInTheDocument();
      expect(screen.getByText('Ticket Sync (@acme/ticket-sync@1)')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Trust'), { target: { value: 'community' } });

    await waitFor(() => {
      expect(screen.queryByText('Harness Discovery (harness-discovery@1)')).not.toBeInTheDocument();
      expect(screen.getByText('Ticket Sync (@acme/ticket-sync@1)')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /reset filters/i }));

    await waitFor(() => {
      expect(screen.getByText('Harness Discovery (harness-discovery@1)')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Search catalog'), { target: { value: 'discovery' } });
    await waitFor(() => {
      expect(screen.getByText('Harness Discovery (harness-discovery@1)')).toBeInTheDocument();
      expect(screen.queryByText('Ticket Sync (@acme/ticket-sync@1)')).not.toBeInTheDocument();
    });
  });

  it('opens ContractDetailModal showing operations, deprecation banner, SemVer history, and CLI snippets', async () => {
    render(<RegistryPage />);

    await waitFor(() => {
      expect(screen.getByText('Harness Discovery (harness-discovery@1)')).toBeInTheDocument();
    });

    const inspectButtons = screen.getAllByRole('button', { name: /inspect contract/i });
    fireEvent.click(inspectButtons[0]!);

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('Contract Deprecated')).toBeInTheDocument();
      expect(within(dialog).getByText('detect')).toBeInTheDocument();
      expect(within(dialog).getByText('detectedIds')).toBeInTheDocument();
      expect(within(dialog).getByText('v1.1.0')).toBeInTheDocument();
      expect(within(dialog).getByText('v1.0.0')).toBeInTheDocument();
    });

    // Click yanked v1.0.0 revision button to verify yank banner & snippet update
    fireEvent.click(within(dialog).getByRole('button', { name: 'v1.0.0' }));
    await waitFor(() => {
      expect(within(dialog).getByText(/Revision Yanked \(1\.0\.0\)/i)).toBeInTheDocument();
      expect(within(dialog).getByText(/Missing nullable configDir schema/i)).toBeInTheDocument();
    });

    // Switch CLI snippet tabs inside modal
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Codegen (TS/Py/Go)' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Python' }));
    expect(
      within(dialog).getByText(/harness-spi codegen harness-discovery@1 --lang py --version 1\.0\.0/i),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('tab', { name: 'Lockfile' }));
    expect(
      within(dialog).getByText(/harness-spi lock generate --contracts harness-discovery@1@1\.0\.0/i),
    ).toBeInTheDocument();
  });

  it('switches across Providers, Federated Domains, Publish & Self-Host, and Live Feed tabs', async () => {
    render(<RegistryPage />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Providers/i })).toBeInTheDocument();
    });

    // Providers tab
    fireEvent.click(screen.getByRole('tab', { name: /Providers/i }));
    await waitFor(() => {
      expect(screen.getByText('harness-detection')).toBeInTheDocument();
      expect(screen.getByText('TCK 10/10')).toBeInTheDocument();
    });

    // Federated Domains tab
    fireEvent.click(screen.getByRole('tab', { name: /Federated Domains/i }));
    await waitFor(() => {
      expect(screen.getByText('spi.acme.dev')).toBeInTheDocument();
    });

    // Publish & Self-Host tab + interactive Federate Domain form
    fireEvent.click(screen.getByRole('tab', { name: /Publish & Self-Host/i }));
    expect(screen.getByRole('tab', { name: 'Publish @org' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Self-Host Static Registry' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Writable Server & Worker' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Federate Domain' }));
    fireEvent.change(screen.getByLabelText('Well-Known Manifest URL'), {
      target: { value: 'https://spi.partner.dev/.well-known/harness-spi.json' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate Manifest' }));

    await waitFor(() => {
      expect(screen.getByText(/Manifest verified: Partner SPI Catalog/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Register Federated Domain' }));
    await waitFor(() => {
      expect(screen.getByText(/Federated spi\.partner\.dev: synced 4 contract\(s\)/i)).toBeInTheDocument();
    });

    // Live Feed tab
    fireEvent.click(screen.getByRole('tab', { name: /Live Feed/i }));
    await waitFor(() => {
      expect(screen.getByText(/Published harness-discovery@1 v1\.1\.0/i)).toBeInTheDocument();
    });
  });

  it('opens the Federate Domain sub-tab directly when clicking Register domain from Federated Domains', async () => {
    render(<RegistryPage />);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Federated Domains/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Federated Domains/i }));
    fireEvent.click(screen.getByRole('button', { name: /Register domain/i }));

    expect(screen.getByRole('tab', { name: /Publish & Self-Host/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Federate Domain' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Well-Known Manifest URL')).toBeInTheDocument();
  });
});
