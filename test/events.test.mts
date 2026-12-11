import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSpiEvent, dispatchContractEvent, registerSubscription, writeSuppression } from '../lib/events.mts';

test('contract-scoped subscriptions receive CloudEvents stdin+headers and honor echo-loop suppression', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-evt-'));
  const spiHome = path.join(base, 'spi-home');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: base, HARNESS_SPI_HOME: spiHome };
  const captureFile = path.join(base, 'captured.json');
  const subScript = path.join(base, 'receiver.mjs');

  fs.writeFileSync(
    subScript,
    `import fs from 'node:fs';
const body = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  body,
  headers: {
    contract: process.env.HARNESS_SPI_CONTRACT,
    type: process.env.HARNESS_SPI_EVENT_TYPE,
    subject: process.env.HARNESS_SPI_SUBJECT,
  }
}));
`,
    'utf8',
  );

  try {
    registerSubscription(
      'harness-discovery@1',
      {
        id: 'test-consumer',
        events: ['instruction.changed'],
        filter: { scopes: ['global'], harnesses: ['claude'] },
        delivery: { transport: 'exec', command: process.execPath, args: [subScript] },
      },
      { env },
    );

    const targetFile = path.join(base, '.claude', 'CLAUDE.md');
    const ev1 = createSpiEvent({
      contract: 'harness-discovery@1',
      type: 'instruction.changed',
      source: 'custom-watcher@1.0.0',
      subject: targetFile,
      data: { scope: 'global', harness: 'claude', file: targetFile },
    });

    const out1 = dispatchContractEvent(ev1, { env, sync: true });
    assert.equal(out1.suppressed, false);
    assert.equal(out1.dispatched.length, 1);
    assert.equal(out1.dispatched[0]?.ok, true);

    const captured = JSON.parse(fs.readFileSync(captureFile, 'utf8')) as {
      body: { contract: string; type: string };
      headers: { contract: string; subject: string };
    };
    assert.equal(captured.body.contract, 'harness-discovery@1');
    assert.equal(captured.body.type, 'instruction.changed');
    assert.equal(captured.headers.contract, 'harness-discovery@1');
    assert.equal(captured.headers.subject, targetFile);

    writeSuppression(
      'harness-discovery@1',
      { owner: 'test-consumer', subjects: [targetFile], eventTypes: ['instruction.changed'], ttlMs: 5000 },
      { env },
    );
    const out2 = dispatchContractEvent(ev1, { env, sync: true });
    assert.equal(out2.suppressed, true);
    assert.equal(out2.dispatched.length, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
