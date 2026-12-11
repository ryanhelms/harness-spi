import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  runCliAction,
  type ConfigGetResult,
  type SemverCheckResult,
} from '../lib/cli-core.mts';
import {
  ExecProviderBase,
  HarnessSpiClient,
  SingletonPort,
  SpiOperationError,
  type SpiContractInvoker,
  type SpiOperationHandlers,
} from '../lib/client.mts';
import type {
  ExecTransportConfig,
  SpiContractDef,
  SpiContractRegistry,
  SpiOperationDef,
} from '../lib/types.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PRODUCTION_DIRS = ['lib', 'scripts', 'server', 'catalog', 'studio', 'examples'] as const;

function collectTypeScriptFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectTypeScriptFiles(full));
    } else if (ent.isFile() && (ent.name.endsWith('.ts') || ent.name.endsWith('.mts'))) {
      out.push(full);
    }
  }
  return out;
}

function stripCommentsAndStrings(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
    } else if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '  ';
        i += 2;
      }
    } else if (ch === '\'' || ch === '"') {
      const q = ch;
      out += q;
      i += 1;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += q;
        i += 1;
      }
    } else if (ch === '`') {
      out += '`';
      i += 1;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '`';
        i += 1;
      }
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

test('Static invariant: ZERO occurrences of `: any`, `as any`, `<any>`, `any[]`, or `Record<..., any>` across all production code', () => {
  const files = PRODUCTION_DIRS.flatMap((dir) => collectTypeScriptFiles(path.join(REPO_ROOT, dir)));
  assert.ok(files.length >= 35, `Expected >= 35 production TypeScript files, found ${files.length}`);

  const rawPattern = /:\s*any\b|\bas\s+any\b|<any>/g;
  const codePattern = /:\s*any\b|\bas\s+any\b|<any>|\bany\[\]|Record<[^,>]+,\s*any>|\bSpiOperationDef<[^>]*\bany\b|\bContractRegistryMap<[^>]*\bany\b/g;

  const violations: string[] = [];
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split('\n');

    let match: RegExpExecArray | null;
    rawPattern.lastIndex = 0;
    while ((match = rawPattern.exec(raw))) {
      const lineNum = raw.slice(0, match.index).split('\n').length;
      violations.push(`${rel}:${lineNum} (raw ${match[0]}): ${lines[lineNum - 1]?.trim()}`);
    }

    const stripped = stripCommentsAndStrings(raw);
    codePattern.lastIndex = 0;
    while ((match = codePattern.exec(stripped))) {
      const lineNum = stripped.slice(0, match.index).split('\n').length;
      violations.push(`${rel}:${lineNum} (code ${match[0]}): ${lines[lineNum - 1]?.trim()}`);
    }
  }

  assert.deepEqual(violations, [], `Found forbidden \`any\` usages in production code:\n${violations.join('\n')}`);
});

test('Static invariant: all exported functions and public/protected class methods declare explicit named return types', () => {
  const files = PRODUCTION_DIRS.flatMap((dir) => collectTypeScriptFiles(path.join(REPO_ROOT, dir)));
  const issues: string[] = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const raw = fs.readFileSync(file, 'utf8');
    const stripped = stripCommentsAndStrings(raw);

    const fnRe = /^export\s+(?:async\s+)?function\s+([a-zA-Z0-9_]+)/gm;
    let m: RegExpExecArray | null;
    while ((m = fnRe.exec(stripped))) {
      const line = stripped.slice(0, m.index).split('\n').length;
      let i = stripped.indexOf('(', m.index);
      let depth = 0;
      for (; i < stripped.length; i += 1) {
        if (stripped[i] === '(') depth += 1;
        else if (stripped[i] === ')') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
      }
      const rest = stripped.slice(i, i + 250).trimStart();
      if (!rest.startsWith(':')) {
        issues.push(`${rel}:${line} export function ${m[1]} missing explicit return type`);
      } else if (/^:\s*(?:Promise<\s*)?\{/.test(rest)) {
        issues.push(`${rel}:${line} export function ${m[1]} returns anonymous object literal`);
      }
    }

    const clsRe = /^export\s+(?:abstract\s+)?class\s+([a-zA-Z0-9_]+)/gm;
    while ((m = clsRe.exec(stripped))) {
      const clsName = m[1];
      const brace = stripped.indexOf('{', m.index);
      let depth = 0;
      let end = brace;
      for (let i = brace; i < stripped.length; i += 1) {
        if (stripped[i] === '{') depth += 1;
        else if (stripped[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      const body = stripped.slice(brace + 1, end);
      const bodyOffset = brace + 1;
      const methRe = /^  (?:(public|protected|private)\s+)?(?:(static|abstract|override)\s+)*(?:async\s+)?(?:get\s+)?([a-zA-Z0-9_]+)\s*(?:<[^>]*>)?\s*\(/gm;
      let mm: RegExpExecArray | null;
      while ((mm = methRe.exec(body))) {
        const vis = mm[1];
        const name = mm[3];
        if (
          vis === 'private' ||
          name === 'constructor' ||
          name === 'if' ||
          name === 'for' ||
          name === 'while' ||
          name === 'switch' ||
          name === 'catch' ||
          name === 'return'
        ) {
          continue;
        }
        let i = body.indexOf('(', mm.index);
        let d = 0;
        for (; i < body.length; i += 1) {
          if (body[i] === '(') d += 1;
          else if (body[i] === ')') {
            d -= 1;
            if (d === 0) {
              i += 1;
              break;
            }
          }
        }
        const rest = body.slice(i, i + 250).trimStart();
        const line = stripped.slice(0, bodyOffset + mm.index).split('\n').length;
        if (!rest.startsWith(':')) {
          issues.push(`${rel}:${line} ${clsName}.${name} missing explicit return type`);
        } else if (/^:\s*(?:Promise<\s*)?\{/.test(rest)) {
          issues.push(`${rel}:${line} ${clsName}.${name} returns anonymous object literal`);
        }
      }
    }
  }

  assert.deepEqual(issues, [], `Found untyped or anonymous-object return types:\n${issues.join('\n')}`);
});

test('Static invariant: reference voice providers use typed SpiOperationHandlers with zero type assertions', () => {
  const voiceFiles = [
    'asd-ste100.mts',
    'executive-bluf.mts',
    'iso-24495-plain-english.mts',
    'w3c-coga-clear.mts',
  ];
  for (const name of voiceFiles) {
    const file = path.join(REPO_ROOT, 'examples', 'voice-providers', name);
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /protected override getHandlers\(\): SpiOperationHandlers<VoiceProfileV01>/);
    const stripped = stripCommentsAndStrings(src);
    assert.doesNotMatch(stripped, /\bas\s+(?!const\b)[A-Za-z_]/, `${name} should contain zero non-const type assertions`);
  }
});

// --- Compile-time & Runtime Verification of Strict Generic APIs ---

interface SampleCalculatorContract
  extends SpiContractDef<
    'acme.com/calculator@1',
    'singleton',
    {
      add: SpiOperationDef<{ readonly a: number; readonly b: number }, { readonly sum: number }>;
      scale: SpiOperationDef<{ readonly value: number; readonly factor: number }, { readonly product: number }>;
    },
    {
      'calc.completed': { readonly op: string; readonly result: number };
    }
  > {}

interface SampleCustomRegistry extends SpiContractRegistry {
  'acme.com/calculator@1': SampleCalculatorContract;
}

class TypedCalculatorProvider extends ExecProviderBase<SampleCalculatorContract> {
  override readonly contract = 'acme.com/calculator@1' as const;
  override readonly contractVersion = '1.0.0';
  override readonly id = 'typed-calculator';
  override readonly execConfig: ExecTransportConfig = { command: process.execPath, args: ['calc.mts'] };

  protected override getHandlers(): SpiOperationHandlers<SampleCalculatorContract> {
    return {
      add: ({ a, b }) => ({ sum: a + b }),
      scale: ({ value, factor }) => ({ product: value * factor }),
    };
  }
}

test('Generic APIs: SpiOperationHandlers, HarnessSpiClient<CustomRegistry>, SingletonPort, SpiContractInvoker, and typed runCliAction', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-strict-types-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };

  try {
    // 1. Typed ExecProviderBase + SpiOperationHandlers with zero casts
    const calc = new TypedCalculatorProvider();
    const addResult: { readonly sum: number } = await calc.handle('add', { a: 7, b: 5 });
    assert.equal(addResult.sum, 12);
    const scaleResult: { readonly product: number } = await calc.handle('scale', { value: 6, factor: 3 });
    assert.equal(scaleResult.product, 18);

    const errResp = await calc.handleEnvelope({
      spi: '0.2',
      id: 'req-bad',
      contract: 'acme.com/calculator@1',
      op: 'nonexistent',
      params: {},
    });
    assert.equal(errResp.ok, false);
    assert.equal(errResp.error?.code, 'UNSUPPORTED_OP');
    assert.throws(
      () => calc.handle('missing' as 'add', { a: 1, b: 1 }),
      (err: unknown) => err instanceof SpiOperationError && err.code === 'UNSUPPORTED_OP',
    );

    // 2. HarnessSpiClient<CustomRegistry> + SpiContractInvoker + SingletonPort<SampleCalculatorContract>
    const client = HarnessSpiClient.builder<SampleCustomRegistry>()
      .withEnv(env)
      .withWorkspace(tmp)
      .withInjectedProvider('acme.com/calculator@1', {
        id: 'injected-calc',
        contractVersion: '1.0.0',
        invoke: (op, params) => calc.handle(op, params),
      })
      .build();

    const invoker: SpiContractInvoker = client.container;
    const directPort = new SingletonPort<SampleCalculatorContract>('acme.com/calculator@1', invoker);
    const portRes = await directPort.invoke('add', { a: 20, b: 22 });
    assert.equal(portRes.ok, true);
    assert.equal(portRes.result?.sum, 42);

    const clientPort = client.singleton('acme.com/calculator@1');
    const clientRes = await clientPort.invoke('scale', { value: 9, factor: 4 });
    assert.equal(clientRes.ok, true);
    assert.equal(clientRes.result?.product, 36);

    const evt = client.events.create('acme.com/calculator@1', 'calc.completed', { op: 'add', result: 42 });
    assert.equal(evt.data.result, 42);

    // 3. Generic runCliAction overloads infer exact named result types
    const svRes: SemverCheckResult = await runCliAction(
      'semver.check',
      { version: '1.4.2', range: '^1.2.0', channel: 'harness-discovery@1' },
      { env, cwd: tmp },
    );
    assert.equal(svRes.ok, true);
    assert.equal(svRes.satisfies, true);
    assert.equal(svRes.channelMatch, true);

    const cfgRes: ConfigGetResult = await runCliAction('config.get', {}, { env, cwd: tmp });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.config.spiVersion, '0.2');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
