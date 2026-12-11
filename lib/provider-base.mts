// Generic Typed Provider Base Classes (`abstract class SpiProviderBase<TContract>`).
// Subclass ExecProviderBase<T>, StaticProviderBase<T>, or HybridProviderBase<T> to author
// compile-time type-checked, TCK-compliant Harness SPI providers with zero boilerplate.
import readline from 'node:readline';
import {
  registerProvider,
  unregisterProvider,
  type RegisterProviderResult,
  type UnregisterProviderResult,
} from './container.mts';
import { SPI_VERSION } from './paths.mts';
import type {
  ExecTransportConfig,
  ProviderDescriptor,
  SpiContractDef,
  SpiError,
  SpiErrorCode,
  StateTransportConfig,
  TransportKind,
  WireRequestContext,
  WireRequestEnvelope,
  WireResponseEnvelope,
} from './types.mts';

export type SpiOperationName<TContract extends SpiContractDef> = Extract<keyof TContract['operations'], string>;

export type SpiOperationHandler<TParams, TResult> = (
  params: TParams,
  context: WireRequestContext,
) => Promise<TResult> | TResult;

export type SpiOperationHandlers<TContract extends SpiContractDef> = {
  readonly [TOp in SpiOperationName<TContract>]: SpiOperationHandler<
    TContract['operations'][TOp]['params'],
    TContract['operations'][TOp]['result']
  >;
};

export interface RegisterProviderOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly overrides?: Partial<ProviderDescriptor>;
}

export interface UnregisterProviderOptions {
  readonly env?: NodeJS.ProcessEnv;
}

export class SpiOperationError extends Error {
  readonly code: SpiErrorCode;
  readonly retryable: boolean;

  constructor(code: SpiErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'SpiOperationError';
    this.code = code;
    this.retryable = retryable;
  }
}

export abstract class SpiProviderBase<TContract extends SpiContractDef> {
  abstract readonly contract: TContract['id'];
  abstract readonly contractVersion: string;
  abstract readonly id: string;
  abstract readonly transport: TransportKind | (string & {});
  readonly name?: string;
  readonly version: string = '0.1.0';
  readonly priority: number = 100;
  readonly stage: string = 'default';
  readonly features: readonly string[] = [];
  readonly contractUri?: string;

  abstract buildTransportFields(): Partial<ProviderDescriptor>;

  /**
   * Override to provide a strongly-typed per-operation handler table with zero casts
   * and compile-time parameter & return-type inference for every contract operation.
   */
  protected getHandlers(): Partial<SpiOperationHandlers<TContract>> {
    return {};
  }

  /**
   * Dispatches an operation to the typed handler table returned by `getHandlers()`,
   * throwing a structured `UNSUPPORTED_OP` error when no handler is registered.
   */
  protected dispatchHandlers<TOp extends SpiOperationName<TContract>>(
    op: TOp,
    params: TContract['operations'][TOp]['params'],
    context: WireRequestContext = {},
  ): Promise<TContract['operations'][TOp]['result']> | TContract['operations'][TOp]['result'] {
    const handlers = this.getHandlers();
    const handler = handlers[op];
    if (typeof handler !== 'function') {
      this.unsupportedOp(op);
    }
    return handler(params, context);
  }

  handle<TOp extends SpiOperationName<TContract>>(
    op: TOp,
    params: TContract['operations'][TOp]['params'],
    context: WireRequestContext = {},
  ): Promise<TContract['operations'][TOp]['result']> | TContract['operations'][TOp]['result'] {
    return this.dispatchHandlers(op, params, context);
  }

  protected unsupportedOp(op: string): never {
    throw new SpiOperationError('UNSUPPORTED_OP', `Provider "${this.id}" does not support op "${op}"`);
  }

  buildDescriptor(overrides: Partial<ProviderDescriptor> = {}): ProviderDescriptor {
    return {
      spiVersion: SPI_VERSION,
      contract: this.contract,
      contractVersion: this.contractVersion,
      ...(this.contractUri ? { contractUri: this.contractUri } : {}),
      id: this.id,
      name: this.name ?? this.id,
      version: this.version,
      enabled: true,
      priority: this.priority,
      stage: this.stage,
      features: [...this.features],
      transport: this.transport,
      ...this.buildTransportFields(),
      ...overrides,
    };
  }

  register(opts?: RegisterProviderOptions): RegisterProviderResult {
    return registerProvider(this.buildDescriptor(opts?.overrides), { env: opts?.env });
  }

  unregister(opts?: UnregisterProviderOptions): UnregisterProviderResult {
    return unregisterProvider(this.contract, this.id, { env: opts?.env });
  }

  async handleEnvelope(raw: WireRequestEnvelope): Promise<WireResponseEnvelope> {
    const reqId = raw?.id || 'unknown';
    if (!raw || typeof raw !== 'object' || typeof raw.op !== 'string') {
      return {
        spi: SPI_VERSION,
        id: reqId,
        ok: false,
        provider: this.id,
        error: { code: 'INVALID_REQUEST', message: 'Missing required wire envelope field "op"' },
      };
    }
    if (raw.op === 'spi.ping') {
      return { spi: SPI_VERSION, id: reqId, ok: true, provider: this.id, result: { pong: true } };
    }
    try {
      const result = await this.handle(
        raw.op as Extract<keyof TContract['operations'], string>,
        (raw.params ?? {}) as TContract['operations'][Extract<keyof TContract['operations'], string>]['params'],
        raw.context ?? {},
      );
      return { spi: SPI_VERSION, id: reqId, ok: true, provider: this.id, result };
    } catch (err) {
      const spiErr: SpiError =
        err instanceof SpiOperationError
          ? { code: err.code, message: err.message, retryable: err.retryable }
          : { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) };
      return { spi: SPI_VERSION, id: reqId, ok: false, provider: this.id, error: spiErr };
    }
  }

  // Standard NDJSON exec stdio loop: reads 1..N wire requests and writes structured responses in strict FIFO order.
  serveStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ): Promise<void> {
    return new Promise((resolve) => {
      const rl = readline.createInterface({ input, crlfDelay: Infinity });
      let queue: Promise<void> = Promise.resolve();
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        queue = queue.then(async () => {
          try {
            const req = JSON.parse(trimmed) as WireRequestEnvelope;
            const resp = await this.handleEnvelope(req);
            output.write(`${JSON.stringify(resp)}\n`);
          } catch (err) {
            const resp: WireResponseEnvelope = {
              spi: SPI_VERSION,
              id: 'parse-error',
              ok: false,
              provider: this.id,
              error: { code: 'INVALID_REQUEST', message: err instanceof Error ? err.message : String(err) },
            };
            output.write(`${JSON.stringify(resp)}\n`);
          }
        });
      });
      rl.on('close', () => {
        void queue.then(() => resolve());
      });
    });
  }
}

export abstract class ExecProviderBase<TContract extends SpiContractDef> extends SpiProviderBase<TContract> {
  override readonly transport = 'exec' as const;
  abstract readonly execConfig: ExecTransportConfig;

  override buildTransportFields(): Partial<ProviderDescriptor> {
    return { exec: this.execConfig };
  }
}

export abstract class StaticProviderBase<TContract extends SpiContractDef> extends SpiProviderBase<TContract> {
  override readonly transport = 'static' as const;
  abstract readonly staticData: Record<string, unknown>;

  override buildTransportFields(): Partial<ProviderDescriptor> {
    return { static: this.staticData };
  }

  override handle<TOp extends SpiOperationName<TContract>>(
    op: TOp,
  ): TContract['operations'][TOp]['result'] {
    if (Object.prototype.hasOwnProperty.call(this.staticData, op)) {
      return this.staticData[op] as TContract['operations'][TOp]['result'];
    }
    this.unsupportedOp(op);
  }
}

export abstract class HybridProviderBase<TContract extends SpiContractDef> extends SpiProviderBase<TContract> {
  override readonly transport = 'hybrid' as const;
  abstract readonly stateConfig: StateTransportConfig;
  abstract readonly execConfig: ExecTransportConfig;
  abstract readonly opRouting: Record<string, readonly string[]>;

  override buildTransportFields(): Partial<ProviderDescriptor> {
    return {
      transports: { state: this.stateConfig, exec: this.execConfig },
      opRouting: this.opRouting,
    };
  }
}
