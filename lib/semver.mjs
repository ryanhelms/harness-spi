// Zero-dependency SemVer 2.0.0 parser, comparator, range evaluator, and Option C compatibility-epoch helpers.
// Used across local IoC resolution (container.mjs, lite.mjs), TCK version pinning, contract linting/diffing, and CLI/MCP.

export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const PARTIAL_VER_RE =
  /^v?([0-9]+|x|X|\*)(?:\.([0-9]+|x|X|\*)(?:\.([0-9]+|x|X|\*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?)?)?$/;

const COMP_TOKEN_RE = /^(<=|>=|<|>|=|\^|~)?(.+)$/;

const CONTRACT_STEM_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}$/;

const EPOCH_RE = /^(?:([1-9]\d*)|0\.(0|[1-9]\d*))$/;

export function parseSemver(input) {
  const s = String(input || '').trim();
  const m = s.match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ? m[5].split('.') : [],
    raw: s,
  };
}

export function isValidSemver(input) {
  return parseSemver(input) !== null;
}

function comparePreIdentifiers(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const ai = a[i];
    const bi = b[i];
    if (ai === bi) continue;
    const aNum = /^[0-9]+$/.test(ai);
    const bNum = /^[0-9]+$/.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a;
  const pb = typeof b === 'string' ? parseSemver(b) : b;
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  const aPre = pa.prerelease || [];
  const bPre = pb.prerelease || [];
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  return comparePreIdentifiers(aPre, bPre);
}

// Option C compatibility epoch:
// - >=1.0.0 -> "<major>" (e.g. "1.2.3" -> "1")
// - 0.y.z   -> "0.<minor>" (e.g. "0.2.1" -> "0.2")
export function semverEpoch(version) {
  const sv = typeof version === 'string' ? parseSemver(version) : version;
  if (!sv) return null;
  return sv.major > 0 ? String(sv.major) : `0.${sv.minor}`;
}

export function parseContractEpoch(contractId) {
  const s = String(contractId || '').trim();
  const at = s.lastIndexOf('@');
  if (at <= 0) return null;
  const epochStr = s.slice(at + 1);
  const m = epochStr.match(EPOCH_RE);
  if (!m) return null;
  if (m[1] !== undefined) {
    return { epoch: epochStr, major: Number(m[1]), minor: null, preReleaseChannel: false };
  }
  return { epoch: epochStr, major: 0, minor: Number(m[2]), preReleaseChannel: true };
}

export function channelToDefaultVersion(contractId) {
  const ep = parseContractEpoch(contractId);
  if (!ep) return null;
  return ep.major > 0 ? `${ep.major}.0.0` : `0.${ep.minor}.0`;
}

export function channelToDefaultRange(contractId) {
  const def = channelToDefaultVersion(contractId);
  return def ? `^${def}` : null;
}

export function contractVersionMatchesChannel(contractId, version) {
  const ep = parseContractEpoch(contractId);
  const sv = typeof version === 'string' ? parseSemver(version) : version;
  if (!ep || !sv) return false;
  if (ep.major > 0) return sv.major === ep.major;
  return sv.major === 0 && sv.minor === ep.minor;
}

export function resolveProviderContractVersion(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') return null;
  if (descriptor.contractVersion && isValidSemver(descriptor.contractVersion)) {
    return String(descriptor.contractVersion).trim();
  }
  return channelToDefaultVersion(descriptor.contract);
}

function isWild(part) {
  return part === undefined || part === '' || part === '*' || part === 'x' || part === 'X';
}

function makeVer(major, minor = 0, patch = 0, prerelease = []) {
  return { major, minor, patch, prerelease };
}

function parsePartial(str) {
  const m = String(str || '').trim().match(PARTIAL_VER_RE);
  if (!m) return null;
  const majorWild = isWild(m[1]);
  const minorWild = isWild(m[2]);
  const patchWild = isWild(m[3]);
  return {
    majorWild,
    minorWild,
    patchWild,
    major: majorWild ? 0 : Number(m[1]),
    minor: minorWild ? 0 : Number(m[2]),
    patch: patchWild ? 0 : Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

function expandComparatorToken(token) {
  const trimmed = token.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') {
    return [{ op: '>=', ver: makeVer(0, 0, 0), any: true }];
  }
  const m = trimmed.match(COMP_TOKEN_RE);
  if (!m) return null;
  const op = m[1] || '=';
  const p = parsePartial(m[2]);
  if (!p) return null;

  if (op === '^') {
    if (p.majorWild) return [{ op: '>=', ver: makeVer(0, 0, 0), any: true }];
    const lower = makeVer(p.major, p.minor, p.patch, p.prerelease);
    let upper;
    if (p.major > 0) upper = makeVer(p.major + 1, 0, 0);
    else if (!p.minorWild && p.minor > 0) upper = makeVer(0, p.minor + 1, 0);
    else if (!p.minorWild && !p.patchWild) upper = makeVer(0, 0, p.patch + 1);
    else if (!p.minorWild) upper = makeVer(0, 1, 0);
    else upper = makeVer(1, 0, 0);
    return [
      { op: '>=', ver: lower },
      { op: '<', ver: upper },
    ];
  }

  if (op === '~') {
    if (p.majorWild) return [{ op: '>=', ver: makeVer(0, 0, 0), any: true }];
    const lower = makeVer(p.major, p.minor, p.patch, p.prerelease);
    const upper = p.minorWild ? makeVer(p.major + 1, 0, 0) : makeVer(p.major, p.minor + 1, 0);
    return [
      { op: '>=', ver: lower },
      { op: '<', ver: upper },
    ];
  }

  if (p.majorWild) {
    return op === '=' || op === '>=' || op === '<=' ? [{ op: '>=', ver: makeVer(0, 0, 0), any: true }] : null;
  }

  if (p.minorWild) {
    if (op === '=') return [{ op: '>=', ver: makeVer(p.major, 0, 0) }, { op: '<', ver: makeVer(p.major + 1, 0, 0) }];
    if (op === '>') return [{ op: '>=', ver: makeVer(p.major + 1, 0, 0) }];
    if (op === '<=') return [{ op: '<', ver: makeVer(p.major + 1, 0, 0) }];
    return [{ op, ver: makeVer(p.major, 0, 0) }];
  }

  if (p.patchWild) {
    if (op === '=') return [{ op: '>=', ver: makeVer(p.major, p.minor, 0) }, { op: '<', ver: makeVer(p.major, p.minor + 1, 0) }];
    if (op === '>') return [{ op: '>=', ver: makeVer(p.major, p.minor + 1, 0) }];
    if (op === '<=') return [{ op: '<', ver: makeVer(p.major, p.minor + 1, 0) }];
    return [{ op, ver: makeVer(p.major, p.minor, 0) }];
  }

  return [{ op, ver: makeVer(p.major, p.minor, p.patch, p.prerelease) }];
}

function parseComparatorSet(setStr) {
  const trimmed = String(setStr || '').trim();
  if (!trimmed) return null;

  // Support hyphen range: "1.0.0 - 1.4.2"
  const hyphen = trimmed.match(/^([^\s]+)\s+-\s+([^\s]+)$/);
  if (hyphen) {
    const low = parsePartial(hyphen[1]);
    const high = parsePartial(hyphen[2]);
    if (!low || !high || low.majorWild || high.majorWild) return null;
    const comps = [{ op: '>=', ver: makeVer(low.major, low.minor, low.patch, low.prerelease) }];
    if (high.minorWild) comps.push({ op: '<', ver: makeVer(high.major + 1, 0, 0) });
    else if (high.patchWild) comps.push({ op: '<', ver: makeVer(high.major, high.minor + 1, 0) });
    else comps.push({ op: '<=', ver: makeVer(high.major, high.minor, high.patch, high.prerelease) });
    return comps;
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const comps = [];
  for (const tok of tokens) {
    const expanded = expandComparatorToken(tok);
    if (!expanded) return null;
    comps.push(...expanded);
  }
  return comps.length > 0 ? comps : null;
}

export function parseSemverRange(rangeStr) {
  if (typeof rangeStr !== 'string' || !rangeStr.trim()) return null;
  const sets = rangeStr.split('||').map((s) => parseComparatorSet(s));
  if (sets.some((s) => s === null)) return null;
  return sets;
}

export function isValidSemverRange(rangeStr) {
  return parseSemverRange(rangeStr) !== null;
}

function testComparator(sv, comp) {
  if (comp.any) return true;
  const cmp = compareSemver(sv, comp.ver);
  if (comp.op === '=') return cmp === 0;
  if (comp.op === '>') return cmp > 0;
  if (comp.op === '>=') return cmp >= 0;
  if (comp.op === '<') return cmp < 0;
  if (comp.op === '<=') return cmp <= 0;
  return false;
}

export function satisfiesSemver(version, rangeStr, { includePrerelease = false } = {}) {
  const sv = typeof version === 'string' ? parseSemver(version) : version;
  if (!sv) return false;
  const sets = parseSemverRange(rangeStr);
  if (!sets) return false;

  for (const comps of sets) {
    let allMatch = true;
    for (const c of comps) {
      if (!testComparator(sv, c)) {
        allMatch = false;
        break;
      }
    }
    if (!allMatch) continue;

    // SemVer prerelease safety gate: a prerelease version only matches a comparator set
    // if includePrerelease=true OR some comparator in the set carries a prerelease on the same [major,minor,patch].
    if (!includePrerelease && sv.prerelease.length > 0) {
      const allowedTuple = comps.some(
        (c) =>
          c.ver &&
          c.ver.prerelease &&
          c.ver.prerelease.length > 0 &&
          c.ver.major === sv.major &&
          c.ver.minor === sv.minor &&
          c.ver.patch === sv.patch,
      );
      if (!allowedTuple) continue;
    }
    return true;
  }
  return false;
}

export function maxSatisfying(versions, rangeStr, opts = {}) {
  const matching = (Array.isArray(versions) ? versions : [])
    .map((v) => (typeof v === 'string' ? parseSemver(v) : v))
    .filter((v) => v && satisfiesSemver(v, rangeStr, opts));
  if (matching.length === 0) return null;
  matching.sort((a, b) => compareSemver(b, a));
  return matching[0].raw;
}

// Ergonomic contract reference parser for CLI/MCP/API inputs:
// - "harness-discovery@1"         -> { contract: "harness-discovery@1", contractVersion: null, contractRange: null }
// - "acme.com/memory@0.2"         -> { contract: "acme.com/memory@0.2", contractVersion: null, contractRange: null }
// - "harness-discovery@1.2.0"     -> { contract: "harness-discovery@1", contractVersion: "1.2.0", contractRange: "1.2.0" }
// - "acme.com/memory@0.2.3"       -> { contract: "acme.com/memory@0.2", contractVersion: "0.2.3", contractRange: "0.2.3" }
// - "harness-discovery@^1.1.0"    -> { contract: "harness-discovery@1", contractVersion: null, contractRange: "^1.1.0" }
export function parseContractRef(ref) {
  const raw = String(ref || '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return null;
  const stem = raw.slice(0, at);
  const spec = raw.slice(at + 1);
  if (!CONTRACT_STEM_RE.test(stem)) return null;

  // Already a canonical compatibility-epoch channel (@1 or @0.2)
  if (EPOCH_RE.test(spec)) {
    return { contract: `${stem}@${spec}`, contractVersion: null, contractRange: null };
  }

  // Exact SemVer (@1.2.0 or @0.2.3-rc.1)
  const exact = parseSemver(spec);
  if (exact) {
    const epoch = semverEpoch(exact);
    return { contract: `${stem}@${epoch}`, contractVersion: exact.raw, contractRange: exact.raw };
  }

  // Caret/tilde/comparator range with clear base epoch (e.g. @^1.1.0, @~0.2.1, @>=1.2.0)
  const rangeMatch = spec.match(/^(?:\^|~|>=|>|=)(\d+)\.(\d+)/);
  if (rangeMatch && isValidSemverRange(spec)) {
    const maj = Number(rangeMatch[1]);
    const min = Number(rangeMatch[2]);
    const epoch = maj > 0 ? String(maj) : `0.${min}`;
    return { contract: `${stem}@${epoch}`, contractVersion: null, contractRange: spec };
  }

  return null;
}
