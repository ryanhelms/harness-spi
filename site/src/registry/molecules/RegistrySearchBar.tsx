import { Button, LabeledSelect, Surface, TextField, type SelectOption } from '@ryanhelms/ui';
import type { SearchFilters } from '../types';
import s from '../registry.module.css';

export interface RegistrySearchBarProps {
  readonly filters: SearchFilters;
  readonly onChange: (next: SearchFilters) => void;
  readonly onReset: () => void;
  readonly totalMatches?: number;
  readonly searchMode?: string;
  readonly estimatedTokensTotal?: number;
  readonly loading?: boolean;
}

const KIND_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All kinds' },
  { value: 'contract', label: 'Contract' },
  { value: 'base-object', label: 'Base Object' },
  { value: 'pattern', label: 'Pattern' },
  { value: 'tck', label: 'TCK Suite' },
  { value: 'schema', label: 'Schema' },
  { value: 'template', label: 'Template' },
];

const TRUST_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All trust tiers' },
  { value: 'official', label: 'Official' },
  { value: 'verified', label: 'Verified' },
  { value: 'community', label: 'Community' },
];

const CARDINALITY_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All cardinalities' },
  { value: 'singleton', label: 'Singleton' },
  { value: 'collection', label: 'Collection' },
  { value: 'pipeline', label: 'Pipeline' },
];

const STATUS_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'stable', label: 'Stable' },
  { value: 'experimental', label: 'Experimental' },
  { value: 'deprecated', label: 'Deprecated' },
  { value: 'yanked', label: 'Yanked' },
];

const LANG_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All languages' },
  { value: 'ts', label: 'TypeScript (.mts)' },
  { value: 'esm', label: 'ESM JavaScript' },
  { value: 'python', label: 'Python 3.11+' },
  { value: 'go', label: 'Go 1.22+' },
  { value: 'bash', label: 'Bash / CLI Bridge' },
];

export function RegistrySearchBar({
  filters,
  onChange,
  onReset,
  totalMatches,
  searchMode,
  estimatedTokensTotal,
  loading = false,
}: RegistrySearchBarProps) {
  const hasActiveFilters = Boolean(
    (filters.q && filters.q.trim().length > 0) ||
      (filters.kind && filters.kind !== 'all') ||
      (filters.trust && filters.trust !== 'all') ||
      (filters.cardinality && filters.cardinality !== 'all') ||
      (filters.status && filters.status !== 'all') ||
      (filters.lang && filters.lang !== 'all'),
  );

  const update = (patch: Partial<SearchFilters>) => {
    onChange({ ...filters, ...patch, offset: 0 });
  };

  return (
    <Surface as="section" depth="flat" padding="md" className={s.searchBarCard} aria-label="Registry search and filters">
      <div className={s.searchInputRow}>
        <div className={s.searchInputGrow}>
          <TextField
            label="Search catalog"
            value={filters.q ?? ''}
            placeholder="Search contracts, capabilities, base objects, or @org/contract..."
            onChange={(value) => update({ q: value })}
          />
        </div>
        {hasActiveFilters && (
          <Button type="button" variant="secondary" size="md" onClick={onReset}>
            Reset filters
          </Button>
        )}
      </div>

      <div className={s.filtersGrid}>
        <LabeledSelect
          label="Kind"
          size="sm"
          value={filters.kind ?? 'all'}
          options={KIND_OPTIONS}
          onChange={(value) => update({ kind: value })}
        />
        <LabeledSelect
          label="Trust"
          size="sm"
          value={filters.trust ?? 'all'}
          options={TRUST_OPTIONS}
          onChange={(value) => update({ trust: value })}
        />
        <LabeledSelect
          label="Cardinality"
          size="sm"
          value={filters.cardinality ?? 'all'}
          options={CARDINALITY_OPTIONS}
          onChange={(value) => update({ cardinality: value })}
        />
        <LabeledSelect
          label="Status"
          size="sm"
          value={filters.status ?? 'all'}
          options={STATUS_OPTIONS}
          onChange={(value) => update({ status: value })}
        />
        <LabeledSelect
          label="Language"
          size="sm"
          value={filters.lang ?? 'all'}
          options={LANG_OPTIONS}
          onChange={(value) => update({ lang: value })}
        />
      </div>

      <div className={s.searchMetaBar}>
        <span>
          {loading
            ? 'Querying registry...'
            : `${totalMatches ?? 0} matching item${totalMatches === 1 ? '' : 's'}`}
          {searchMode ? ` · mode: ${searchMode}` : ''}
        </span>
        {typeof estimatedTokensTotal === 'number' && estimatedTokensTotal > 0 && (
          <span className={s.monoMeta}>~{estimatedTokensTotal.toLocaleString()} est. tokens</span>
        )}
      </div>
    </Surface>
  );
}
