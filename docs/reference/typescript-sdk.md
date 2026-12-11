---
type: Reference
title: TypeScript SDK & Pluggable Client
description: Strict TypeScript (.mts) HarnessSpiClient<TRegistry>, declaration-mergeable SpiContractRegistry, generic consumer ports, abstract provider base classes, and pluggable transports, pipeline strategies, middleware, URI handlers, and validation rules.
status: stable
tags: [reference, typescript, sdk, client, generics, ioc, extensibility]
generated:
  by: harness-spi/0.4.0
  at: "2026-12-11T11:45:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# TypeScript SDK & Pluggable Client

Harness SPI `0.4.0` is written in **strict, zero-runtime-dependency TypeScript (`.mts`)** targeting Node `>=22.18` native erasable TypeScript execution (`strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`).

## Flagship Client & Fluent Builder

```ts
import { HarnessSpiClient } from 'harness-spi/client';

const spi = HarnessSpiClient.builder()
  .withWorkspace(process.cwd())
  .withCaller('my-plugin@1.0.0')
  .build();

// Strongly-typed Singleton Port (compile-time params & return type inference)
const discovery = spi.singleton('harness-discovery@1', { contractRange: '^1.0.0' });
const res = await discovery.invoke('detect', { scope: 'global' });
console.log(res.result?.detectedIds);
```

## Open Declaration-Mergeable Contract Registry

Third-party contracts can extend `SpiContractRegistry` (either via a custom interface extending `SpiContractRegistry` or via `declare module 'harness-spi/types'`) so `spi.singleton(...)`, `spi.collection(...)`, `spi.pipeline(...)`, and `spi.events.create(...)` infer exact operation params, results, and event payloads at compile time.

## Extension Base Classes (IoC & Inheritance)

| Base Class / Interface | Package Subpath | Extension Purpose |
| --- | --- | --- |
| `HarnessSpiClient<TRegistry>` / `HarnessSpiClientBuilder<TRegistry>` | `harness-spi/client` | Unified extensible client uniting container, URI resolver, catalog, validator, TCK, and typed event bus |
| `SpiContractPort<T>` (`SingletonPort`, `CollectionPort`, `PipelinePort`) | `harness-spi/ports` | Generic constructor-injectable consumer ports with `.withFallback(...)` and `.explain()` |
| `SpiProviderBase<T>` (`ExecProviderBase`, `StaticProviderBase`, `HybridProviderBase`) | `harness-spi/provider` | Type-safe provider base classes with automatic FIFO NDJSON `serveStdio()`, `handleEnvelope()`, and `UNSUPPORTED_OP` |
| `SpiTransport<TConfig>` | `harness-spi/transports` | Register custom transport protocols (e.g., NATS, gRPC, WASM, in-memory) via `.withTransport(...)` |
| `SpiPipelineStrategy<TResult>` | `harness-spi/strategies` | Register custom pipeline reducers (e.g., quorum vote, weighted score) alongside `fail-fast-deny`, `transform-chain`, and `first-match` |
| `SpiInvocationMiddleware` | `harness-spi/strategies` | Chain-of-responsibility interceptors (tracing, metrics, retries, `CircuitBreakerMiddleware`) via `.withMiddleware(...)` |
| `SpiUriSchemeHandler` | `harness-spi/uri` | Register custom Contract URI schemes (e.g., `mem://`, `oci://`, `git://`) via `.withUriHandler(...)` |
| `SpiValidationRule<TSubject>` | `harness-spi/validators` | Plug custom org governance rules into `SpiValidator` via `.withContractValidationRule(...)` |
| `SemverVersion` / `SemverRange` | `harness-spi/semver` | Immutable Option C SemVer 2.0.0 value objects with `.epoch()`, `.satisfies()`, and `.compareTo()` |
