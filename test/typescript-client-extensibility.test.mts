import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  ExecProviderBase,
  HarnessSpiClient,
  SemverRange,
  SemverVersion,
  SingletonPort,
  SpiPipelineStrategy,
  SpiTransport,
  SpiUriSchemeHandler,
  SpiValidationRule,
  type SpiInvocationMiddleware,
} from '../lib/client.mts';
import { registerProvider } from '../lib/container.mts';
import type { InvocationMiddlewareContext, PipelineExecutionContext } from '../lib/strategies.mts';
import type { TransportInvokeContext } from '../lib/transports.mts';
import type {
  ContractSpecification,
  ContractUriResolution,
  PipelineInvocationResult,
  PipelineStageResult,
  SpiContractDef,
  SpiContractRegistry,
  SpiOperationDef,
  TransportInvokeResult,
  WireRequestContext,
} from '../lib/types.mts';
import type { RawUriFetchResult, UriResolveContext } from '../lib/uri-resolver.mts';
import type { ContractValidationSubject, ValidationRuleResult } from '../lib/validators.mts';

// --- 1. Custom Generic Contract & Extended Registry Interface ---
interface VoiceProfileV01
  extends SpiContractDef<
    'voice-profile@0.1',
    'singleton',
    {
      'get-profile': SpiOperationDef<{ audience?: string }, { profileId: string; standard: string; maxSentenceWords: number }>;
    },
    {
      'profile.updated': { profileId: string };
    }
  > {}

interface CustomRegistry extends SpiContractRegistry {
  'voice-profile@0.1': VoiceProfileV01;
}

// --- 2. Custom Pluggable SpiTransport Subclass ---
interface MemoryTransportConfig {
  readonly key: string;
}

class MemoryMapTransport extends SpiTransport<MemoryTransportConfig> {
  override readonly kind = 'memory-map';
  private readonly store: Map<string, (op: string, params: Record<string, unknown>) => unknown>;

  constructor(store: Map<string, (op: string, params: Record<string, unknown>) => unknown>) {
    super();
    this.store = store;
  }

  override async invoke<TResult = unknown>(ctx: TransportInvokeContext<MemoryTransportConfig>): Promise<TransportInvokeResult<TResult>> {
    const fn = this.store.get(ctx.config.key);
    if (!fn) {
      return { ok: false, transport: this.kind, error: { code: 'UNAVAILABLE', message: `Missing memory handler "${ctx.config.key}"` } };
    }
    return { ok: true, transport: this.kind, result: fn(ctx.op, ctx.params) as TResult };
  }
}

// --- 3. Custom Pluggable SpiPipelineStrategy Subclass (Majority Quorum Vote) ---
class QuorumPipelineStrategy extends SpiPipelineStrategy<{ approved: boolean }> {
  override readonly policy = 'quorum-approve';

  override async execute(
    ctx: PipelineExecutionContext<{ approved: boolean }>,
  ): Promise<PipelineInvocationResult<{ approved: boolean }>> {
    const stages: PipelineStageResult<{ approved: boolean }>[] = [];
    let yesVotes = 0;
    for (const candidate of ctx.candidates) {
      const res = await ctx.runStage(candidate, ctx.params);
      stages.push({ provider: candidate.id, ok: res.ok, result: res.result, error: res.error });
      if (res.ok && res.result?.approved) yesVotes += 1;
    }
    const quorumPassed = yesVotes > ctx.candidates.length / 2;
    return {
      ok: true,
      contract: ctx.contract,
      tier: ctx.tier,
      stages,
      result: { approved: quorumPassed },
    };
  }
}

// --- 4. Custom Pluggable SpiInvocationMiddleware ---
class TracingMiddleware implements SpiInvocationMiddleware {
  readonly name = 'tracing';
  readonly trace: string[] = [];

  async around<TResult>(
    ctx: InvocationMiddlewareContext,
    next: () => Promise<TransportInvokeResult<TResult> & { provider: string }>,
  ): Promise<TransportInvokeResult<TResult> & { provider: string }> {
    this.trace.push(`before:${ctx.contract}:${ctx.providerId}:${ctx.op}`);
    const out = await next();
    this.trace.push(`after:${ctx.contract}:${ctx.providerId}:${out.ok ? 'ok' : 'err'}`);
    return out;
  }
}

// --- 5. Custom Pluggable SpiUriSchemeHandler (`mem://`) ---
class MemoryUriSchemeHandler extends SpiUriSchemeHandler {
  override readonly schemeName = 'mem';
  private readonly docs: Map<string, unknown>;

  constructor(docs: Map<string, unknown>) {
    super();
    this.docs = docs;
  }

  override canHandle(raw: string): boolean {
    return raw.startsWith('mem://');
  }

  override resolve(raw: string, ctx: UriResolveContext): ContractUriResolution {
    const clean = raw.slice('mem://'.length).replace(/^\/+/, '');
    return {
      ok: true,
      input: raw,
      locationKind: 'memory-custom',
      scheme: 'mem',
      authority: 'memory',
      contractId: null,
      slug: null,
      namespace: null,
      requestedVersion: ctx.version || null,
      requestedRange: ctx.range || null,
      resolvedContractUri: `mem://${clean}`,
      resolvedTckUri: `mem://${clean}.tck`,
      resolvedVersionsUri: null,
      wellKnownUri: null,
      integrityUri: null,
    };
  }

  override fetchJson(uri: string): RawUriFetchResult<unknown> {
    const data = this.docs.get(uri);
    if (!data) return { ok: false, status: 404, resolvedUri: uri, error: `Not found in memory URI store: ${uri}` };
    return { ok: true, data, meta: { resolvedUri: uri, source: 'mem', fromCache: false } };
  }
}

// --- 6. Custom Pluggable SpiValidationRule ---
class RequireOwnerTagRule extends SpiValidationRule<ContractValidationSubject> {
  override readonly id = 'require-iso-tag';
  override readonly description = 'Require every governance contract to carry an "iso" tag.';

  override validate(subject: ContractValidationSubject): ValidationRuleResult {
    const tags = subject.contract.tags || [];
    if (!tags.includes('iso')) {
      return { errors: ['Contract must include tag "iso" per organization governance policy.'] };
    }
    return {};
  }
}

// --- 7. Custom Typed SingletonPort Subclass ---
class VoiceProfilePort extends SingletonPort<VoiceProfileV01> {
  constructor(spi: HarnessSpiClient<CustomRegistry>) {
    super('voice-profile@0.1', spi.container, { contractRange: '^0.1.0', requiredFeatures: ['get-profile'] });
    this.withFallback(() => ({
      profileId: 'default-clear',
      standard: 'ISO-24495-1',
      maxSentenceWords: 20,
    }));
  }

  getProfile(audience?: string) {
    return this.invoke('get-profile', { audience });
  }
}

// --- 8. Custom Typed ExecProviderBase Subclass ---
class PlainEnglishVoiceProvider extends ExecProviderBase<VoiceProfileV01> {
  override readonly contract = 'voice-profile@0.1' as const;
  override readonly contractVersion = '0.1.0';
  override readonly id = 'iso-plain-english-voice';
  override readonly features = ['get-profile'] as const;
  override readonly execConfig = { command: process.execPath, args: ['voice-provider.mts'] };

  override handle<TOp extends 'get-profile'>(
    op: TOp,
    params: VoiceProfileV01['operations'][TOp]['params'],
    _ctx: WireRequestContext,
  ): VoiceProfileV01['operations'][TOp]['result'] {
    if (op === 'get-profile') {
      return {
        profileId: params.audience === 'executive' ? 'iso-plain-exec' : 'iso-plain-general',
        standard: 'ISO-24495-1:2023',
        maxSentenceWords: params.audience === 'executive' ? 15 : 22,
      };
    }
    return this.unsupportedOp(op);
  }
}

test('Extensible TypeScript Client: custom SpiTransport, SpiPipelineStrategy, SpiInvocationMiddleware, SpiUriSchemeHandler, SpiValidationRule, Typed Ports & ExecProviderBase', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-ts-ext-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };

  try {
    // 1. Immutable SemverVersion & SemverRange value objects
    const v1 = SemverVersion.parse('1.2.3');
    const v2 = SemverVersion.parse('1.3.0-rc.1');
    const range = SemverRange.parse('^1.1.0');
    assert.equal(v1.epoch(), '1');
    assert.equal(v1.satisfies(range), true);
    assert.equal(v2.satisfies(range), false);
    assert.equal(v2.satisfies(range, { includePrerelease: true }), true);
    assert.ok(v1.compareTo(v2) < 0);

    // 2. Wire custom SpiTransport + SpiPipelineStrategy + SpiInvocationMiddleware + SpiUriSchemeHandler + SpiValidationRule via HarnessSpiClient.builder()
    const memStore = new Map<string, (op: string, params: Record<string, unknown>) => unknown>();
    memStore.set('voice-handler', (op, params) => {
      if (op === 'get-profile') {
        return { profileId: `mem-${String(params.audience || 'default')}`, standard: 'ISO-24495-1', maxSentenceWords: 18 };
      }
      throw new Error(`Unknown op ${op}`);
    });

    const syntheticContract: ContractSpecification = {
      id: 'voice-profile@0.1',
      name: 'AI Voice Profile',
      version: '0.1.0',
      spiVersion: '0.2',
      cardinality: 'singleton',
      failMode: 'fail-open',
      summary: 'Pluggable AI communication voice, tone, pace, and ISO-24495-1 plain language profiles.',
      tags: ['voice', 'plain-english'], // intentionally missing 'iso' tag first!
      supportedTransports: ['static', 'exec'],
      features: { required: ['get-profile'], optional: [] },
      operations: {
        'get-profile': { required: true, summary: 'Retrieve active voice profile' },
      },
      events: [{ type: 'profile.updated', summary: 'Profile updated' }],
    };
    const syntheticTck = {
      spiVersion: '0.2',
      contract: 'voice-profile@0.1',
      version: '0.1.0',
      summary: 'Voice TCK',
      requiredFeatures: ['get-profile'],
      checks: [
        { id: 'get-profile-ok', title: 'returns profile', op: 'get-profile', params: {}, expectOk: true, assertions: [{ path: 'profileId', type: 'string' }] },
        { id: 'unknown-op', title: 'UNSUPPORTED_OP', op: '__tck_missing__', params: {}, expectOk: false, expectErrorCode: 'UNSUPPORTED_OP' },
      ],
    };
    const uriDocs = new Map<string, unknown>([
      ['mem://voice-profile@0.1', syntheticContract],
      ['mem://voice-profile@0.1.tck', syntheticTck],
    ]);

    const tracer = new TracingMiddleware();
    const spi = HarnessSpiClient.builder<CustomRegistry>()
      .withEnv(env)
      .withWorkspace(tmp)
      .withCaller('ts-extensibility-test@0.4.0')
      .withTransport(new MemoryMapTransport(memStore))
      .withPipelineStrategy(new QuorumPipelineStrategy())
      .withMiddleware(tracer)
      .withUriHandler(new MemoryUriSchemeHandler(uriDocs))
      .withContractValidationRule(new RequireOwnerTagRule())
      .build();

    // Register a provider descriptor using our brand-new custom `memory-map` transport!
    registerProvider(
      {
        contract: 'voice-profile@0.1',
        contractVersion: '0.1.0',
        id: 'mem-voice-provider',
        priority: 150,
        features: ['get-profile'],
        transport: 'memory-map',
        ...({ 'memory-map': { key: 'voice-handler' } } as Record<string, unknown>),
      },
      { env },
    );

    // 3. Strongly-typed SingletonPort subclass invokes custom transport & fires middleware!
    const voicePort = new VoiceProfilePort(spi);
    const voiceRes = await voicePort.getProfile('developer');
    assert.equal(voiceRes.ok, true);
    assert.equal(voiceRes.provider, 'mem-voice-provider');
    assert.equal(voiceRes.transport, 'memory-map');
    assert.equal(voiceRes.result?.profileId, 'mem-developer');
    assert.equal(voiceRes.result?.maxSentenceWords, 18);
    assert.deepEqual(tracer.trace, [
      'before:voice-profile@0.1:mem-voice-provider:get-profile',
      'after:voice-profile@0.1:mem-voice-provider:ok',
    ]);

    // 4. Custom SpiPipelineStrategy (quorum-approve) executes via HarnessSpiClient.builder().withInjectedProvider(...)!
    const quorumSpi = HarnessSpiClient.builder()
      .withEnv(env)
      .withPipelineStrategy(new QuorumPipelineStrategy())
      .withInjectedProvider('acme.com/review-quorum@1', [
        { id: 'v1', invoke: () => ({ approved: true }) },
        { id: 'v2', invoke: () => ({ approved: false }) },
        { id: 'v3', invoke: () => ({ approved: true }) },
      ])
      .build();
    const quorumWithVotes = await quorumSpi.container.invokePipeline<{ approved: boolean }>(
      'acme.com/review-quorum@1',
      'vote',
      {},
      { policy: 'quorum-approve' },
    );
    assert.equal(quorumWithVotes.ok, true);
    assert.equal(quorumWithVotes.result?.approved, true);
    assert.equal(quorumWithVotes.stages.length, 3);

    // 5. Custom SpiUriSchemeHandler (`mem://`) + Custom SpiValidationRule (`require-iso-tag`)!
    const badVal = await spi.validator.contract('mem://voice-profile@0.1');
    assert.equal(badVal.ok, false);
    assert.ok(badVal.errors.some((e) => e.includes('[require-iso-tag]')));

    uriDocs.set('mem://voice-profile@0.1', { ...syntheticContract, tags: ['voice', 'plain-english', 'iso'] });
    const goodVal = await spi.validator.contract('mem://voice-profile@0.1');
    assert.equal(goodVal.ok, true, JSON.stringify(goodVal));
    assert.equal(goodVal.locationKind, 'memory-custom');

    // 6. Typed ExecProviderBase subclass handles NDJSON stdio + UNSUPPORTED_OP automatically!
    const provider = new PlainEnglishVoiceProvider();
    const desc = provider.buildDescriptor();
    assert.equal(desc.contract, 'voice-profile@0.1');
    assert.equal(desc.contractVersion, '0.1.0');
    assert.equal(desc.transport, 'exec');

    const input = new PassThrough();
    const output = new PassThrough();
    let outBuf = '';
    output.on('data', (c: Buffer) => {
      outBuf += c.toString('utf8');
    });
    const stdioDone = provider.serveStdio(input, output);
    input.write(`${JSON.stringify({ spi: '0.2', id: 'r1', contract: 'voice-profile@0.1', op: 'get-profile', params: { audience: 'executive' } })}\n`);
    input.write(`${JSON.stringify({ spi: '0.2', id: 'r2', contract: 'voice-profile@0.1', op: 'unknown-op', params: {} })}\n`);
    input.end();
    await stdioDone;

    const lines = outBuf.trim().split('\n').map((l) => JSON.parse(l) as any);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].ok, true);
    assert.equal(lines[0].result.profileId, 'iso-plain-exec');
    assert.equal(lines[1].ok, false);
    assert.equal(lines[1].error.code, 'UNSUPPORTED_OP');

    // 7. Strongly-typed SpiEventBus<CustomRegistry> creates typed CloudEvents
    const evt = spi.events.create('voice-profile@0.1', 'profile.updated', { profileId: 'iso-plain-exec' });
    assert.equal(evt.contract, 'voice-profile@0.1');
    assert.equal(evt.type, 'profile.updated');
    assert.equal(evt.data.profileId, 'iso-plain-exec');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
