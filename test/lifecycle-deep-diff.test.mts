import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  credentialsFilePath,
  deleteRegistryCredential,
  getRegistryCredential,
  resolveRegistryBearerToken,
  saveRegistryCredential,
} from '../lib/auth-store.mts';
import {
  createPublisherToken,
  deleteContract,
  deprecateContract,
  diffContracts,
  fetchRegistryProviders,
  initContractScaffold,
  listPublisherTokens,
  publishContract,
  publishProviderAttestation,
  registerFederatedDomain,
  registerPublisher,
  requestDomainChallenge,
  revokePublisherToken,
  syncFederatedDomain,
  unregisterFederatedDomain,
  verifyDomainChallenge,
  yankContractVersion,
} from '../lib/contracts-lifecycle.mts';
import type { ContractSpecification } from '../lib/types.mts';

function makeBaseContract(overrides: Partial<ContractSpecification> = {}): ContractSpecification {
  return {
    id: '@acme/tickets@1',
    name: 'Acme Tickets',
    version: '1.0.0',
    spiVersion: '0.2',
    status: 'stable',
    namespace: 'org',
    owner: '@acme',
    cardinality: 'collection',
    failMode: 'fail-open',
    summary: 'Manage issue tracker tickets across workspaces cleanly.',
    features: { required: ['search'], optional: [] },
    models: {
      TicketFilter: {
        type: 'object',
        required: ['project'],
        properties: {
          project: { type: 'string' },
          priority: { type: ['string', 'number'] },
          status: { type: 'string', enum: ['open', 'closed'] },
        },
        additionalProperties: true,
      },
      TicketItem: {
        type: 'object',
        required: ['id', 'title', 'severity'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          severity: { type: 'string', kind: 'closed-enum', enum: ['low', 'high'] },
          openTag: { type: 'string', kind: 'open-enum', enum: ['bug', 'docs'] },
          estimate: { type: 'integer' },
        },
      },
    },
    $defs: {
      PageCursor: {
        type: 'string',
        enum: ['asc', 'desc'],
      },
    },
    operations: {
      search: {
        required: true,
        summary: 'Search tickets',
        inputSchema: {
          type: 'object',
          required: ['filter'],
          properties: {
            filter: { $ref: '#/models/TicketFilter' },
            order: { $ref: '#/$defs/PageCursor' },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['items'],
          properties: {
            items: { type: 'array', items: { $ref: '#/models/TicketItem' } },
          },
        },
      },
    },
    events: [
      {
        type: 'ticket.created',
        summary: 'Emitted when a ticket is created',
        payload: {
          type: 'object',
          required: ['ticketId', 'kind'],
          properties: {
            ticketId: { type: 'string' },
            kind: { type: 'string', enum: ['issue', 'task'] },
          },
        },
      },
    ],
    ...overrides,
  };
}

test('diffContracts detects deep nested input regressions (required field, type narrowing, enum removal, additionalProperties)', () => {
  const base = makeBaseContract();

  // 1. Nested required field added inside referenced #/models/TicketFilter
  const addedNestedReq = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketFilter: {
        ...base.models!.TicketFilter!,
        required: ['project', 'orgId'],
        properties: {
          ...base.models!.TicketFilter!.properties,
          orgId: { type: 'string' },
        },
      },
    },
  });
  const d1 = diffContracts(base, addedNestedReq);
  assert.equal(d1.ok, false);
  assert.equal(d1.requiredBump, 'major');
  assert.ok(d1.breaking?.some((b) => b.includes('orgId')), `Expected orgId breaking: ${JSON.stringify(d1.breaking)}`);

  // 2. Input field type narrowed: string|number -> string
  const narrowedType = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketFilter: {
        ...base.models!.TicketFilter!,
        properties: {
          ...base.models!.TicketFilter!.properties,
          priority: { type: 'string' },
        },
      },
    },
  });
  const d2 = diffContracts(base, narrowedType);
  assert.equal(d2.ok, false);
  assert.equal(d2.requiredBump, 'major');
  assert.ok(d2.breaking?.some((b) => b.includes('narrowed/changed')), `Expected type narrowing: ${JSON.stringify(d2.breaking)}`);

  // 3. Input enum value removed via #/$defs/PageCursor
  const removedEnum = makeBaseContract({
    version: '1.1.0',
    $defs: {
      ...base.$defs,
      PageCursor: { type: 'string', enum: ['asc'] },
    },
  });
  const d3 = diffContracts(base, removedEnum);
  assert.equal(d3.ok, false);
  assert.equal(d3.requiredBump, 'major');
  assert.ok(d3.breaking?.some((b) => b.includes('desc')), `Expected enum removal: ${JSON.stringify(d3.breaking)}`);

  // 4. additionalProperties tightened (true -> false)
  const tightenedAdd = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketFilter: {
        ...base.models!.TicketFilter!,
        additionalProperties: false,
      },
    },
  });
  const d4 = diffContracts(base, tightenedAdd);
  assert.equal(d4.ok, false);
  assert.equal(d4.requiredBump, 'major');
  assert.ok(
    d4.breaking?.some((b) => b.includes('additionalProperties')),
    `Expected additionalProperties breaking: ${JSON.stringify(d4.breaking)}`,
  );
});

test('diffContracts detects deep output & event payload regressions while permitting open-enum additions', () => {
  const base = makeBaseContract();

  // 1. Output removed required field inside array items ($ref #/models/TicketItem)
  const removedOutReq = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketItem: {
        ...base.models!.TicketItem!,
        required: ['id'],
      },
    },
  });
  const d1 = diffContracts(base, removedOutReq);
  assert.equal(d1.ok, false);
  assert.equal(d1.requiredBump, 'major');
  assert.ok(d1.breaking?.some((b) => b.includes('title')), `Expected removed title: ${JSON.stringify(d1.breaking)}`);

  // 2. Output field made nullable unexpectedly & integer widened to number
  const nullableAndWiden = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketItem: {
        ...base.models!.TicketItem!,
        properties: {
          ...base.models!.TicketItem!.properties,
          title: { type: ['string', 'null'] },
          estimate: { type: 'number' },
        },
      },
    },
  });
  const d2 = diffContracts(base, nullableAndWiden);
  assert.equal(d2.ok, false);
  assert.equal(d2.requiredBump, 'major');
  assert.ok(d2.breaking?.some((b) => b.includes('nullable')), `Expected nullable error: ${JSON.stringify(d2.breaking)}`);
  assert.ok(d2.breaking?.some((b) => b.includes('estimate')), `Expected estimate widening error: ${JSON.stringify(d2.breaking)}`);

  // 3. Closed output enum value added -> breaking
  const addedClosedEnum = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketItem: {
        ...base.models!.TicketItem!,
        properties: {
          ...base.models!.TicketItem!.properties,
          severity: { type: 'string', kind: 'closed-enum', enum: ['low', 'high', 'critical'] },
        },
      },
    },
  });
  const d3 = diffContracts(base, addedClosedEnum);
  assert.equal(d3.ok, false);
  assert.equal(d3.requiredBump, 'major');
  assert.ok(d3.breaking?.some((b) => b.includes('critical')), `Expected closed enum error: ${JSON.stringify(d3.breaking)}`);

  // 4. Open output enum value added -> minor (compatible!)
  const addedOpenEnum = makeBaseContract({
    version: '1.1.0',
    models: {
      ...base.models,
      TicketItem: {
        ...base.models!.TicketItem!,
        properties: {
          ...base.models!.TicketItem!.properties,
          openTag: { type: 'string', kind: 'open-enum', enum: ['bug', 'docs', 'chore'] },
        },
      },
    },
  });
  const d4 = diffContracts(base, addedOpenEnum);
  assert.equal(d4.ok, true, JSON.stringify(d4));
  assert.equal(d4.requiredBump, 'minor');
  assert.equal(d4.breaking?.length, 0);

  // 5. Event removed -> breaking
  const removedEvent = makeBaseContract({
    version: '1.1.0',
    events: [],
  });
  const d5 = diffContracts(base, removedEvent);
  assert.equal(d5.ok, false);
  assert.ok(d5.breaking?.some((b) => b.includes('ticket.created')));

  // 6. Event payload schema regression (nullable ticketId + added closed enum value) -> breaking
  const regressedEvent = makeBaseContract({
    version: '1.1.0',
    events: [
      {
        type: 'ticket.created',
        payload: {
          type: 'object',
          required: ['kind'],
          properties: {
            ticketId: { type: ['string', 'null'] },
            kind: { type: 'string', enum: ['issue', 'task', 'epic'] },
          },
        },
      },
    ],
  });
  const d6 = diffContracts(base, regressedEvent);
  assert.equal(d6.ok, false);
  assert.equal(d6.requiredBump, 'major');
  assert.ok(d6.breaking?.some((b) => b.includes('events[ticket.created].payload')));
});

test('diffContracts handles oneOf/anyOf unions and cyclic $ref schemas safely without infinite recursion', () => {
  const base = makeBaseContract({
    models: {
      Node: {
        type: 'object',
        required: ['label'],
        properties: {
          label: { type: 'string' },
          next: { $ref: '#/models/Node' },
        },
      },
      UnionInput: {
        oneOf: [
          { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
          { type: 'object', required: ['slug'], properties: { slug: { type: 'string' } } },
        ],
      },
    },
    operations: {
      traverse: {
        required: true,
        inputSchema: {
          type: 'object',
          properties: {
            target: { $ref: '#/models/UnionInput' },
            tree: { $ref: '#/models/Node' },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['tree'],
          properties: {
            tree: { $ref: '#/models/Node' },
          },
        },
      },
    },
    events: [],
  });

  // Identical cyclic schema -> no changes, no stack overflow
  const same = structuredClone(base);
  const dSame = diffContracts(base, same);
  assert.equal(dSame.ok, true);
  assert.equal(dSame.requiredBump, 'none');

  // Cyclic model removes required output field + input union drops a branch
  const mutated: ContractSpecification = {
    ...base,
    version: '1.1.0',
    models: {
      Node: {
        type: 'object',
        required: [],
        properties: {
          label: { type: 'string' },
          next: { $ref: '#/models/Node' },
        },
      },
      UnionInput: {
        oneOf: [{ type: 'object', required: ['id'], properties: { id: { type: 'string' } } }],
      },
    },
  };
  const dMut = diffContracts(base, mutated);
  assert.equal(dMut.ok, false);
  assert.equal(dMut.requiredBump, 'major');
  assert.ok(dMut.breaking?.some((b) => b.includes('label')));
  assert.ok(dMut.breaking?.some((b) => b.includes('UnionInput') || b.includes('union')));
});

test('auth-store enforces 0700/0600 permissions, origin normalization, CRUD, and token precedence', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-auth-store-'));
  const env: NodeJS.ProcessEnv = { HOME: tmp, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };

  try {
    const origin = 'https://Registry.Example.COM/v0.1/contracts';
    const savedPath = saveRegistryCredential(
      origin,
      { token: 'hspi_stored_123', handle: 'acme', trust: 'verified', scopes: ['@acme/*'] },
      env,
    );
    assert.equal(savedPath, credentialsFilePath(env));

    if (process.platform !== 'win32') {
      const dirMode = fs.statSync(path.dirname(savedPath)).mode & 0o777;
      const fileMode = fs.statSync(savedPath).mode & 0o777;
      assert.equal(dirMode, 0o700);
      assert.equal(fileMode, 0o600);
    }

    const got = getRegistryCredential('https://registry.example.com', env);
    assert.equal(got?.token, 'hspi_stored_123');
    assert.equal(got?.handle, 'acme');
    assert.equal(getRegistryCredential('https://other.example.com', env), null);

    // Precedence: explicit > env > credentials-store > none
    const rExplicit = resolveRegistryBearerToken({
      registryOrigin: 'https://registry.example.com',
      token: 'hspi_explicit',
      tokenEnv: 'CUSTOM_TOKEN',
      env: { ...env, CUSTOM_TOKEN: 'hspi_env' },
    });
    assert.equal(rExplicit.source, 'explicit');
    assert.equal(rExplicit.token, 'hspi_explicit');

    const rEnv = resolveRegistryBearerToken({
      registryOrigin: 'https://registry.example.com',
      tokenEnv: 'CUSTOM_TOKEN',
      env: { ...env, CUSTOM_TOKEN: 'hspi_env' },
    });
    assert.equal(rEnv.source, 'env');
    assert.equal(rEnv.token, 'hspi_env');
    assert.equal(rEnv.envVar, 'CUSTOM_TOKEN');

    const rStore = resolveRegistryBearerToken({
      registryOrigin: 'https://registry.example.com',
      env,
    });
    assert.equal(rStore.source, 'credentials-store');
    assert.equal(rStore.token, 'hspi_stored_123');
    assert.equal(rStore.handle, 'acme');

    const rNone = resolveRegistryBearerToken({
      registryOrigin: 'https://unknown.example.com',
      env,
    });
    assert.equal(rNone.source, 'none');
    assert.equal(rNone.token, null);

    assert.equal(deleteRegistryCredential('https://registry.example.com', env), true);
    assert.equal(deleteRegistryCredential('https://registry.example.com', env), false);
    assert.equal(getRegistryCredential('https://registry.example.com', env), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly auth: string | undefined;
  readonly body: Record<string, unknown> | null;
}

test('contracts-lifecycle client functions send expected HTTP requests and integrate with auth-store', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-life-http-'));
  const env: NodeJS.ProcessEnv = { HOME: tmp, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };
  const requests: RecordedRequest[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let parsedBody: Record<string, unknown> | null = null;
    if (rawBody.trim()) {
      parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    }
    const url = req.url ?? '/';
    const method = req.method ?? 'GET';
    requests.push({ method, url, auth: req.headers.authorization, body: parsedBody });

    const send = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (method === 'POST' && url === '/api/v0.1/auth/register') {
      send(201, {
        ok: true,
        handle: parsedBody?.handle,
        publisherId: 'pub-1',
        trust: 'community',
        scopes: ['@acme/*'],
        token: 'hspi_issued_token_abc',
        tokenId: 'tok-1',
      });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/publish') {
      send(201, { ok: true, contract: '@acme/widget@1', version: '1.0.0' });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/federate') {
      send(200, { ok: true, domain: 'acme.com', contracts: 2 });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/contracts/@acme__widget@1/deprecate') {
      send(200, {
        ok: true,
        contractId: '@acme/widget@1',
        reason: parsedBody?.reason,
        replacementId: parsedBody?.replacementId,
        deprecatedAt: '2026-12-11T00:00:00Z',
      });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/contracts/@acme__widget@1/1.0.0/yank') {
      send(200, {
        ok: true,
        contractId: '@acme/widget@1',
        version: '1.0.0',
        latest: '1.0.1',
        reason: parsedBody?.reason,
        yankedAt: '2026-12-11T00:00:00Z',
      });
      return;
    }
    if (method === 'DELETE' && url === '/api/v0.1/contracts/@acme__widget@1') {
      send(200, { ok: true, contractId: '@acme/widget@1', deleted: true });
      return;
    }
    if (method === 'DELETE' && url === '/api/v0.1/federate/acme.com') {
      send(200, { ok: true, domain: 'acme.com', deleted: true });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/federate/acme.com/sync') {
      send(200, { ok: true, domain: 'acme.com', synced: 3, contracts: 3 });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/auth/domain/challenge') {
      send(201, {
        ok: true,
        challengeId: 'chal-1',
        domain: 'acme.com',
        challengeType: parsedBody?.challengeType,
        challengeToken: 'verify-xyz',
        verifyPath: '/.well-known/harness-spi-verify.txt',
        expiresAt: '2026-12-11T01:00:00Z',
      });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/auth/domain/verify') {
      send(200, { ok: true, verified: true, domain: 'acme.com', trust: 'verified', scopes: ['acme.com/*', '@acme/*'] });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/auth/tokens') {
      send(201, { ok: true, id: 'tok-2', token: 'hspi_ci_token', label: parsedBody?.label, scopes: parsedBody?.scopes });
      return;
    }
    if (method === 'GET' && url === '/api/v0.1/auth/tokens') {
      send(200, {
        ok: true,
        tokens: [{ id: 'tok-1', label: 'cli', scopes: ['@acme/*'] }, { id: 'tok-2', label: 'ci', scopes: ['@acme/*'] }],
      });
      return;
    }
    if (method === 'DELETE' && url.startsWith('/api/v0.1/auth/tokens')) {
      send(200, { ok: true, revoked: true });
      return;
    }
    if (method === 'POST' && url === '/api/v0.1/providers') {
      send(201, {
        ok: true,
        id: 'att-1',
        providerId: parsedBody?.providerId,
        contractId: parsedBody?.contractId,
        contractVersion: parsedBody?.contractVersion,
        trust: 'verified',
      });
      return;
    }
    if (method === 'GET' && url === '/v0.1/providers/index.json') {
      send(200, {
        spiVersion: '0.2',
        count: 1,
        items: [
          {
            id: 'att-1',
            providerId: 'acme-widget-provider',
            contractId: '@acme/widget@1',
            contractVersion: '1.0.0',
            tckPassed: true,
            trust: 'verified',
          },
        ],
      });
      return;
    }
    if (method === 'GET' && url.startsWith('/api/v0.1/providers?')) {
      send(200, {
        ok: true,
        items: [
          {
            id: 'att-1',
            providerId: 'acme-widget-provider',
            contractId: '@acme/widget@1',
            contractVersion: '1.0.0',
            tckPassed: true,
            trust: 'verified',
          },
        ],
      });
      return;
    }
    send(404, { ok: false, error: `Unhandled ${method} ${url}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const registryUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. registerPublisher with noSave=true does NOT save to credentials.json
    const regNoSave = await registerPublisher({
      handle: 'acme',
      githubToken: 'ghp_test',
      noSave: true,
      registryUrl,
      env,
    });
    assert.equal(regNoSave.ok, true);
    assert.equal(regNoSave.savedTo, null);
    assert.equal(getRegistryCredential(registryUrl, env), null);

    // 2. registerPublisher default saves token to credentials.json
    const regSave = await registerPublisher({
      handle: 'acme',
      githubToken: 'ghp_test',
      label: 'cli',
      registryUrl,
      env,
    });
    assert.equal(regSave.ok, true);
    assert.ok(regSave.savedTo);
    assert.equal(getRegistryCredential(registryUrl, env)?.token, 'hspi_issued_token_abc');

    // 3. publishContract & registerFederatedDomain automatically use stored token
    const scaffold = initContractScaffold({
      contractId: '@acme/widget@1',
      summary: 'Acme widget capability contract for testing lifecycle.',
      dir: tmp,
    });
    const pub = await publishContract({ dir: scaffold.outDir, registryUrl, env });
    assert.equal(pub.ok, true);
    assert.equal(requests.at(-1)?.auth, 'Bearer hspi_issued_token_abc');

    const fed = await registerFederatedDomain({
      wellKnownUrl: 'https://acme.com/.well-known/harness-spi.json',
      registryUrl,
      env,
    });
    assert.equal(fed.ok, true);
    assert.equal(requests.at(-1)?.auth, 'Bearer hspi_issued_token_abc');

    // 4. Deprecate, Yank, Delete
    const dep = await deprecateContract({
      contractId: '@acme/widget@1',
      reason: 'Superseded by v2',
      replacementId: '@acme/widget@2',
      registryUrl,
      env,
    });
    assert.equal(dep.ok, true);
    assert.equal(dep.replacementId, '@acme/widget@2');

    const yank = await yankContractVersion({
      contractId: '@acme/widget@1',
      version: '1.0.0',
      reason: 'Regression',
      registryUrl,
      env,
    });
    assert.equal(yank.ok, true);
    assert.equal(yank.latest, '1.0.1');

    const del = await deleteContract({ contractId: '@acme/widget@1', registryUrl, env });
    assert.equal(del.ok, true);
    assert.equal(del.deleted, true);

    // 5. Federated domain sync & unregister
    const syncRes = await syncFederatedDomain({ domain: 'acme.com', registryUrl, env });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.synced, 3);

    const unregRes = await unregisterFederatedDomain({ domain: 'acme.com', registryUrl, env });
    assert.equal(unregRes.ok, true);
    assert.equal(unregRes.deleted, true);

    // 6. Domain challenge & verify
    const chal = await requestDomainChallenge({ domain: 'acme.com', challengeType: 'well-known', registryUrl, env });
    assert.equal(chal.ok, true);
    assert.equal(chal.challengeToken, 'verify-xyz');

    const ver = await verifyDomainChallenge({ domain: 'acme.com', challengeId: chal.challengeId, registryUrl, env });
    assert.equal(ver.ok, true);
    assert.equal(ver.verified, true);
    assert.equal(ver.trust, 'verified');

    // 7. Publisher token CRUD
    const minted = await createPublisherToken({
      label: 'ci',
      scopes: ['@acme/*'],
      expiresInDays: 30,
      registryUrl,
      env,
    });
    assert.equal(minted.ok, true);
    assert.equal(minted.token, 'hspi_ci_token');

    const listed = await listPublisherTokens({ registryUrl, env });
    assert.equal(listed.ok, true);
    assert.equal(listed.tokens.length, 2);

    const revoked = await revokePublisherToken({ tokenId: 'tok-2', registryUrl, env });
    assert.equal(revoked.ok, true);
    assert.equal(revoked.revoked, true);

    // 8. Provider attestations publish & fetch (unfiltered + filtered)
    const att = await publishProviderAttestation({
      attestation: {
        providerId: 'acme-widget-provider',
        contractId: '@acme/widget@1',
        contractVersion: '1.0.0',
        pluginName: 'acme-widget',
        pluginVersion: '0.1.0',
        tckPassed: true,
        tckChecksPassed: 4,
        tckChecksTotal: 4,
      },
      registryUrl,
      env,
    });
    assert.equal(att.ok, true);
    assert.equal(att.providerId, 'acme-widget-provider');

    const allProviders = await fetchRegistryProviders({ registryUrl, env });
    assert.equal(allProviders.ok, true);
    assert.equal(allProviders.count, 1);
    assert.equal(allProviders.items[0]?.providerId, 'acme-widget-provider');

    const filteredProviders = await fetchRegistryProviders({
      contract: '@acme/widget@1',
      tckPassed: true,
      registryUrl,
      env,
    });
    assert.equal(filteredProviders.ok, true);
    assert.equal(filteredProviders.count, 1);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
