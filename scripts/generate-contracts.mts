#!/usr/bin/env node
// Self-Hosting Dogfood Generator: derives `lib/generated-contracts.mts` directly from `catalog/src/contracts.mts`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS } from '../catalog/src/contracts.mts';
import { emitBuiltInContractsRegistryFile } from '../lib/spi-codegen/registry-emitter.mts';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_OUT = path.join(ROOT, 'lib', 'generated-contracts.mts');

export interface GenerateContractsResult {
  readonly ok: true;
  readonly outPath: string;
  readonly contracts: number;
  readonly bytes: number;
}

export function generateBuiltInContractsFile(outPath: string = DEFAULT_OUT): GenerateContractsResult {
  const content = emitBuiltInContractsRegistryFile(CONTRACTS, { typesImportPath: './types.mts' });
  fs.writeFileSync(outPath, content, 'utf8');
  return {
    ok: true,
    outPath,
    contracts: CONTRACTS.length,
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = generateBuiltInContractsFile();
  console.log(JSON.stringify(res, null, 2));
}
