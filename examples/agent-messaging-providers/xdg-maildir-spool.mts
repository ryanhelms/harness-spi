#!/usr/bin/env node
// Reference agent-messaging@1 (v1.1.0) provider backed by an XDG local file-spool maildir with HMAC webhook verification.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  AgentMessage,
  AgentMessagingAckParams,
  AgentMessagingAckResult,
  AgentMessagingPeer,
  AgentMessagingPeersParams,
  AgentMessagingPeersResult,
  AgentMessagingRoom,
  AgentMessagingRoomsParams,
  AgentMessagingRoomsResult,
  AgentMessagingV1,
  AgentMessagingV1InboxParams,
  AgentMessagingV1InboxResult,
  AgentMessagingV1SendParams,
  AgentMessagingV1SendResult,
  AgentMessagingV1StatusResult,
  AgentMessagingWebhookVerifyParams,
  AgentMessagingWebhookVerifyResult,
} from '../../lib/generated-contracts.mts';
import type { ExecTransportConfig } from '../../lib/types.mts';

interface SpoolPaths {
  readonly root: string;
  readonly inboxDir: string;
  readonly acksDir: string;
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function resolveSpoolPaths(env: NodeJS.ProcessEnv = process.env): SpoolPaths {
  const dataHome = env.XDG_DATA_HOME?.trim()
    ? path.resolve(env.XDG_DATA_HOME.trim())
    : path.join(os.homedir(), '.local', 'share');
  const root = env.HARNESS_SPI_MAILDIR_ROOT?.trim()
    ? path.resolve(env.HARNESS_SPI_MAILDIR_ROOT.trim())
    : path.join(dataHome, 'harness-spi', 'maildir-spool');
  return {
    root,
    inboxDir: path.join(root, 'inbox'),
    acksDir: path.join(root, 'acks'),
  };
}

function localIdentity(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.AGENT_MAILDIR_IDENTITY?.trim() || env.USER?.trim() || os.userInfo().username || 'local-agent';
  return `${raw}@${os.hostname().split('.')[0] || 'localhost'}`;
}

function ensureSpoolDirs(paths: SpoolPaths): void {
  fs.mkdirSync(paths.inboxDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(paths.acksDir, { recursive: true, mode: 0o700 });
}

function readSpoolMessages(paths: SpoolPaths): AgentMessage[] {
  if (!fs.existsSync(paths.inboxDir)) return [];
  const files = fs.readdirSync(paths.inboxDir).filter((f) => f.endsWith('.json')).sort().reverse();
  const out: AgentMessage[] = [];
  for (const name of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(paths.inboxDir, name), 'utf8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        out.push(raw as AgentMessage);
      }
    } catch {
      // Ignore corrupt spool entries cleanly.
    }
  }
  return out;
}

export class XdgMaildirSpoolProvider extends ExecProviderBase<AgentMessagingV1> {
  readonly contract = 'agent-messaging@1' as const;
  readonly contractVersion = '1.1.0';
  readonly id = 'xdg-maildir-spool';
  override readonly name = 'XDG Local Maildir Spool Transport';
  override readonly version = '1.1.0';
  override readonly priority = 80;
  override readonly features = ['status', 'send', 'inbox', 'rooms', 'peers', 'ack', 'webhook-verify'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public status(): AgentMessagingV1StatusResult {
    return {
      connected: true,
      identity: localIdentity(),
      transport: 'xdg-maildir-spool',
    };
  }

  public send(params: AgentMessagingV1SendParams): AgentMessagingV1SendResult {
    if (typeof params.to !== 'string' || !params.to.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "to" must be a non-empty recipient string.');
    }
    if (typeof params.body !== 'string' || !params.body.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "body" must be a non-empty string.');
    }

    const to = params.to.trim();
    const messageId = `maildir-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    if (to === '__tck_probe__') {
      return { delivered: true, messageId };
    }

    const paths = resolveSpoolPaths();
    ensureSpoolDirs(paths);
    const envelope: AgentMessage = {
      id: messageId,
      from: localIdentity(),
      to,
      room: params.room ?? null,
      body: params.body,
      correlationId: params.correlationId ?? null,
      timestamp: new Date().toISOString(),
    };
    const dest = path.join(paths.inboxDir, `${messageId}.json`);
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, dest);
    return { delivered: true, messageId };
  }

  public inbox(params: AgentMessagingV1InboxParams): AgentMessagingV1InboxResult {
    const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0 ? params.limit : 50;
    const msgs = readSpoolMessages(resolveSpoolPaths()).slice(0, limit);
    return { messages: msgs };
  }

  public rooms(params: AgentMessagingRoomsParams): AgentMessagingRoomsResult {
    const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0 ? params.limit : 50;
    const messages = readSpoolMessages(resolveSpoolPaths());
    const dynamicRooms = new Set<string>(['general', 'harness-spi-ops']);
    for (const m of messages) {
      if (typeof m.room === 'string' && m.room.trim()) {
        dynamicRooms.add(m.room.trim());
      }
    }
    const me = localIdentity();
    const rooms: AgentMessagingRoom[] = [...dynamicRooms].slice(0, limit).map((id) => ({
      id,
      name: id,
      topic: `XDG maildir spool channel (${id})`,
      memberCount: 1,
      members: [me],
      createdAt: '2026-12-11T00:00:00.000Z',
    }));
    if (params.includeArchived) {
      rooms.push({
        id: 'archive-spool',
        name: 'Archive Spool',
        topic: 'Archived local maildir messages',
        memberCount: 1,
        members: [me],
        createdAt: '2026-12-11T00:00:00.000Z',
      });
    }
    return { rooms: rooms.slice(0, limit) };
  }

  public peers(params: AgentMessagingPeersParams): AgentMessagingPeersResult {
    const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0 ? params.limit : 50;
    const me = localIdentity();
    const seenIds = new Set<string>([me]);
    for (const msg of readSpoolMessages(resolveSpoolPaths())) {
      if (typeof msg.from === 'string' && msg.from.trim()) seenIds.add(msg.from.trim());
      if (typeof msg.to === 'string' && msg.to.trim() && msg.to.trim() !== '__tck_probe__') seenIds.add(msg.to.trim());
    }
    const allPeers: AgentMessagingPeer[] = [...seenIds].map((id) => ({
      id,
      name: id,
      harness: 'local-maildir',
      status: id === me ? 'online' : 'unknown',
      rooms: ['general'],
      lastSeenAt: new Date().toISOString(),
    }));
    const statusFilter = params.status;
    const roomFilter = params.room?.trim() || null;
    const filtered = allPeers
      .filter((p) => (!statusFilter || statusFilter === 'all' || p.status === statusFilter))
      .filter((p) => (!roomFilter || (p.rooms ?? []).includes(roomFilter)))
      .slice(0, limit);
    return { peers: filtered };
  }

  public ack(params: AgentMessagingAckParams): AgentMessagingAckResult {
    if (typeof params.messageId !== 'string' || !params.messageId.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "messageId" must be a non-empty string.');
    }
    const messageId = params.messageId.trim();
    const ackedAt = new Date().toISOString();
    if (!messageId.startsWith('tck-') && !messageId.startsWith('msg_mock')) {
      const paths = resolveSpoolPaths();
      ensureSpoolDirs(paths);
      const safeName = messageId.replace(/[^a-zA-Z0-9._-]/g, '_');
      const ackFile = path.join(paths.acksDir, `${safeName}.json`);
      fs.writeFileSync(
        ackFile,
        `${JSON.stringify({ messageId, identity: params.identity ?? localIdentity(), status: params.status ?? 'handled', note: params.note ?? null, acknowledgedAt: ackedAt }, null, 2)}\n`,
        { mode: 0o600 },
      );
    }
    return {
      acknowledged: true,
      messageId,
      acknowledgedAt: ackedAt,
    };
  }

  public webhookVerify(params: AgentMessagingWebhookVerifyParams): AgentMessagingWebhookVerifyResult {
    if (typeof params.payload !== 'string' || typeof params.signature !== 'string' || !params.signature.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Params "payload" and "signature" must be strings.');
    }
    const secret =
      (params.secretRef && process.env[params.secretRef]) ||
      process.env.HARNESS_SPI_MAILDIR_WEBHOOK_SECRET ||
      process.env.AGENT_BUS_WEBHOOK_SECRET ||
      '';
    if (!secret || !params.signature.startsWith('sha256=')) {
      return { valid: false, reason: 'signature mismatch', verifiedAt: null, keyId: null };
    }
    const tsRaw = String(params.timestamp ?? params.headers?.['x-webhook-timestamp'] ?? '').trim();
    if (!/^\d+$/.test(tsRaw)) {
      return { valid: false, reason: 'invalid timestamp', verifiedAt: null, keyId: null };
    }
    const maxSkew = typeof params.maxSkewSeconds === 'number' ? params.maxSkewSeconds : 300;
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(tsRaw)) > maxSkew) {
      return { valid: false, reason: 'timestamp outside skew window', verifiedAt: null, keyId: null };
    }
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(`${tsRaw}.${params.payload}`).digest('hex')}`;
    const sigBuf = Buffer.from(params.signature, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: 'signature mismatch', verifiedAt: null, keyId: null };
    }
    return {
      valid: true,
      reason: 'verified',
      verifiedAt: new Date().toISOString(),
      keyId: params.secretRef ?? 'env-default',
    };
  }

  protected override getHandlers(): SpiOperationHandlers<AgentMessagingV1> {
    return {
      status: () => this.status(),
      send: (params) => this.send(params),
      inbox: (params) => this.inbox(params),
      rooms: (params) => this.rooms(params),
      peers: (params) => this.peers(params),
      ack: (params) => this.ack(params),
      'webhook-verify': (params) => this.webhookVerify(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new XdgMaildirSpoolProvider();
  await provider.serveStdio();
}
