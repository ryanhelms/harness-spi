import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  PluginSiteTemplate,
  SiteFooter,
  SiteHeader,
  type SiteFooterLink,
  type SiteNavLink,
  type StatusBarItem,
} from '@ryanhelms/ui';
import {
  DocsBrowser,
  DocsSearchModal,
  useDocsRouter,
  type DocsVirtualModule,
} from '@ryanhelms/docs';
import docsBundle from 'virtual:plugin-docs';
import rawConfig from '../plugin.site.json';
import { RegistryPage } from './registry/pages/RegistryPage';
import type { RegistryTabId } from './registry/types';
import s from './registry/registry.module.css';
import type { PluginSiteConfig, PluginVersionMeta } from './types';

const siteConfig = rawConfig as PluginSiteConfig;

const FALLBACK_META: PluginVersionMeta = {
  name: siteConfig.name,
  version: siteConfig.version,
  tag: `v${siteConfig.version}`,
  commit: 'dev',
  builtAt: '2026-12-10T00:00:00Z',
  marketplace: siteConfig.marketplace,
  source: 'plugin.site.json',
};

export interface AppProps {
  config?: PluginSiteConfig;
  meta?: PluginVersionMeta;
  docs?: DocsVirtualModule;
}

function getInitialTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function resolveRegistryTab(pathname: string): RegistryTabId {
  const clean = pathname.replace(/\/+$/, '');
  if (clean === '/registry/providers') return 'providers';
  if (clean === '/registry/federation') return 'federation';
  if (clean === '/registry/publish') return 'publish';
  if (clean === '/registry/feed') return 'feed';
  return 'catalog';
}

export function App({ config = siteConfig, meta, docs = docsBundle }: AppProps = {}) {
  const versionMeta: PluginVersionMeta =
    meta ?? (typeof __PLUGIN_META__ !== 'undefined' ? __PLUGIN_META__ : FALLBACK_META);

  const { pathname, route, isDocs, navigate } = useDocsRouter();
  const [searchOpen, setSearchOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(getInitialTheme);

  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  const isRegistry = normalizedPath === '/registry' || normalizedPath.startsWith('/registry/');
  const registryTab = resolveRegistryTab(normalizedPath);

  useEffect(() => {
    if (!isRegistry) return;
    document.documentElement.dataset.theme = theme;
    document.title = `${config.displayName} Registry · ${versionMeta.tag}`;
    try {
      localStorage.setItem('helms-plugin-theme', theme);
    } catch {
      // Ignore private browsing storage restrictions
    }
  }, [isRegistry, theme, config.displayName, versionMeta.tag]);

  // Support Cmd/Ctrl+K search shortcut even while browsing the landing page or registry
  useEffect(() => {
    if (isDocs) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDocs]);

  const hasDocs = docs.manifest.conceptCount > 0;

  const registryNavLinks: readonly SiteNavLink[] = useMemo(() => {
    const links: SiteNavLink[] = [
      { label: 'Overview', href: '/', active: false },
      { label: 'Registry', href: '/registry', active: true },
    ];
    if (hasDocs) {
      links.push({ label: 'Documentation', href: '/docs', active: false });
    }
    return links;
  }, [hasDocs]);

  const registryStatusItems: readonly StatusBarItem[] = useMemo(
    () => [
      { id: 'plugin', label: 'plugin', value: config.name, align: 'start' },
      { id: 'version', label: 'version', value: versionMeta.tag, tone: 'ok', align: 'start' },
      { id: 'commit', label: 'commit', value: versionMeta.commit, align: 'start' },
      { id: 'surface', label: 'surface', value: 'registry', tone: 'accent', align: 'end' },
      { id: 'theme', label: 'theme', value: theme, align: 'end' },
    ],
    [config.name, versionMeta, theme],
  );

  const registryFooterLinks: readonly SiteFooterLink[] = useMemo(() => {
    const links: SiteFooterLink[] = [
      { label: 'Overview', href: '/' },
      { label: 'Registry', href: '/registry' },
    ];
    if (hasDocs) {
      links.push({ label: 'Documentation', href: '/docs' });
      links.push({ label: 'llms.txt', href: '/llms.txt' });
    }
    links.push(
      { label: '.well-known/harness-spi.json', href: '/.well-known/harness-spi.json' },
      { label: 'Source repository', href: config.repository, external: true },
      { label: 'version.json', href: '/version.json' },
    );
    return links;
  }, [hasDocs, config.repository]);

  if (isRegistry) {
    return (
      <>
        <SiteHeader
          brandName={config.displayName}
          brandHref="/"
          versionTag={versionMeta.tag}
          versionTitle={`Deployed plugin version (${versionMeta.source})`}
          navLinks={registryNavLinks}
          onNavigate={navigate}
          onSearchClick={hasDocs ? () => setSearchOpen(true) : undefined}
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          repositoryUrl={config.repository}
          repositoryLabel="GitHub"
        />

        <main id="main-content">
          <RegistryPage initialTab={registryTab} />
        </main>

        <SiteFooter
          stateLabel={versionMeta.tag}
          statusItems={registryStatusItems}
          links={registryFooterLinks}
          onNavigate={navigate}
        />

        {hasDocs && (
          <DocsSearchModal
            open={searchOpen}
            onClose={() => setSearchOpen(false)}
            manifest={docs.manifest}
            initialSearchIndex={docs.searchIndex}
            onNavigate={navigate}
          />
        )}
      </>
    );
  }

  return (
    <>
      {!isDocs && (
        <aside className={s.landingRegistryStrip} aria-label="Live SPI Registry">
          <div className={s.landingRegistryInner}>
            <div className={s.landingRegistryCopy}>
              <Badge tone="brand">Live Edge Registry</Badge>
              <span>
                Browse contracts, SemVer revision archives, TCK-attested providers, and federated domains.
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              tone="brand"
              onClick={() => navigate('/registry')}
            >
              Explore Live Registry →
            </Button>
          </div>
        </aside>
      )}
      <PluginSiteTemplate
        config={config}
        meta={versionMeta}
        hasDocs={hasDocs}
        docsConceptCount={docs.manifest.conceptCount}
        isDocsView={isDocs}
        onNavigate={navigate}
        onSearchClick={hasDocs ? () => setSearchOpen(true) : undefined}
        docsView={
          <DocsBrowser
            manifest={docs.manifest}
            route={route}
            onNavigate={navigate}
            inlineConcepts={docs.inlineConcepts}
            initialSearchIndex={docs.searchIndex}
            searchOpen={searchOpen}
            onSearchOpenChange={setSearchOpen}
          />
        }
      />
      {!isDocs && hasDocs && (
        <DocsSearchModal
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          manifest={docs.manifest}
          initialSearchIndex={docs.searchIndex}
          onNavigate={navigate}
        />
      )}
    </>
  );
}
