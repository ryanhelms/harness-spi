import { useState } from 'react';
import { Button, CommandBox, TabRail, TabRailContainer, type TabItem } from '@ryanhelms/ui';
import type { CliSnippetTabId, CodegenLang } from '../types';
import s from '../registry.module.css';

export interface CliSnippetTabsProps {
  readonly contractId: string;
  readonly version: string;
  readonly slug: string;
  readonly idPrefix?: string;
}

const SNIPPET_TABS: readonly TabItem[] = [
  { id: 'resolve', label: 'Get/Resolve' },
  { id: 'codegen', label: 'Codegen (TS/Py/Go)' },
  { id: 'verify', label: 'TCK Verify' },
  { id: 'lockfile', label: 'Lockfile' },
];

const CODEGEN_LANG_LABELS: ReadonlyArray<{ readonly id: CodegenLang; readonly label: string }> = [
  { id: 'ts', label: 'TypeScript' },
  { id: 'py', label: 'Python' },
  { id: 'go', label: 'Go' },
  { id: 'bridge', label: 'Bridge' },
];

export function CliSnippetTabs({
  contractId,
  version,
  slug,
  idPrefix = 'cli-snippets',
}: CliSnippetTabsProps) {
  const [tab, setTab] = useState<CliSnippetTabId>('resolve');
  const [lang, setLang] = useState<CodegenLang>('ts');

  const handleTabSelect = (nextId: string) => {
    if (nextId === 'resolve' || nextId === 'codegen' || nextId === 'verify' || nextId === 'lockfile') {
      setTab(nextId);
    }
  };

  return (
    <div className={s.snippetStack}>
      <TabRail
        label="Contract CLI snippets"
        items={SNIPPET_TABS}
        selectedId={tab}
        onSelect={handleTabSelect}
        orientation="horizontal"
        idPrefix={idPrefix}
      />

      <TabRailContainer tabId={tab} idPrefix={idPrefix}>
        {tab === 'resolve' && (
          <div className={s.snippetStack}>
            <CommandBox
              label="Resolve contract URI & metadata"
              prompt="$"
              command={`harness-spi contract resolve ${contractId} --version ${version} --json`}
            />
            <CommandBox
              label="Fetch pinned immutable contract JSON"
              prompt="$"
              command={`harness-spi contract get ${contractId} --version ${version} --json`}
            />
            <CommandBox
              label="Direct HTTP immutable artifact URL"
              prompt="$"
              command={`curl -sSL https://harness-spi.helms.ai/v0.1/contracts/${slug}/${version}/contract.json`}
            />
          </div>
        )}

        {tab === 'codegen' && (
          <div className={s.snippetStack}>
            <div className={s.langToggleRow} role="group" aria-label="Codegen target language">
              {CODEGEN_LANG_LABELS.map((entry) => (
                <Button
                  key={entry.id}
                  type="button"
                  size="xs"
                  variant={lang === entry.id ? 'primary' : 'secondary'}
                  tone={lang === entry.id ? 'brand' : 'neutral'}
                  onClick={() => setLang(entry.id)}
                >
                  {entry.label}
                </Button>
              ))}
            </div>
            <CommandBox
              label={`Generate typed ${lang.toUpperCase()} contract bindings & provider scaffold`}
              prompt="$"
              command={`harness-spi codegen ${contractId} --lang ${lang} --version ${version} --out ./generated`}
            />
            <CommandBox
              label="Construct full provider bundle"
              prompt="$"
              command={`harness-spi construct plan --contract ${contractId} --version ${version} --role provider --lang ${lang === 'py' ? 'python' : lang} --json`}
            />
          </div>
        )}

        {tab === 'verify' && (
          <div className={s.snippetStack}>
            <CommandBox
              label="Verify provider against pinned TCK conformance suite"
              prompt="$"
              command={`harness-spi verify ${contractId} <provider-id> --contract-version ${version} --json`}
            />
            <CommandBox
              label="Validate full plugin capabilities + run TCK"
              prompt="$"
              command="harness-spi validate plugin . --run-tck --json"
            />
          </div>
        )}

        {tab === 'lockfile' && (
          <div className={s.snippetStack}>
            <CommandBox
              label="Generate deterministic SHA-256 contract lockfile"
              prompt="$"
              command={`harness-spi lock generate --contracts ${contractId}@${version} --json`}
            />
            <CommandBox
              label="Verify workspace lockfile integrity offline/online"
              prompt="$"
              command="harness-spi lock verify --json"
            />
          </div>
        )}
      </TabRailContainer>
    </div>
  );
}
