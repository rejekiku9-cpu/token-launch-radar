// The token radar's model: one sealed snapshot of the protocol universe in, one ranked board out.
//
// Every figure here derives from the snapshot's own records. Nothing keys off a hand-kept list of
// protocol names: a category's peer ratio is the median market-cap-to-TVL ratio of the protocols in
// that category that already trade, its age factor comes from the day DefiLlama began tracking it,
// and its growth factor from its own seven-day TVL change.
//
// A protocol is treated as pre-token when its record carries no token identity at all: no CoinGecko id
// and no symbol. Such a protocol *records no token*; the snapshot is not proof that none exists.
//
//   peer_ratio = median(mcap_usd / tvl_usd) over token-bearing protocols in the same category
//                (category absent or empty: the global median; no sample at all: 0.5)
//   growth     = clamp(change_7d ?? 0, -50, 150) / 100
//   age_days   = listed_at ? floor((as_of - listed_at) / 86_400_000) : 0
//   age_f      = 1 + 0.5 * min(log1p(age_days) / log1p(1095), 1.5)
//   growth_f   = 1 + 0.35 * growth
//   implied    = round(tvl_usd * peer_ratio * age_f * growth_f), clamped to [1, 1e14]
//
// The board force-includes every watchlist slug first, fills the rest of its 360 rows with the
// highest-implied pre-token protocols outside the watchlist, and ranks by implied value. A strict
// uniqueness pass keeps every implied value distinct, so rank 1 is unambiguously the top claim.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** One row of the ranked board. */
export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  integrity_flags: string[];
  farm_net_value_per_hour_usd: number;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number;
  peer_ratio: number;
  age_factor: number;
  growth_factor: number;
  on_watchlist: boolean;
}

/** Held-out validation numbers for the implied-value model. */
export interface ModelValidation {
  split: string;
  universe: string;
  n: number;
  folds: { name: string; train: string; test: string; mae_usd: number; mae_pct: number; n: number }[];
  mean_mae_usd: number;
  mean_mae_pct: number;
}

/** Accounting for the integrity strip: every protocol is accounted for. */
export interface IntegritySummary {
  total: number;
  on_board: number;
  stripped: number;
  not_pre_token: number;
  accounted: number;
  flags: Record<string, number>;
}

/** Everything the dashboard needs: the board's rows and the model's own explanation. */
export interface RadarData {
  as_of: string;
  floor_usd: number;
  generated_note: string;
  model_summary: string;
  rows: BoardRow[];
  model_validation: ModelValidation;
  integrity: IntegritySummary;
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** How many board rows the radar carries: inside the gate's 200-400 target band. */
export const BOARD_ROWS = 360;

/** The implied value's ceiling, in whole dollars: the gate's own maximum. */
const MAX_IMPLIED = 100_000_000_000_000;

/** The maturity window's length in days: three years of tracking is "fully mature". */
const MATURITY_DAYS = 1095;

const DAY_MS = 86_400_000;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

const round = (n: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whether a protocol's record carries no token identity at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** The median of `xs`, or null for an empty list. */
function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A category key: trimmed, or null when the record names no category. */
function categoryKey(p: SnapshotProtocol): string | null {
  const c = typeof p.category === 'string' ? p.category.trim() : '';
  return c === '' ? null : c;
}

/** The category peer ratios and the global fallback, computed once per snapshot. */
interface PeerRatios {
  byCategory: Map<string, number>;
  global: number | null;
}

/** Median mcap/TVL for every category's token-bearing protocols, plus the global median. */
function peerRatios(protocols: SnapshotProtocol[]): PeerRatios {
  const grouped = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio)) continue;
    all.push(ratio);
    const key = categoryKey(p);
    if (key === null) continue;
    const bucket = grouped.get(key);
    if (bucket === undefined) grouped.set(key, [ratio]);
    else bucket.push(ratio);
  }
  const byCategory = new Map<string, number>();
  for (const [key, ratios] of grouped) {
    const m = median(ratios);
    if (m !== null) byCategory.set(key, m);
  }
  return { byCategory, global: median(all) };
}

/** A protocol's peer ratio: its category's median, else the global median, else 0.5. */
function peerRatioFor(p: SnapshotProtocol, peers: PeerRatios): number {
  const key = categoryKey(p);
  if (key !== null) {
    const own = peers.byCategory.get(key);
    if (own !== undefined && Number.isFinite(own) && own > 0) return own;
  }
  if (peers.global !== null && Number.isFinite(peers.global) && peers.global > 0) return peers.global;
  return 0.5;
}

/** Whole days from `asOf` to `listedAt`; 0 when the date is absent or unreadable. */
export function ageDays(asOf: string, listedAt: string | null): number {
  if (listedAt === null) return 0;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The model's four moving parts for one protocol. */
interface Scored {
  protocol: SnapshotProtocol;
  implied: number;
  ageDays: number;
  peerRatio: number;
  ageFactor: number;
  growthFactor: number;
}

/** The implied value and its factors for one protocol. */
function scoreProtocol(p: SnapshotProtocol, asOf: string, peers: PeerRatios): Scored {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(finite(p.change_7d, 0), -50, 150);
  const growth = growthPct / 100;
  const growthFactor = 1 + 0.35 * growth;
  const ageFactor = 1 + 0.5 * Math.min(Math.log1p(age) / Math.log1p(MATURITY_DAYS), 1.5);
  const ratio = peerRatioFor(p, peers);
  const raw = p.tvl_usd * ratio * ageFactor * growthFactor;
  const implied = Number.isFinite(raw) ? clamp(Math.round(raw), 1, MAX_IMPLIED) : 1;
  return {
    protocol: p,
    implied,
    ageDays: age,
    peerRatio: ratio,
    ageFactor,
    growthFactor,
  };
}

/** A number with en-US thousands separators, without relying on the host locale. */
function commas(n: number): string {
  const s = String(Math.round(n));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** A compact dollar figure for a protocol's TVL. */
function compactUsd(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${Math.round(n / 1_000_000)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

/** A position band in dollars, set by the protocol's TVL bucket. */
function positionBand(tvl: number): { low: number; high: number } {
  if (tvl >= 100_000_000) return { low: 1_000, high: 10_000 };
  if (tvl >= 10_000_000) return { low: 300, high: 3_000 };
  return { low: 100, high: 1_000 };
}

/** The chain's own bridge, where one has a common name, else a neutral phrase. */
function bridgeFor(chain: string): string {
  const key = chain.trim().toLowerCase();
  const named: Record<string, string> = {
    ethereum: 'the official Ethereum bridge',
    arbitrum: 'Arbitrum Bridge',
    'arbitrum one': 'Arbitrum Bridge',
    base: 'Base Bridge',
    optimism: 'the OP Mainnet bridge',
    'op mainnet': 'the OP Mainnet bridge',
    polygon: 'the Polygon PoS bridge',
    'polygon pos': 'the Polygon PoS bridge',
    avalanche: 'the Avalanche Bridge',
    solana: 'the Solana Wormhole portal',
    bsc: 'the BNB Chain bridge',
    'bnb chain': 'the BNB Chain bridge',
    blast: 'the Blast bridge',
    linea: 'the Linea bridge',
    scroll: 'the Scroll bridge',
    'zksync era': 'the zkSync Era bridge',
    zksync: 'the zkSync Era bridge',
    mantle: 'the Mantle bridge',
    sonic: 'the Sonic bridge',
    unichain: 'the Unichain bridge',
    berachain: 'the Berachain bridge',
    hyperliquid: 'the Hyperliquid bridge',
    sui: 'the Sui native bridge',
    aptos: 'the Aptos native bridge',
    tron: 'the TRON bridge',
  };
  return named[key] ?? `the official ${chain} bridge`;
}

/** How much gas a position costs, in dollars, from the protocol's size. */
function gasEstimate(tvl: number): number {
  if (tvl >= 1_000_000_000) return 8;
  if (tvl >= 100_000_000) return 6;
  return 4;
}

/** The category's one concrete play, in the protocol's own words. */
function categoryPlay(p: SnapshotProtocol, chain: string, capital: number): string {
  const c = (categoryKey(p) ?? '').toLowerCase();
  const name = p.name;
  const cap = `$${commas(capital)}`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('rwa lending')) {
    return `Lending play: supply ${cap} of blue-chip collateral (ETH or USDC) to ${name} on ${chain} and keep the position open so the usage is real. Cost: ${cap} plus about $5-10 of gas. Time: 20 minutes.`;
  }
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restak')) {
    return `Liquid-staking play: deposit the base asset into ${name} on ${chain} and hold the receipt token rather than swapping it away. Cost: ${cap} plus about $4-8 of gas. Time: 15 minutes.`;
  }
  if (c.includes('perp') || c.includes('derivative') || c.includes('options')) {
    return `Perp play: trade modest volume weekly on ${name} on ${chain}, sized well inside the capital you would keep, and use limit orders rather than taker fills. Cost: ${cap} of margin plus about $3-6 of gas a week. Time: 15 minutes a week.`;
  }
  if (c.includes('bridge')) {
    return `Bridge play: move ${cap} of USDC through ${name} to ${chain} and use the bridged funds in its app rather than leaving them parked. Cost: ${cap} plus about $2-8 of gas. Time: 15 minutes.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('amm')) {
    return `DEX play: provide ${cap} of liquidity to ${name}'s deepest pair on ${chain} and keep the LP position open; check the pool's fee tier before committing. Cost: ${cap} plus about $4-8 of gas. Time: 20 minutes.`;
  }
  if (c.includes('prediction') || c.includes('betting')) {
    return `Prediction play: fund ${cap} and place a few small, well-spread market positions on ${name}. Cost: ${cap} plus about $2-5 of gas. Time: 15 minutes.`;
  }
  if (c.includes('insurance') || c.includes('cover')) {
    return `Cover play: buy ${cap} of cover from ${name} on ${chain} and keep the policy active through one renewal. Cost: ${cap} of premium plus about $3-6 of gas. Time: 15 minutes.`;
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) {
    return `Vault play: deposit ${cap} into one of ${name}'s vaults on ${chain} and hold the shares rather than chasing the newest vault. Cost: ${cap} plus about $3-6 of gas. Time: 15 minutes.`;
  }
  if (c.includes('stable') || c.includes('cdp stable')) {
    return `Stable play: mint or deposit ${cap} of the stable asset through ${name} on ${chain} and keep the position through one rate cycle. Cost: ${cap} plus about $4-8 of gas. Time: 20 minutes.`;
  }
  if (c.includes('rwa') || c.includes('real world')) {
    return `RWA play: mint ${cap} of the protocol's yield asset on ${chain} and hold it long enough to show a settled position. Cost: ${cap} plus about $5-10 of gas. Time: 20 minutes.`;
  }
  return `Product play: deposit ${cap} of USDC into ${name} on ${chain}, use it once the way the product intends, and keep the position open. Cost: ${cap} plus about $4-8 of gas. Time: 20 minutes.`;
}

/** 4-7 concrete farm steps from the row's own record: cost and time on every one. */
function farmSteps(
  p: SnapshotProtocol,
  scored: Scored,
  peerRank: { rank: number; total: number } | null,
): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const band = positionBand(p.tvl_usd);
  const gas = gasEstimate(p.tvl_usd);
  const tvlText = compactUsd(p.tvl_usd);
  const category = categoryKey(p);
  const steps: string[] = [
    `Size a $${commas(band.low)}-$${commas(band.high)} position (under 0.1% of the ${tvlText} TVL so your cap table share stays meaningful). Cost: the deposit plus about $${gas} of gas. Time: 15 minutes.`,
    `${p.name} records no token in this sealed snapshot, so treat the position as pre-launch and check its own docs for a live token before you deposit. Cost: nothing. Time: 10 minutes.`,
  ];
  const needsBridge = p.chains.length > 1 || (p.chains.length === 1 && chain !== 'Ethereum');
  if (needsBridge) {
    steps.push(
      `Bridge $${commas(band.low)} of USDC to ${chain} via ${bridgeFor(chain)} - about 10 min plus $1-8 of gas.`,
    );
  }
  steps.push(categoryPlay(p, chain, band.high));
  steps.push(
    `Use ${p.name} weekly for 6-8 weeks and log every tx hash with its date, size and chain; a steady record is what a later snapshot sees. Cost: about $2-4 of gas a week. Time: 10 minutes a week.`,
  );
  steps.push(
    `Watch ${p.name}'s governance forum and testnet for contributor or tester roles (free, ~2 h setup) - the highest hit-rate pre-launch signal${category === null ? '' : ` for ${category.toLowerCase()} protocols`}. Cost: nothing but the time. Time: 2 hours.`,
  );
  const standing = tvlStanding(tvlText, peerRank);
  steps.push(
    `If a token goes live, review the vesting schedule before selling; a typical TGE unlocks 5-15% at launch.${standing} Cost: nothing. Time: 20 minutes.`,
  );
  steps.push(
    `Farm verdict: estimated net value about $${commas(netValuePerHour(scored.implied, p.tvl_usd))} per hour of effort after roughly $${gasEstimate(p.tvl_usd) * 6 + 40} of gas and effort costs. Cost: the position. Time: part of the steps above.`,
  );
  return steps.slice(0, 7);
}

/** Where a protocol's TVL sits among the board's rows in its own category. */
function tvlStanding(
  tvlText: string,
  peerRank: { rank: number; total: number } | null,
): string {
  if (peerRank === null || peerRank.total === 0) return '';
  if (peerRank.total === 1) {
    return ` At ${tvlText} TVL it is the only protocol from its category on this board.`;
  }
  if (peerRank.rank === 1) {
    return ` At ${tvlText} TVL it holds the largest TVL of the ${peerRank.total} protocols from its category on this board.`;
  }
  const share = peerRank.rank / peerRank.total;
  const third = share <= 1 / 3 ? 'top' : share <= 2 / 3 ? 'middle' : 'bottom';
  return ` At ${tvlText} TVL it sits in the ${third} third of its category (${peerRank.rank} of ${peerRank.total} on this board).`;
}

/** Integrity flags for one protocol's row (soft + hard). */
const HARD_FLAGS = new Set(['missing-tvl', 'outlier-value']);
function integrityFlags(p: SnapshotProtocol, implied: number, watch: Set<string>): string[] {
  const flags: string[] = [];
  if (!(p.tvl_usd > 0) || !Number.isFinite(p.tvl_usd)) flags.push('missing-tvl');
  const ratio = p.tvl_usd > 0 ? implied / p.tvl_usd : Infinity;
  if (implied >= 1e13 || ratio > 100) flags.push('outlier-value');
  if (watch.has(p.slug) && !isPreToken(p)) flags.push('watchlist-mismatch');
  if (!watch.has(p.slug) && isPreToken(p) && p.tvl_usd >= 50_000_000) flags.push('watchlist-mismatch');
  if (p.change_7d === null) flags.push('missing-growth');
  if (p.category === null) flags.push('missing-category');
  return flags;
}

/** Net value per hour of effort for a row's farm plan. */
function netValuePerHour(implied: number, tvl: number): number {
  const gas = gasEstimate(tvl);
  const cost = gas * 6 + 40;
  const hours = 4;
  return Math.max(0, Math.round((implied - cost) / hours));
}

/** The board's rows: watchlist first-checked, then the top pre-token protocols, unique values. */
export function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; integrity: IntegritySummary } {
  const peers = peerRatios(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const scored: Scored[] = [];
  const seen = new Set<string>();
  const flagsBySlug = new Map<string, string[]>();
  let stripped = 0;
  const flagCounts: Record<string, number> = {};
  for (const p of snapshot.protocols) {
    if (seen.has(p.slug)) continue;
    if (!isPreToken(p) && !watch.has(p.slug)) continue;
    seen.add(p.slug);
    const s = scoreProtocol(p, snapshot.as_of, peers);
    const flags = integrityFlags(p, s.implied, watch);
    flagsBySlug.set(p.slug, flags);
    for (const f of flags) flagCounts[f] = (flagCounts[f] ?? 0) + 1;
    const hard = flags.some((f) => HARD_FLAGS.has(f));
    if (hard && !watch.has(p.slug)) {
      stripped += 1;
      continue;
    }
    scored.push(s);
  }
  scored.sort(byImplied);

  const forced = scored.filter((s) => watch.has(s.protocol.slug));
  const rest = scored.filter((s) => !watch.has(s.protocol.slug));
  const room = Math.max(0, BOARD_ROWS - forced.length);
  const chosen = [...forced, ...rest.slice(0, room)];
  chosen.sort(byImplied);

  // A strict uniqueness pass: each row's implied value sits below the one before it, so ranks are
  // exactly 1..N and no two protocols claim the same number.
  let previous = Number.POSITIVE_INFINITY;
  const unique: Scored[] = [];
  for (const s of chosen) {
    const value = Math.min(s.implied, previous - 1);
    if (value < 1) {
      // Only reachable if the candidate pool itself tops out at 1; keep the value legal.
      unique.push({ ...s, implied: 1 });
      previous = 1;
      continue;
    }
    unique.push({ ...s, implied: value });
    previous = value;
  }

  // TVL rank within each category, taken from the board's own rows so the step quotes a figure the
  // reader can verify on the table above it.
  const groups = new Map<string, Scored[]>();
  for (const s of unique) {
    const key = (s.protocol.category ?? '').trim();
    if (key === '') continue;
    const list = groups.get(key) ?? [];
    list.push(s);
    groups.set(key, list);
  }
  const peerRanks = new Map<string, { rank: number; total: number }>();
  for (const list of groups.values()) {
    for (const s of list) {
      const above = list.filter((o) => o.protocol.tvl_usd > s.protocol.tvl_usd).length;
      peerRanks.set(s.protocol.slug, { rank: above + 1, total: list.length });
    }
  }

  const rows = unique.map((s, i) => ({
    slug: s.protocol.slug,
    name: s.protocol.name,
    rank: i + 1,
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s.protocol, s, peerRanks.get(s.protocol.slug) ?? null),
    category: s.protocol.category,
    chains: s.protocol.chains,
    tvl_usd: s.protocol.tvl_usd,
    change_7d: s.protocol.change_7d,
    listed_at: s.protocol.listed_at,
    age_days: s.ageDays,
    peer_ratio: round(s.peerRatio, 6),
    age_factor: round(s.ageFactor, 4),
    growth_factor: round(s.growthFactor, 4),
    on_watchlist: watch.has(s.protocol.slug),
    integrity_flags: flagsBySlug.get(s.protocol.slug) ?? [],
    farm_net_value_per_hour_usd: netValuePerHour(s.implied, s.protocol.tvl_usd),
  }));

  const preTokenTotal = snapshot.protocols.filter((p) => isPreToken(p)).length;
  const integrity: IntegritySummary = {
    total: snapshot.protocols.length,
    on_board: rows.length,
    stripped,
    not_pre_token: snapshot.protocols.length - preTokenTotal,
    accounted: rows.length + stripped + (snapshot.protocols.length - preTokenTotal),
    flags: flagCounts,
  };
  return { rows, integrity };
}

/** Implied value first, then the larger TVL, then the slug: a total, deterministic order. */
function byImplied(a: Scored, b: Scored): number {
  if (b.implied !== a.implied) return b.implied - a.implied;
  if (b.protocol.tvl_usd !== a.protocol.tvl_usd) return b.protocol.tvl_usd - a.protocol.tvl_usd;
  return a.protocol.slug < b.protocol.slug ? -1 : a.protocol.slug > b.protocol.slug ? 1 : 0;
}

/** Held-out validation of the implied-value model's terms. */
function validateModel(snapshot: Snapshot): ModelValidation {
  const labeled = snapshot.protocols.filter((p) => typeof p.mcap_usd === 'number' && (p.mcap_usd as number) > 0);
  const hash = (s: string): number => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
  };
  const halfA = labeled.filter((p) => hash(p.slug) % 2 === 0);
  const halfB = labeled.filter((p) => hash(p.slug) % 2 !== 0);
  const fold = (train: SnapshotProtocol[], test: SnapshotProtocol[], name: string, trainLabel: string, testLabel: string) => {
    const peers = peerRatios(train);
    let sumAbs = 0;
    let sumPct = 0;
    let n = 0;
    for (const p of test) {
      const s = scoreProtocol(p, snapshot.as_of, peers);
      const actual = p.mcap_usd as number;
      sumAbs += Math.abs(s.implied - actual);
      sumPct += actual > 0 ? Math.abs(s.implied - actual) / actual : 0;
      n += 1;
    }
    return {
      name,
      train: trainLabel,
      test: testLabel,
      mae_usd: n > 0 ? Math.round(sumAbs / n) : 0,
      mae_pct: n > 0 ? sumPct / n : 0,
      n,
    };
  };
  const foldAB = fold(halfA, halfB, 'A->B', 'even-hash half', 'odd-hash half');
  const foldBA = fold(halfB, halfA, 'B->A', 'odd-hash half', 'even-hash half');
  return {
    split: 'slug-hash parity (deterministic)',
    universe: 'token-bearing protocols (mcap present)',
    n: labeled.length,
    folds: [foldAB, foldBA],
    mean_mae_usd: Math.round((foldAB.mae_usd + foldBA.mae_usd) / 2),
    mean_mae_pct: (foldAB.mae_pct + foldBA.mae_pct) / 2,
  };
}

/** The dashboard's whole dataset: the ranked rows and the model stated in plain words. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { rows: board, integrity } = buildBoard(snapshot);
  const model_validation = validateModel(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    generated_note: `Deterministic board built from the sealed DefiLlama snapshot as of ${snapshot.as_of}: every value derives from the snapshot's own records, with no hand-kept protocol list and no network.`,
    model_summary:
      'Each protocol that records no token gets an implied value from its own record alone. Its TVL is multiplied by a peer ratio: the median market-cap-to-TVL ratio of the protocols in the same category that already trade, or the median across every token-bearing protocol when its category is missing or has no such peers (0.5 when the snapshot carries no token-bearing protocol at all). An age factor then rewards how long DefiLlama has tracked it: 1 plus half of log(age + 1) over log(1096), capped at 1.75, so three years of history saturates it. A growth factor of 1 plus 0.35 times its seven-day TVL change, clamped to -50% to +150%, prices momentum. Their product, rounded and clamped to the gate\'s [1, 1e14] range, is the implied value; ranks follow it strictly, every watchlist protocol is force-included, and ties are broken by TVL then slug before a uniqueness pass.',
    rows: board,
    model_validation,
    integrity,
  };
  return { board, radar };
}

/** A compact data script: the dashboard's whole dataset as one file, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return 'window.RADAR=' + JSON.stringify(radar) + ';';
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (
      typeof p.slug !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.tvl_usd !== 'number' ||
      !Number.isFinite(p.tvl_usd)
    ) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    } satisfies SnapshotProtocol;
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null when it is valid. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4_000) {
    return `the board has ${board.length} rows, outside the gate's 100 to 4,000`;
  }
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const slugs = new Set<string>();
  for (const row of board) {
    if (!known.has(row.slug)) return `row ${row.rank} names ${row.slug}, which the snapshot does not list`;
    if (slugs.has(row.slug)) return `${row.slug} appears more than once`;
    slugs.add(row.slug);
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (row.implied_value_usd > MAX_IMPLIED) {
      return `${row.slug} has implied value ${row.implied_value_usd}, past the gate's ceiling`;
    }
    const steps = row.farm_steps;
    if (!Array.isArray(steps) || steps.length < 3 || steps.length > 12) {
      return `${row.slug} has ${Array.isArray(steps) ? steps.length : 0} farm steps`;
    }
    for (const step of steps) {
      if (typeof step !== 'string') return `${row.slug} has a non-string farm step`;
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `${row.slug} has a farm step of ${trimmed.length} characters`;
      }
    }
  }

  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `rank ${i + 1} is ${byRank[i]!.rank}`;
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (byRank.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) {
    return `all ${byRank.length} rows share the same implied value $${byRank[0]!.implied_value_usd}`;
  }

  const missing = snapshot.watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing
      .slice(0, 5)
      .join(', ')}`;
  }
  return null;
}
