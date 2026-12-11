import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  EmptyState,
  NoticeBar,
  PageHead,
  StatePill,
  TabRail,
  TabRailContainer,
  type TabItem,
} from '@ryanhelms/ui';
import {
  fetchFederatedDomains,
  fetchProviders,
  fetchRegistryFeed,
  fetchWellKnownManifest,
  searchRegistry,
} from '../api';
import { ContractCard } from '../molecules/ContractCard';
import { RegistrySearchBar } from '../molecules/RegistrySearchBar';
import { ContractDetailModal } from '../organisms/ContractDetailModal';
import { FederationPanel } from '../organisms/FederationPanel';
import { LiveFeedPanel } from '../organisms/LiveFeedPanel';
import { ProvidersDirectoryPanel } from '../organisms/ProvidersDirectoryPanel';
import { PublishAndSelfHostGuide } from '../organisms/PublishAndSelfHostGuide';
import { RegistryStatsBand } from '../organisms/RegistryStatsBand';
import type {
  FederatedDomainView,
  FeedEventView,
  GuideTabId,
  ProviderAttestationView,
  RegistryTabId,
  SearchFilters,
  SearchHit,
  SearchResponse,
  WellKnownManifest,
} from '../types';
import s from '../registry.module.css';

export interface RegistryPageProps {
  readonly initialTab?: RegistryTabId;
}

const DEFAULT_FILTERS: SearchFilters = {
  q: '',
  kind: 'all',
  trust: 'all',
  cardinality: 'all',
  status: 'all',
  lang: 'all',
  limit: 30,
  offset: 0,
};

export function RegistryPage({ initialTab = 'catalog' }: RegistryPageProps = {}) {
  const [activeTab, setActiveTab] = useState<RegistryTabId>(initialTab);
  const [publishGuideTab, setPublishGuideTab] = useState<GuideTabId>('publish-org');
  const [manifest, setManifest] = useState<WellKnownManifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);

  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);
  const [searchResult, setSearchResult] = useState<SearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [providers, setProviders] = useState<readonly ProviderAttestationView[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);

  const [domains, setDomains] = useState<readonly FederatedDomainView[]>([]);
  const [domainsLoading, setDomainsLoading] = useState(false);
  const [domainsError, setDomainsError] = useState<string | null>(null);

  const [feedItems, setFeedItems] = useState<readonly FeedEventView[]>([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [selectedHit, setSelectedHit] = useState<SearchHit | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const loadManifest = useCallback(async (signal?: AbortSignal) => {
    setManifestError(null);
    try {
      const data = await fetchWellKnownManifest({ signal });
      setManifest(data);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setManifestError(err instanceof Error ? err.message : 'Failed to load registry manifest');
    }
  }, []);

  const loadProviders = useCallback(async (signal?: AbortSignal) => {
    setProvidersLoading(true);
    setProvidersError(null);
    try {
      const res = await fetchProviders({}, { signal });
      setProviders(res.items);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setProvidersError(err instanceof Error ? err.message : 'Failed to load providers');
    } finally {
      if (!signal?.aborted) setProvidersLoading(false);
    }
  }, []);

  const loadDomains = useCallback(async (signal?: AbortSignal) => {
    setDomainsLoading(true);
    setDomainsError(null);
    try {
      const res = await fetchFederatedDomains({ signal });
      setDomains(res.domains);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setDomainsError(err instanceof Error ? err.message : 'Failed to load federated domains');
    } finally {
      if (!signal?.aborted) setDomainsLoading(false);
    }
  }, []);

  const loadFeed = useCallback(async (signal?: AbortSignal) => {
    setFeedLoading(true);
    setFeedError(null);
    try {
      const res = await fetchRegistryFeed({ signal });
      setFeedItems(res.items);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setFeedError(err instanceof Error ? err.message : 'Failed to load live feed');
    } finally {
      if (!signal?.aborted) setFeedLoading(false);
    }
  }, []);

  // Load discovery manifest + directory counts on mount
  useEffect(() => {
    const controller = new AbortController();
    void loadManifest(controller.signal);
    void loadProviders(controller.signal);
    void loadDomains(controller.signal);
    void loadFeed(controller.signal);
    return () => controller.abort();
  }, [loadManifest, loadProviders, loadDomains, loadFeed]);

  // Execute live search whenever filters change
  useEffect(() => {
    const controller = new AbortController();
    const run = async () => {
      setSearchLoading(true);
      setSearchError(null);
      try {
        const res = await searchRegistry(filters, { signal: controller.signal });
        setSearchResult(res);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setSearchError(err instanceof Error ? err.message : 'Search failed');
      } finally {
        if (!controller.signal.aborted) setSearchLoading(false);
      }
    };
    void run();
    return () => controller.abort();
  }, [filters]);

  const tabs: readonly TabItem[] = [
    {
      id: 'catalog',
      label: 'Contracts & Catalog',
      hint: searchResult ? String(searchResult.totalMatches) : undefined,
    },
    {
      id: 'providers',
      label: 'Providers',
      hint: String(providers.length),
    },
    {
      id: 'federation',
      label: 'Federated Domains',
      hint: String(domains.length),
    },
    {
      id: 'publish',
      label: 'Publish & Self-Host',
    },
    {
      id: 'feed',
      label: 'Live Feed',
      hint: feedItems.length > 0 ? String(feedItems.length) : undefined,
    },
  ];

  const handleTabSelect = (id: string) => {
    if (id === 'catalog' || id === 'providers' || id === 'federation' || id === 'publish' || id === 'feed') {
      setActiveTab(id);
    }
  };

  const handleDomainRegistered = (domain: FederatedDomainView) => {
    setDomains((prev) => {
      const next = prev.filter((d) => d.domain !== domain.domain);
      return [domain, ...next];
    });
    void loadManifest();
    void loadFeed();
  };

  return (
    <div className={s.pageShell}>
      <PageHead
        eyebrow="Live Edge Registry"
        title={manifest?.name ?? 'Harness SPI Registry'}
        description="Search contracts, polyglot base objects, TCK conformance suites, attested providers, and federated /.well-known domains."
        meta={
          <div className={s.heroMetaRow}>
            <StatePill tone={manifestError ? 'warn' : 'ok'}>
              {manifestError ? 'offline / degraded' : `SPI v${manifest?.spiVersion ?? '0.2'}`}
            </StatePill>
            <span className={s.monoMeta}>
              catalog v{manifest?.catalogVersion ?? '0.8.0'} · {manifest?.registryId ?? 'open-harness-spi'}
            </span>
          </div>
        }
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void loadManifest();
              void loadProviders();
              void loadDomains();
              void loadFeed();
            }}
          >
            Sync catalog
          </Button>
        }
      />

      {manifestError && (
        <NoticeBar
          text={`Registry manifest error: ${manifestError}`}
          actionLabel="Retry"
          onAction={() => void loadManifest()}
          onDismiss={() => setManifestError(null)}
        />
      )}

      <RegistryStatsBand
        manifest={manifest}
        providerCount={providers.length}
        domainCount={domains.length}
        loading={!manifest && !manifestError}
      />

      <TabRail
        label="Registry sections"
        items={tabs}
        selectedId={activeTab}
        onSelect={handleTabSelect}
        orientation="horizontal"
        idPrefix="registry-main"
      />

      <TabRailContainer tabId={activeTab} idPrefix="registry-main">
        {activeTab === 'catalog' && (
          <div className={s.tabPanelBody}>
            <RegistrySearchBar
              filters={filters}
              onChange={setFilters}
              onReset={() => setFilters(DEFAULT_FILTERS)}
              totalMatches={searchResult?.totalMatches}
              searchMode={searchResult?.mode}
              estimatedTokensTotal={searchResult?.estimatedTokensTotal}
              loading={searchLoading}
            />

            {searchError && (
              <EmptyState
                title="Catalog search error"
                body={searchError}
                action={
                  <Button type="button" variant="secondary" onClick={() => setFilters({ ...filters })}>
                    Retry search
                  </Button>
                }
              />
            )}

            {!searchError && !searchLoading && (searchResult?.results.length ?? 0) === 0 && (
              <EmptyState
                title="No matching catalog artifacts"
                body="Adjust your search query or clear facet filters to browse all registered contracts and artifacts."
                action={
                  <Button type="button" variant="secondary" onClick={() => setFilters(DEFAULT_FILTERS)}>
                    Clear all filters
                  </Button>
                }
              />
            )}

            {!searchError && searchResult && searchResult.results.length > 0 && (
              <div className={s.cardGrid}>
                {searchResult.results.map((hit) => (
                  <ContractCard key={hit.chunkId} hit={hit} onInspect={setSelectedHit} />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'providers' && (
          <ProvidersDirectoryPanel
            providers={providers}
            loading={providersLoading}
            error={providersError}
            onRefresh={() => void loadProviders()}
          />
        )}

        {activeTab === 'federation' && (
          <FederationPanel
            domains={domains}
            loading={domainsLoading}
            error={domainsError}
            onRefresh={() => void loadDomains()}
            onOpenRegisterGuide={() => {
              setPublishGuideTab('federate-domain');
              setActiveTab('publish');
            }}
          />
        )}

        {activeTab === 'publish' && (
          <div className={s.tabPanelBody}>
            <PublishAndSelfHostGuide
              initialTab={publishGuideTab}
              onDomainRegistered={handleDomainRegistered}
            />
          </div>
        )}

        {activeTab === 'feed' && (
          <LiveFeedPanel
            items={feedItems}
            loading={feedLoading}
            error={feedError}
            onRefresh={() => void loadFeed()}
          />
        )}
      </TabRailContainer>

      <ContractDetailModal
        hit={selectedHit}
        open={selectedHit !== null}
        onClose={() => setSelectedHit(null)}
      />
    </div>
  );
}
