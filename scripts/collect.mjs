#!/usr/bin/env node
/*
 Bankr SDK Pad Index: data collector. Independent; not affiliated with Bankr.

 Builds the snapshot the site loads first. The site then refreshes launches, market data and pad status live
 in each visitor's browser. Read-only: it holds no keys and sends no transactions. Node 18+ only, no packages.

   node scripts/collect.mjs [--out public/data]

 Sources (see README.md):
   pads     registry + settings contracts, read through Multicall3        (on-chain)
   history  registry events (registered, paused, signer, metadata, ...)    (on-chain logs)
   tokens   Bankr public API /launches (bankr_v4 launches only)            (api.bankr.bot)
            each one checked on-chain with factory.launcherOf(token)        (on-chain)
            plus factory TokenLaunched logs, to find launches the API lacks (on-chain logs)
   logos    pad metadataUriOf / token metadataUri(), resolved once         (on-chain + IPFS/HTTPS)
   chains   the chain list of the published @bankr/launch-sdk package, so a chain the SDK adds is indexed
            on the next run; its public RPC and explorer come from the viem chain the SDK names (npm, read as text)
 Each run is incremental: state.json keeps the last scanned block per chain, and resolved logos are reused.
*/
import { writeFileSync, readFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const OUT = resolve(opt("--out", join(HERE, "..", "public", "data")));
mkdirSync(join(OUT, "logos"), { recursive: true });
const T0 = Date.now();

const REGISTRY = "0x893Bfef8dD523e9cf28f91498eE305Cbeb37ac80";
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const API = "https://api.bankr.bot";
const IPFS = ["https://ipfs.filebase.io/ipfs/", "https://gateway.pinata.cloud/ipfs/"]; // ipfs.io and dweb.link now answer 429 "service worker gateway only"

// Contract addresses from https://docs.bankr.bot/token-launching/launch-sdk/chains
const CHAINS = {
  base: {
    label: "Base", id: 8453, api: "base", native: "ETH", quoteLabel: "WETH", explorer: "https://basescan.org", dex: "base",
    factory: "0x8cde4edb9a51909eef93f102f5ce1b950769792e", weth: "0x4200000000000000000000000000000000000006",
    usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", start: 57978725,
    rpc: ["https://base-rpc.publicnode.com", "https://mainnet.base.org"],
    logs: ["https://base.gateway.tenderly.co", "https://mainnet.base.org"], span: 10000,
  },
  robinhood: {
    label: "Robinhood Chain", id: 4663, api: "robinhood", native: "ETH", quoteLabel: "WETH", explorer: "https://robinhoodchain.blockscout.com", dex: null,
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", start: 118608627,
    rpc: ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"],
    logs: ["https://rpc.mainnet.chain.robinhood.com"], span: 100000,
  },
  arbitrum: {
    label: "Arbitrum", id: 42161, api: "arbitrum", native: "ETH", quoteLabel: "WETH", explorer: "https://arbiscan.io", dex: "arbitrum",
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", start: 525760895,
    rpc: ["https://arbitrum-one-rpc.publicnode.com", "https://arb1.arbitrum.io/rpc"],
    logs: ["https://arb1.arbitrum.io/rpc"], span: 100000,
  },
  arc: {
    label: "Arc", id: 5042, api: "arc", native: "USDC", quoteLabel: "USDC", explorer: "https://explorer.arc.io", dex: null,
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0x3600000000000000000000000000000000000000",
    rpc: ["https://rpc.mainnet.arc.io", "https://rpc.blockdaemon.mainnet.arc.io", "https://rpc.drpc.mainnet.arc.io"],
    logs: ["https://rpc.mainnet.arc.io", "https://rpc.blockdaemon.mainnet.arc.io"], span: 10000,
  },
  ethereum: {
    label: "Ethereum", id: 1, api: "ethereum", native: "ETH", quoteLabel: "WETH", explorer: "https://etherscan.io", dex: "ethereum",
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    rpc: ["https://ethereum-rpc.publicnode.com"], logs: ["https://ethereum-rpc.publicnode.com"], span: 5000,
  },
  bsc: {
    label: "BNB Chain", id: 56, api: "bnb", native: "BNB", quoteLabel: "WBNB", explorer: "https://bscscan.com", dex: "bsc",
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
    usdc: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", start: 134621840,
    rpc: ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org"],
    logs: ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org"], span: 2000, maxChunks: 250, // public BNB RPCs are slow for logs: catch up over several runs
  },
  ink: {
    label: "Ink", id: 57073, api: "ink", native: "ETH", quoteLabel: "WETH", explorer: "https://explorer.inkonchain.com", dex: "ink",
    factory: "0x2F2FDedE5b61D9B624462FB9e138913fD2620427", weth: "0x4200000000000000000000000000000000000006",
    usdc: "0x2D270e6886d130D724215A266106e6832161EAEd", start: 64842043, // block the registry was deployed on Ink
    rpc: ["https://rpc-gel.inkonchain.com", "https://rpc-qnd.inkonchain.com"],
    logs: ["https://rpc-qnd.inkonchain.com"], span: 10000, // rpc-gel allows only 1,000 blocks per eth_getLogs
  },
};
// Pads known (from failed launches) to reject a dev buy: NotAllowedByLaunchpad(1). The only hand-kept field.
const NO_DEV_BUY = { base: [10, 15, 23], robinhood: [8] };
// Kept by hand: pads that publish no metadata on-chain, but whose site is proven by a public source (shown with that source).
const KNOWN = {
  base: {
    11: { level: "verified", name: "Basemint", website: "https://basemint.trade", social: { x: "https://x.com/basemintlaunch" }, source: "api.bankr.bot/basemint/config returns launchpadId 11 on Base, and the coins listed on basemint.trade are pad #11 launches" },
    20: { level: "verified", name: "BINGO", website: "https://www.bingopad.lol", source: "bingopad.lol's app code sets chainId 8453, launchpadId 20" },
    14: { level: "verified", name: "crwn.fun", website: "https://crwn.fun", source: "the pad's own metadata URI is ipfs://pelican-v1-staging; pelican.fun redirects to crwn.fun, which lists pelican.fun as its former name and launches with USDC on Bankr, like this USDC-only pad" },
    13: { level: "verified", name: "haj", website: "https://www.haj.trading", source: "this pad needs the operator's signer for every launch, and its launch's metadata is served from haj.trading/launch/…" },
    10: { level: "likely", name: "AgentReel (SWARM)", source: "descriptions of tokens launched here say they were launched on the AgentReel launchpad (SWARM); no website found" },
    2: { level: "seen", seen: ["offsets.fun"], source: "3 of the 14 launches have metadata from offsets.fun; this pad is open, so other apps can use it too" },
    9: { level: "verified", name: "OK, PUMP", website: "https://bankr.bot/u/0x502d4e2e83936c4b755913562ac466951f65680a/apps/ok-pump", logo: "https://pbs.twimg.com/media/HYkYcq6W8AEfQ76.jpg", source: "the OK, PUMP app's public source on Bankr (api.bankr.bot/public/apps/…/ok-pump) says \"Launchpad OK, PUMP (Launchpad ID: 9)\"; an autonomous meme launchpad for OK Computer robot vaults" },
    5: { level: "likely", name: "Proof of Dev", website: "https://www.proofofdev.xyz", source: "the pad's operator launched its own POD and PODT tokens here, and other launches here have metadata from proofofdev.xyz" },
    6: { level: "verified", name: "Dinn", website: "https://dinnlabs.com", source: "the pad's operator itself launched tokens here with metadata served by dinnlabs.com" },
    15: { level: "seen", seen: [], note: "Looks like a test pad: the operator's own launches here are named Mock Launch, Mock Meta and Pause Probe, described as probes on a test launchpad.", source: "metadata of the operator's own launches on this pad" },
    21: { level: "seen", seen: [], note: "Looks like a test pad: the operator's only launches here use the metadata ipfs://wishlist-test-coin.", source: "the operator's own launches on this pad" },
    7: { level: "seen", seen: ["bunnyos.ai"], note: "BunnyOS (bunnyos.ai) launched 3 test tokens here (TESTBOY, TESTDONO, BGRL) from its server wallet 0x3c0a…d10c, but the pad's operator is a different wallet, so it is not BunnyOS's own pad.", source: "token metadata served by bunnyos.ai/api/launch/metadata and the Bankr API's launcher field" },
  },
  robinhood: {
    8: { level: "likely", name: "AgentReel (SWARM)", source: "same operator and payee as Base pad #10, whose launches say they were launched on the AgentReel launchpad" },
    1: { level: "seen", seen: ["offsets.fun"], source: "same operator and payee as Base pad #2, where some launches come from offsets.fun" },
  },
};
const REFRESH_SITES = !!process.env.REFRESH_SITES; // re-read every pad website, social links and logo (daily)
const META_VERSION = 6; // bump to re-read every pad's metadata after a parsing change
const KNOBS = { 0: "steady", 1: "start", 2: "decay", 4: "holders", 5: "autoLp", 6: "buyback", 7: "vest", 18: "mcap", 19: "metaBytes" };

// Selectors and topics (keccak of the signatures, precomputed).
const SEL = {
  launchpadCount: "0xcbcab787", getLaunchpad: "0x06d07125", metadataUriOf: "0x88553fcb", settings: "0xe06174e4",
  knobOf: "0x49501eaa", payeesOf: "0x4c5db748", isQuoteAllowed: "0xe61bacc8", name: "0x06fdde03", symbol: "0x95d89b41",
  metadataUri: "0x77a4d559", launcherOf: "0xb376ff36", aggregate3: "0x82ad56cb",
};
const TOPIC = {
  "0xdeee67612e926c9a195e5a3c0bbf361b37c223e998db4bed9ac5e7a0ed7f0d0c": "launch",
  "0x120eb13fc27ded771e4114295d6c2aeeaa8796a5e22dd9f6faff463f03a3ee52": "registered",
  "0xc6a37193cd3c71824818c19babcb1bf6d5394151e6e7eb33101b2d82b204ee21": "paused",
  "0xf147f481eb92336d5831ff1646780d0d95c92f768324f3baf6707ddc2baf9bf9": "signer",
  "0xc8c5597f67d88ae30866dac2ce4b715ecc1d76345d158a01712736908750bd5a": "metadata",
  "0x8eb5f5977f2269e802ce2fa5c55011db414c7e4fe4867535d35051f9186edbb5": "verified",
  "0x780b32311a4460e5991aea032c36e065fa2089828efc537f823cccd2304ce139": "operator",
  "0xa780f5e7da9c0b80ffef5440d7727945c8e5a7e60f52eb5a1ad6f774c569611e": "vanity",
  "0x3fea163bcc3bcea0ffa264bc69066b141015b3874e96056b0141beee2cc16e4a": "vanity",
};

// ── encoding helpers ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => "0x" + n.toString(16);
const w32 = (v) => (typeof v === "bigint" || typeof v === "number" ? BigInt(v).toString(16) : String(v).replace(/^0x/, "").toLowerCase()).padStart(64, "0");
const words = (h) => (h || "0x").replace(/^0x/, "").match(/.{64}/g) || [];
const addrW = (w) => "0x" + w.slice(24);
const num = (w) => Number(BigInt("0x" + w));
const ZERO = /^0x0{40}$/i;
const lc = (a) => (a || "").toLowerCase();
function str(h, at = 0) { // ABI-encoded string whose offset is at word `at`
  const b = (h || "0x").replace(/^0x/, "");
  const off = num(b.slice(at * 64, at * 64 + 64)) * 2;
  const len = num(b.slice(off, off + 64)) * 2;
  return Buffer.from(b.slice(off + 64, off + 64 + len), "hex").toString("utf8");
}
function encAggregate3(calls) {
  const parts = calls.map((c) => {
    const d = c.data.replace(/^0x/, ""); const len = d.length / 2;
    return w32(c.to) + w32(1) + w32(0x60) + w32(len) + d.padEnd(Math.ceil(len / 32) * 64, "0");
  });
  let off = calls.length * 32; const heads = [];
  for (const p of parts) { heads.push(w32(off)); off += p.length / 2; }
  return SEL.aggregate3 + w32(0x20) + w32(calls.length) + heads.join("") + parts.join("");
}
function decAggregate3(h) {
  const b = h.replace(/^0x/, ""); const base = num(b.slice(0, 64)) * 2; const n = num(b.slice(base, base + 64));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = base + 64 + num(b.slice(base + 64 + i * 64, base + 128 + i * 64)) * 2;
    const ok = num(b.slice(t, t + 64)) === 1; const bo = t + num(b.slice(t + 64, t + 128)) * 2; const len = num(b.slice(bo, bo + 64)) * 2;
    out.push(ok ? "0x" + b.slice(bo + 64, bo + 64 + len) : null);
  }
  return out;
}

// ── network ──
async function post(url, body, ms = 30000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { method: "POST", signal: c.signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const txt = await r.text();
    try { return JSON.parse(txt); } catch { throw new Error(`${r.status} ${txt.slice(0, 80)}`); }
  } finally { clearTimeout(t); }
}
async function rpc(urls, method, params, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) for (const u of urls) {
    try { const j = await post(u, { jsonrpc: "2.0", id: 1, method, params }); if (j.error) throw new Error(JSON.stringify(j.error).slice(0, 160)); return j.result; }
    catch (e) { last = e; await sleep(400 * (i + 1)); }
  }
  throw last;
}
async function multicall(urls, calls, size = 120) {
  const out = [];
  for (let i = 0; i < calls.length; i += size) {
    const chunk = calls.slice(i, i + size);
    const r = await rpc(urls, "eth_call", [{ to: MULTICALL, data: encAggregate3(chunk) }, "latest"]);
    out.push(...decAggregate3(r));
  }
  return out;
}
async function get(url, ms = 10000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { signal: c.signal, headers: { "user-agent": "bankr-sdk-pad-index/1.0" }, redirect: "follow" }); } finally { clearTimeout(t); }
}
const ipfsUrls = (u) => { const p = u.replace(/^ipfs:\/\/(ipfs\/)?/, ""); return IPFS.map((g) => g + p); };
async function fetchAny(u, ms) {
  for (const x of /^ipfs:/.test(u) ? ipfsUrls(u) : [u]) { try { const r = await get(x, ms); if (r.ok) return r; } catch {} }
  return null;
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); }

// ── metadata ──
const parseDataJson = (u) => {
  const m = u.match(/^data:application\/json(;base64)?(?:;[^,]*)?,(.*)$/s); if (!m) return null;
  const raw = m[1] ? Buffer.from(m[2], "base64").toString("utf8") : (() => { try { return decodeURIComponent(m[2]); } catch { return m[2]; } })();
  return JSON.parse(raw);
};
const absUrl = (u, base) => { try { return new URL(u, base).href; } catch { return null; } };
// A pad's metadataUriOf: a JSON URL, a data: URI with JSON, or simply the pad's website (HTML).
async function padMeta(uri) {
  if (!uri) return null;
  let j = null, kind = "none";
  try {
    j = parseDataJson(uri); if (j) kind = "data-uri json";
    else if (/^(https?|ipfs):/.test(uri)) {
      const r = await fetchAny(uri, 12000); if (!r) return { kind: "unreachable" };
      const txt = await r.text();
      try { j = JSON.parse(txt); kind = "json"; } catch {
        kind = "website";
        const tag = (re) => (txt.match(re) || [])[1];
        j = {
          name: (tag(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i) || tag(/<title[^>]*>([^<]{1,80})<\/title>/i) || "").trim() || null,
          description: tag(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i) || tag(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i),
          image: absUrl(tag(/<link[^>]+rel=["'](?:apple-touch-icon|icon|shortcut icon)["'][^>]+href=["']([^"']+)/i) || tag(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || "/favicon.ico", r.url),
          website: r.url || uri,
        };
      }
    } else kind = uri.split(":")[0] + " uri";
  } catch { return { kind: "unreadable" }; }
  if (!j) return { kind };
  const social = {};
  for (const k of ["twitter", "x", "telegram", "discord", "github", "farcaster"]) if (typeof j[k] === "string" && /^https?:/.test(j[k])) social[k] = j[k];
  if (j.links && typeof j.links === "object") for (const [k, v] of Object.entries(j.links)) if (typeof v === "string" && /^https?:/.test(v)) social[k] = v;
  const website = j.website || j.external_url || j.url || (kind === "website" ? uri : null) || (/^https:\/\//.test(uri) ? new URL(uri).origin : null); // a JSON hosted on the pad's own domain
  let image = j.image || j.logo || j.icon || null;
  // An app hosted on bankr.bot (bankr.bot/u/<wallet>/apps/<slug>) carries Bankr's page title: name it after the app instead.
  const app = /^https?:\/\/(www\.)?bankr\.bot\/u\/[^/]+\/apps\/([^/?#]+)/i.exec(website || uri || "");
  if (app && (!j.name || /^bankr$/i.test(String(j.name).trim()))) { j.name = app[2].split(/[-_]/).map((w) => w.toUpperCase() === "OK" ? "OK" : w[0].toUpperCase() + w.slice(1)).join(" "); kind = "bankr.bot app page"; if (kind === "bankr.bot app page" && /bankr\.bot/i.test(String(image || ""))) image = null; } // Bankr's own icon is not the app's logo
  if (!image && website && kind !== "website" && kind !== "bankr.bot app page") image = await siteIcon(website);
  return {
    kind, name: typeof j.name === "string" ? j.name.slice(0, 60) : null,
    description: typeof j.description === "string" ? j.description.slice(0, 400) : null,
    website: website && /^https?:/.test(website) ? website : null, social,
    image: typeof image === "string" ? (image.startsWith("data:") || image.startsWith("ipfs:") ? image : absUrl(image, /^https?:/.test(uri) ? uri : website || undefined)) : null,
  };
}
// The icon a website declares (apple-touch-icon, icon, og:image), or its /favicon.ico.
async function siteIcon(site) {
  try {
    const r = await fetchAny(site, 10000); if (!r) return null;
    const txt = await r.text(); const tag = (re) => (txt.match(re) || [])[1];
    return absUrl(tag(/<link[^>]+rel=["'](?:apple-touch-icon|icon|shortcut icon)["'][^>]+href=["']([^"']+)/i) || tag(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["'](?:apple-touch-icon|icon|shortcut icon)["']/i) || tag(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || "/favicon.ico", r.url || site);
  } catch { return null; }
}
// Official social accounts linked from a pad's website: the first profile link of each kind (share and intent links skipped).
async function siteSocials(site) {
  const out = {};
  try {
    const r = await fetchAny(site, 10000); if (!r) return out;
    const html = (await r.text()).slice(0, 600000);
    const pick = (name, re, fmt) => { if (out[name]) return; for (const m of html.matchAll(re)) { const h = m[1]; if (/^(intent|share|home|i|search|hashtag|login|signup|explore|settings|privacy|tos|bankrbot|base|coinbase|uniswap|yourcoin|yourtoken|yourhandle|yourname|username|example|handle|project)$/i.test(h)) continue; out[name] = fmt(h); return; } };
    pick("x", /https?:\/\/(?:www\.)?(?:x|twitter)\.com\/(?!intent|share|home\b)([A-Za-z0-9_]{1,15})(?=["'\/?#\s<])/gi, (h) => "https://x.com/" + h);
    pick("telegram", /https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z0-9_+]{3,40})(?=["'\/?#\s<])/gi, (h) => "https://t.me/" + h);
    pick("discord", /https?:\/\/(?:discord\.gg|discord\.com\/invite)\/([A-Za-z0-9-]{2,40})(?=["'\/?#\s<])/gi, (h) => "https://discord.gg/" + h);
    pick("farcaster", /https?:\/\/(?:warpcast\.com|farcaster\.xyz)\/(?!~)([A-Za-z0-9_.-]{2,40})(?=["'\/?#\s<])/gi, (h) => "https://farcaster.xyz/" + h);
    pick("github", /https?:\/\/github\.com\/([A-Za-z0-9-]{2,40})(?=["'\/?#\s<])/gi, (h) => "https://github.com/" + h);
  } catch {}
  return out;
}
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "image/gif": "gif", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico" };
// Pad logos show at most 48 px (and as a faint card background), so a big PNG or JPEG is cut to 256 px WebP with
// cwebp. On the GitHub runner cwebp is installed the first time it is needed; without it the file is kept as is.
const LOGO_MAX = 256, LOGO_SHRINK_OVER = 12000;
let cwebp;
function hasCwebp() {
  if (cwebp !== undefined) return cwebp;
  const ok = () => { try { execFileSync("cwebp", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } };
  cwebp = ok();
  if (!cwebp && process.platform === "linux" && process.env.GITHUB_ACTIONS) {
    try { execFileSync("sudo", ["apt-get", "install", "-y", "-qq", "webp"], { stdio: "ignore", timeout: 120000 }); } catch { try { execFileSync("sudo", ["apt-get", "update", "-qq"], { stdio: "ignore", timeout: 120000 }); execFileSync("sudo", ["apt-get", "install", "-y", "-qq", "webp"], { stdio: "ignore", timeout: 120000 }); } catch {} }
    cwebp = ok();
  }
  return cwebp;
}
function imgWidth(buf, ext) {
  if (ext === "png" && buf.length > 24) return buf.readUInt32BE(16);
  if (ext === "jpg" || ext === "jpeg") { for (let i = 2; i + 9 < buf.length;) { if (buf[i] !== 0xff) return 0; const m = buf[i + 1], len = buf.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return buf.readUInt16BE(i + 7); i += 2 + len; } }
  return 0;
}
function shrink(buf, ext) {
  if (!["png", "jpg", "jpeg", "webp"].includes(ext) || buf.length <= LOGO_SHRINK_OVER || !hasCwebp()) return null;
  const a = join(tmpdir(), `logo-${process.pid}.${ext}`), b = a + ".webp";
  try {
    writeFileSync(a, buf); const w = imgWidth(buf, ext);
    execFileSync("cwebp", ["-quiet", "-q", "82", "-alpha_q", "90", "-m", "6", ...(w > LOGO_MAX ? ["-resize", String(LOGO_MAX), "0"] : []), a, "-o", b], { stdio: "ignore", timeout: 60000 });
    const out = readFileSync(b); return out.length > 40 && out.length < buf.length ? out : null;
  } catch { return null; } finally { for (const x of [a, b]) try { unlinkSync(x); } catch {} }
}
async function saveLogo(image, name) {
  if (!image) return null;
  try {
    let buf, type;
    const d = image.match(/^data:([^;,]+)(;base64)?,(.*)$/s);
    if (d) { type = d[1]; buf = d[2] ? Buffer.from(d[3], "base64") : Buffer.from(decodeURIComponent(d[3])); }
    else { const r = await fetchAny(image, 12000); if (!r) return null; type = (r.headers.get("content-type") || "").split(";")[0].trim(); buf = Buffer.from(await r.arrayBuffer()); }
    const ext = EXT[type] || (image.split("?")[0].match(/\.(png|jpe?g|webp|svg|gif|ico)$/i) || [])[1]?.toLowerCase();
    if (!ext || buf.length < 40) return null;
    const small = shrink(buf, ext === "jpeg" ? "jpg" : ext);
    if (small) { const f = `${name}.webp`; writeFileSync(join(OUT, "logos", f), small); return "logos/" + f; }
    if (buf.length > 250000) return /^https:\/\//.test(image) ? image : null; // too big to copy: the page loads it from the pad's own site
    if (ext === "svg" && /<script|\son\w+\s*=|javascript:/i.test(buf.toString("utf8"))) return null; // never serve active SVG
    const f = `${name}.${ext === "jpeg" ? "jpg" : ext}`; writeFileSync(join(OUT, "logos", f), buf); return "logos/" + f;
  } catch { return null; }
}
// Token logo from its metadataUri(): kept as a small data: image, an ipfs:// or https:// URL; "" when none.
// A data: image too big to inline is written to tlogos/<token>.<ext> (served by the CDN) instead.
function bigDataImage(im, token) {
  const d = im.match(/^data:(image\/[a-z+.-]+)(;base64)?,(.*)$/is); if (!d) return "";
  const ext = EXT[d[1].toLowerCase()]; if (!ext) return "";
  let buf; try { buf = d[2] ? Buffer.from(d[3], "base64") : Buffer.from(decodeURIComponent(d[3])); } catch { return ""; }
  if (buf.length > 150000 || buf.length < 40) return "";
  if (ext === "svg" && /<script|\son\w+\s*=|javascript:/i.test(buf.toString("utf8"))) return "";
  mkdirSync(join(OUT, "tlogos"), { recursive: true });
  const f = `tlogos/${token.toLowerCase()}.${ext}`; writeFileSync(join(OUT, f), buf); return f;
}
async function tokenImage(uri, token) {
  if (!uri) return "";
  try {
    if (/^data:image\//.test(uri)) return uri.length <= 6000 ? uri : bigDataImage(uri, token);
    let j = parseDataJson(uri);
    if (!j && /^(ipfs|https?):/.test(uri)) {
      const r = await fetchAny(uri, 8000); if (!r) return null; // null = try again next run
      const ct = r.headers.get("content-type") || "";
      if (ct.startsWith("image/")) return uri;
      j = JSON.parse(await r.text());
    }
    const im = j && (j.image || j.logo || j.icon);
    if (typeof im !== "string") return "";
    if (/^data:image\//.test(im)) return im.length <= 6000 ? im : bigDataImage(im, token);
    return /^(ipfs|https):/.test(im) ? im.slice(0, 300) : "";
  } catch { return ""; }
}

// ── state ──
const readJson = (f, d) => { try { return JSON.parse(readFileSync(join(OUT, f), "utf8")); } catch { return d; } };
const state = readJson("state.json", { chains: {} });
const prevPads = readJson("pads.json", null);

// ── chains from the published SDK ──
// The SDK's dist/chains/index.js (CHAINS) and dist/addresses.js (BANKR_V4_LAUNCH_ADDRESSES: a chain is live once it has
// a record there) are read as text and never run. A chain listed there and not above is added with what the SDK and
// viem say about it; a chain listed above keeps its own settings, and only a different factory is taken from the SDK.
// If the package cannot be read or parsed, the chains above are used as they are.
const SDK_PKG = "@bankr/launch-sdk";
const litBlock = (src, start) => { // the object literal that opens at src[start] ("{"), up to its matching "}"
  let d = 0; for (let i = start; i < src.length; i++) { if (src[i] === "{") d++; else if (src[i] === "}" && !--d) return src.slice(start, i + 1); }
  return null;
};
const entries = (src, marker) => { // top-level "key: wrapper({ ... })" entries of the object after marker
  const at = src.indexOf(marker); if (at < 0) return null;
  const body = litBlock(src, src.indexOf("{", at + marker.length - 1)); if (!body) return null;
  const outE = {}; const re = /\n {4}([a-z][a-z0-9]*): [A-Za-z.]+\(\{/g; let m;
  while ((m = re.exec(body))) { const b = litBlock(body, m.index + m[0].length - 1); if (b) outE[m[1]] = b; }
  return outE;
};
const field = (b, k) => { const m = new RegExp(`\\b${k}: ("([^"]*)"|[0-9_]+n?|[A-Za-z_]+)`).exec(b); return m ? (m[2] ?? m[1]) : null; };
const getOk = async (u, ms) => { const r = await get(u, ms); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r; };
const int = (v) => (v == null ? null : Number(String(v).replace(/_/g, "").replace(/n$/, "")) || null);
async function sdkChains() {
  const meta = await (await getOk(`https://registry.npmjs.org/${SDK_PKG}/latest`, 15000)).json();
  const cdn = `https://cdn.jsdelivr.net/npm/${SDK_PKG}@${meta.version}/dist/`;
  const [cSrc, aSrc] = await Promise.all(["chains/index.js", "addresses.js"].map(async (p) => (await getOk(cdn + p, 20000)).text()));
  const chains = entries(cSrc, "export const CHAINS = Object.freeze({"), addrs = entries(aSrc, "export const BANKR_V4_LAUNCH_ADDRESSES = Object.freeze({");
  if (!chains || !addrs) throw new Error("layout changed");
  const viemName = {}; for (const m of cSrc.matchAll(/\b([A-Za-z0-9]+) as (viem[A-Za-z0-9]+)\b/g)) viemName[m[2]] = m[1];
  const list = [];
  for (const [name, b] of Object.entries(chains)) {
    const a = addrs[name]; if (!a) continue; // not live yet
    const quotes = {}; const qb = /quotes: \{/.exec(b); const qs = qb ? litBlock(b, qb.index + qb[0].length - 1) : "";
    for (const m of qs.matchAll(/\b([A-Za-z0-9.]+): \{\s*address: "(0x[0-9a-fA-F]{40})",\s*decimals: (\d+)/g)) quotes[m[1]] = { address: m[2], decimals: +m[3] };
    list.push({ name, id: int(field(b, "chainId")), viem: viemName[field(b, "viemChain")] || null, gas: field(b, "gasToken"), quotes, def: field(b, "defaultQuote"),
      logRange: int(field(b, "maxLogRange")), factory: field(a, "factory"), block: int(field(a, "blockNumber")) });
  }
  if (!list.length) throw new Error("no live chain found");
  return { version: meta.version, list };
}
// A chain's public RPCs and explorer, from its viem definition (viem 2.x, the SDK's peer dependency).
async function viemChain(name) {
  const idx = await (await getOk("https://cdn.jsdelivr.net/npm/viem@2/_esm/chains/index.js", 20000)).text();
  const file = new RegExp(`export \\{ ${name} \\} from '\\./definitions/([A-Za-z0-9/]+)\\.js'`).exec(idx)?.[1]; if (!file) return null;
  const src = await (await getOk(`https://cdn.jsdelivr.net/npm/viem@2/_esm/chains/definitions/${file}.js`, 20000)).text();
  const rpcB = /rpcUrls: \{\s*default: \{\s*http: \[([^\]]*)\]/.exec(src)?.[1] || "";
  return { label: /\bname: '([^']+)'/.exec(src)?.[1] || null, rpc: [...rpcB.matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1]),
    explorer: /blockExplorers: \{\s*default: \{[^}]*?url: '(https:\/\/[^']+)'/.exec(src)?.[1] || null };
}
try {
  const sdk = await sdkChains(); const byId = new Map(Object.entries(CHAINS).map(([k, c]) => [c.id, k]));
  console.log(`${SDK_PKG} ${sdk.version}: ${sdk.list.map((c) => c.name).join(", ")}`);
  for (const x of sdk.list) {
    const q = x.quotes[x.def] || Object.values(x.quotes)[0]; const usdc = x.def !== "USDC" ? x.quotes.USDC : null;
    const dec = { weth: q?.decimals ?? 18, usdc: usdc?.decimals ?? 6 };
    const known = byId.get(x.id);
    if (known) {
      const c = CHAINS[known]; c.dec ||= dec;
      if (x.factory && lc(x.factory) !== lc(c.factory)) { console.log(`${known}: the SDK names factory ${x.factory}, not ${c.factory}: using the SDK's`); c.factory = x.factory; }
      continue;
    }
    const key = x.name.toLowerCase().replace(/[^a-z]/g, ""); if (!key || CHAINS[key] || !x.id || !x.factory || !q) { console.log(`${x.name}: not added (incomplete in the SDK)`); continue; }
    const v = x.viem ? await viemChain(x.viem).catch(() => null) : null;
    if (!v?.rpc.length) { console.log(`${x.name}: not added (no public RPC in viem's ${x.viem} chain)`); continue; }
    CHAINS[key] = { label: v.label || x.name, id: x.id, api: x.name, native: x.gas || "ETH", quoteLabel: x.def, explorer: v.explorer, dex: null,
      factory: x.factory, weth: q.address, usdc: usdc?.address, dec, start: x.block, rpc: v.rpc, logs: v.rpc, span: Math.min(x.logRange || 1000, 10000), auto: true };
    console.log(`${key}: new chain from the SDK (${CHAINS[key].label}, id ${x.id}), indexed from block ${x.block}`);
  }
} catch (e) { console.log(`${SDK_PKG}: chain list not read (${e.message}); using the chains above`); }
const prevHistory = readJson("history.json", { events: {} });
const FIELDS = ["token", "launcher", "pad", "time", "name", "symbol", "hidden", "mc", "vol", "img", "onchain", "src", "quote", "tick", "supply"];
const loadTokens = (key) => { const f = readJson(`tokens-${key}.json`, null); return f ? f.tokens.map((a) => Object.fromEntries(f.fields.map((k, i) => [k, a[i]]))) : []; };

async function apiLaunches(chain) {
  const all = []; let cursor = null, pages = 0;
  do {
    const u = `${API}/launches?chain=${chain}&visibility=all&limit=100` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    let j = null;
    for (let i = 0; i < 4 && !j; i++) { try { const r = await get(u, 20000); if (r.status === 429) { await sleep(5000); continue; } if (!r.ok) throw new Error(r.status); j = await r.json(); } catch { await sleep(1500); } }
    if (!j) throw new Error("Bankr API unavailable");
    all.push(...j.launches); cursor = j.nextCursor; pages++;
    await sleep(700); // stays far under 120 requests a minute
  } while (cursor && pages < 300);
  return all;
}

async function scanLogs(c, from, head, maxChunks) {
  const addrs = [REGISTRY, c.factory];
  const topics = [Object.keys(TOPIC)];
  const ranges = []; for (let b = from; b <= head && ranges.length < maxChunks; b += c.span) ranges.push([b, Math.min(b + c.span - 1, head)]);
  if (!ranges.length) return { logs: [], to: head, ok: true };
  const got = new Array(ranges.length); let failAt = Infinity;
  const getRange = async (a, z, depth = 0) => {
    try { return await rpc(c.logs, "eth_getLogs", [{ address: addrs, topics, fromBlock: hex(a), toBlock: hex(z) }], 2); }
    catch (e) { if (z - a < 200 || depth > 6) throw e; const m = Math.floor((a + z) / 2); return [...await getRange(a, m, depth + 1), ...await getRange(m + 1, z, depth + 1)]; }
  };
  let idx = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (idx < ranges.length) { const i = idx++; if (i > failAt) return; try { got[i] = await getRange(...ranges[i]); } catch { failAt = Math.min(failAt, i); } }
  }));
  const okUpto = Math.min(failAt, ranges.length) - 1;
  return { logs: got.slice(0, okUpto + 1).flat(), to: okUpto >= 0 ? ranges[okUpto][1] : from - 1, ok: failAt === Infinity && ranges[ranges.length - 1][1] >= head };
}

// settings.payeesOf(id) -> (address[] payees, uint256[] steadySharesWad, (bool,uint16,uint256[]) decay): each payee's share (1e18 = 100%) of the fee left after Bankr's cut.
function decodePayees(hexData) {
  try {
    const w = words(hexData); if (w.length < 4) return [];
    const base = Number(BigInt("0x" + w[0])) / 32; const at = (rel) => base + Number(BigInt("0x" + w[base + rel])) / 32;
    const pa = at(0), sh = at(1); const n = Number(BigInt("0x" + w[pa]));
    return Array.from({ length: n }, (_, i) => ({ address: addrW(w[pa + 1 + i]), share: Number(BigInt("0x" + w[sh + 1 + i]) * 1000000n / 10n ** 18n) / 1e6 }));
  } catch { return []; }
}
const int24 = (w) => { let x = BigInt("0x" + w); if (x >= 2n ** 255n) x -= 2n ** 256n; return Number(x); };
// Quote prices in USD (Coinbase public spot price), used only to show start market caps in dollars.
const PRICES = {};
for (const sym of new Set(["ETH", "BNB", ...Object.values(CHAINS).map((c) => c.native)].filter((x) => x && x !== "USDC"))) { try { PRICES[sym] = Number((await (await get(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`, 10000)).json()).data.amount) || null; } catch {} }
PRICES.USDC = 1;

// ── run ──
const out = { generated: new Date().toISOString(), registry: REGISTRY, multicall: MULTICALL, api: API, prices: PRICES, chains: [] };
const history = { generated: out.generated, events: prevHistory.events || {} };
for (const [key, c] of Object.entries(CHAINS)) {
  const ch = { key, label: c.label, id: c.id, native: c.native, quoteLabel: c.quoteLabel, weth: c.weth, usdc: c.usdc || null, explorer: c.explorer, dex: c.dex, factory: c.factory, rpc: c.rpc[0], logRpc: c.logs[0], api: c.api, dec: c.dec || null, auto: !!c.auto, pads: [] };
  const st = (state.chains[key] ||= {});
  const prevCh = prevPads?.chains.find((x) => x.key === key);
  try {
    const [cnt, set, headHex] = await Promise.all([
      rpc(c.rpc, "eth_call", [{ to: REGISTRY, data: SEL.launchpadCount }, "latest"]).catch(() => "0x"),
      rpc(c.rpc, "eth_call", [{ to: c.factory, data: SEL.settings }, "latest"]).catch(() => "0x"),
      rpc(c.rpc, "eth_blockNumber", []),
    ]);
    const head = Number(BigInt(headHex));
    ch.head = head; ch.count = cnt && cnt !== "0x" ? Number(BigInt(cnt)) : 0;
    ch.settings = set && set.length >= 66 ? addrW(words(set)[0]) : null;
    console.log(`${key}: ${ch.count} pads, head ${head}`);

    // Pads, one multicall.
    if (ch.settings) {
      const ids = Array.from({ length: ch.count + 1 }, (_, i) => i);
      const calls = [];
      for (const id of ids) {
        calls.push({ to: REGISTRY, data: SEL.getLaunchpad + w32(id) }, { to: REGISTRY, data: SEL.metadataUriOf + w32(id) });
        for (const k of Object.keys(KNOBS)) calls.push({ to: ch.settings, data: SEL.knobOf + w32(id) + w32(Number(k)) });
        calls.push({ to: ch.settings, data: SEL.isQuoteAllowed + w32(id) + w32(c.weth) }, { to: ch.settings, data: SEL.isQuoteAllowed + w32(id) + w32(c.usdc || "0x0") });
        calls.push({ to: ch.settings, data: SEL.payeesOf + w32(id) });
      }
      const res = await multicall(c.rpc, calls);
      const per = 2 + Object.keys(KNOBS).length + 3;
      for (const [i, id] of ids.entries()) {
        const r = res.slice(i * per, i * per + per); const w = words(r[0]);
        if (w.length < 7 || /^0+$/.test(w[0])) continue;
        let uri = ""; try { uri = r[1] ? str(r[1]) : ""; } catch {}
        const knobs = {}; Object.values(KNOBS).forEach((n, j) => { const x = words(r[2 + j]); knobs[n] = x.length >= 3 ? x.slice(0, 3).map(num) : null; });
        const q = (j) => { const x = r[2 + Object.keys(KNOBS).length + j]; return !!x && x !== "0x" && BigInt(x) === 1n; };
        const nib = num(w[6]);
        const old = prevCh?.pads.find((p) => p.id === id);
        const pad = {
          id, operator: addrW(w[0]), pendingOperator: ZERO.test(addrW(w[1])) ? null : addrW(w[1]), signer: ZERO.test(addrW(w[2])) ? null : addrW(w[2]),
          paused: num(w[3]) === 1, verified: num(w[4]) === 1, vanity: nib ? num(w[5]).toString(16).padStart(nib, "0") : "",
          uri, knobs, weth: q(0), usdc: c.usdc ? q(1) : false, noDevBuy: (NO_DEV_BUY[key] || []).includes(id),
          payees: decodePayees(r[per - 1]),
        };
        // Metadata and logo: fetched again when the URI changed or the logo is missing, and once a day (REFRESH_SITES,
        // set by the 00 UTC run) so a changed website, social link or logo at the same URI shows within a day.
        if (old && old.uri === uri && old.meta?.v === META_VERSION && (old.logo || !old.meta.image) && !REFRESH_SITES) { pad.meta = old.meta; pad.logo = old.logo; }
        else { pad.meta = await padMeta(uri); if (pad.meta) pad.meta.v = META_VERSION; pad.logo = await saveLogo(pad.meta?.image, `${key}-${id}`); if (pad.meta?.website && /^https?:/.test(pad.meta.website) && !/bankr\.bot/.test(pad.meta.website)) pad.meta.social = { ...(await siteSocials(pad.meta.website)), ...pad.meta.social }; }
        if (pad.logo && !pad.logo.startsWith("logos/") && !/^https:\/\//.test(pad.logo)) pad.logo = null;
        if (old && old.uri === uri) { if (!pad.meta && old.meta) pad.meta = old.meta; if (!pad.logo && old.logo) pad.logo = old.logo; } // a site that is down keeps what it had
        const known = KNOWN[key]?.[id];
        if (known && (!pad.meta?.name || pad.meta.kind === "kept by hand" || pad.meta.kind === "bankr.bot app page")) {
          pad.known = { level: known.level, source: known.source, seen: known.seen || [], note: known.note || null };
          if (known.name) {
            const social = old?.known && old.meta?.kind === "kept by hand" && old.meta.v === META_VERSION && !REFRESH_SITES ? old.meta.social : { ...(known.website && !/bankr\.bot/.test(known.website) ? await siteSocials(known.website) : {}), ...(known.social || {}) };
            pad.meta = { kind: "kept by hand", name: known.name, description: null, website: known.website || null, social, image: null, v: META_VERSION };
            pad.logo = old?.known && old.logo && !REFRESH_SITES ? old.logo : (known.logo ? await saveLogo(known.logo, `${key}-${id}`) : known.website ? await saveLogo(await siteIcon(known.website), `${key}-${id}`) : null) || old?.logo || null;
          }
        }
        if (pad.meta && old?.meta?.social && !Object.keys(pad.meta.social || {}).length && pad.meta.website === old.meta.website) pad.meta.social = old.meta.social; // site down: keep its socials
        ch.pads.push(pad);
      }
    }

    // Logs: registry history + factory launches, from the last scanned block.
    const from = st.logBlock ? st.logBlock + 1 : (c.start ?? Math.max(0, head - c.span * 50));
    const scan = await scanLogs(c, from, head, c.maxChunks || 2500).catch(() => ({ logs: [], to: from - 1, ok: false }));
    // One-off: read the start ticks of launches scanned in earlier runs.
    if (process.env.RESCAN_TICKS && c.start != null && from > c.start) { const back = await scanLogs(c, c.start, from - 1, 5000).catch(() => ({ logs: [] })); scan.logs = back.logs.concat(scan.logs); console.log(`${key}: rescanned ${back.logs.length} older logs for start ticks`); }
    if (scan.to >= from) st.logBlock = scan.to;
    ch.logStart = c.start ?? null; ch.logBlock = st.logBlock ?? null; ch.logsComplete = !!st.logBlock && st.logBlock >= head - c.span * 3 && !!c.start;
    const chainLaunch = new Map();
    const ev = (history.events[key] ||= []);
    const seenEv = new Set(ev.map((e) => e.tx + ":" + e.i));
    const blockTimes = new Map();
    for (const l of scan.logs) {
      const kind = TOPIC[l.topics[0]]; if (!kind) continue;
      const block = Number(BigInt(l.blockNumber));
      if (kind === "launch") {
        if (lc(l.address) !== lc(c.factory)) continue;
        const w = words(l.data);
        chainLaunch.set(lc(addrW(l.topics[1].slice(2))), { token: addrW(l.topics[1].slice(2)), launcher: addrW(l.topics[2].slice(2)), quote: addrW(l.topics[3].slice(2)), pad: num(w[3]), block, tick: int24(w[1]) });
        continue;
      }
      if (lc(l.address) !== lc(REGISTRY)) continue;
      const i = Number(BigInt(l.logIndex)); const k = l.transactionHash + ":" + i;
      if (seenEv.has(k)) continue;
      const w = words(l.data);
      const e = { pad: num(l.topics[1].slice(2)), kind, block, tx: l.transactionHash, i };
      if (kind === "paused" || kind === "verified") e.value = num(w[0]) === 1;
      if (kind === "signer" || kind === "operator") e.value = addrW(w[0]);
      if (kind === "registered") { e.operator = addrW(l.topics[2].slice(2)); e.value = addrW(w[0]); }
      if (kind === "metadata") { try { e.value = str(l.data).slice(0, 200); } catch {} }
      if (kind === "vanity") e.value = num(w[1]) ? num(w[0]).toString(16).padStart(num(w[1]), "0") : "";
      ev.push(e); blockTimes.set(block, null);
    }
    await pool([...blockTimes.keys()], 4, async (b) => { try { blockTimes.set(b, Number(BigInt((await rpc(c.logs.concat(c.rpc), "eth_getBlockByNumber", [hex(b), false])).timestamp))); } catch {} });
    for (const e of ev) if (e.time == null && blockTimes.get(e.block)) e.time = blockTimes.get(e.block);
    ev.sort((a, b) => b.block - a.block || b.i - a.i);
    console.log(`${key}: logs ${from}..${scan.to}${scan.ok ? "" : " (not finished, continues next run)"}, ${chainLaunch.size} launches, ${ev.length} registry events`);

    // Tokens: Bankr API (bankr_v4 = launched through the SDK factory), merged with the previous snapshot.
    const prevTok = new Map(loadTokens(key).map((t) => [lc(t.token), t]));
    let api = null;
    try { api = (await apiLaunches(c.api)).filter((t) => t.provider === "bankr_v4" && t.launchpadId != null); } catch (e) { console.log(`${key}: Bankr API failed (${e.message}); keeping the previous token list`); }
    const toks = new Map();
    for (const a of api || []) {
      const old = prevTok.get(lc(a.tokenAddress));
      toks.set(lc(a.tokenAddress), {
        token: a.tokenAddress, launcher: a.launcher, pad: Number(a.launchpadId), time: Math.floor(Date.parse(a.deployedAt) / 1000) || old?.time || null,
        name: a.name ?? old?.name ?? null, symbol: a.symbol ?? old?.symbol ?? null, hidden: a.hidden ? 1 : 0,
        mc: a.market?.marketCapUsd != null ? Math.round(a.market.marketCapUsd) : null, vol: a.market?.volume24hUsd != null ? Math.round(a.market.volume24hUsd) : null,
        img: old?.img || (typeof a.imageUrl === "string" && /^(https|ipfs):/.test(a.imageUrl) ? a.imageUrl.slice(0, 300) : old?.img ?? null), onchain: old?.onchain ?? 0, src: old?.src === "api+chain" ? "api+chain" : "api", quote: a.quoteAddress, tick: old?.tick ?? null,
      });
    }
    if (!api) for (const [k, t] of prevTok) toks.set(k, t);
    for (const [k, t] of prevTok) if (!toks.has(k) && t.src === "chain") toks.set(k, t); // chain-only launches from earlier runs
    // Launches found on-chain.
    for (const [k, l] of chainLaunch) {
      const t = toks.get(k);
      if (t) { t.src = t.src === "chain" ? "chain" : "api+chain"; t.onchain = 1; if (l.tick != null) t.tick = l.tick; continue; }
      toks.set(k, { token: l.token, launcher: l.launcher, pad: l.pad, quote: l.quote, time: null, hidden: 0, img: null, onchain: 1, src: "chain", name: null, symbol: null, mc: null, vol: null, block: l.block, tick: l.tick });
    }
    // On-chain check (factory.launcherOf) and token metadata, only for tokens not done before.
    if (process.env.REFETCH_EMPTY_IMG) for (const t of toks.values()) if (t.img === "") t.img = null; // one-off: retry logos found empty before
    const todo = [...toks.values()].filter((t) => !t.onchain || t.img == null || !t.name || t.supply == null);
    if (todo.length) {
      const res = await multicall(c.rpc, todo.flatMap((t) => [
        { to: c.factory, data: SEL.launcherOf + w32(t.token) }, { to: t.token, data: SEL.metadataUri },
        { to: t.token, data: SEL.name }, { to: t.token, data: SEL.symbol }, { to: t.token, data: "0x18160ddd" },
      ]), 160).catch((e) => { console.log(`${key}: multicall failed: ${e.message}`); return null; });
      const uris = [];
      if (res) todo.forEach((t, i) => {
        const L = words(res[5 * i])[0]; if (L && !/^0+$/.test(L)) t.onchain = 1;
        try { if (!t.name && res[5 * i + 2]) t.name = str(res[5 * i + 2]); } catch {}
        try { if (!t.symbol && res[5 * i + 3]) t.symbol = str(res[5 * i + 3]); } catch {}
        try { const w = words(res[5 * i + 4])[0]; if (w) t.supply = Math.round(Number(BigInt("0x" + w) / 10n ** 18n)); } catch {}
        if (t.img == null) { let u = ""; try { u = res[5 * i + 1] ? str(res[5 * i + 1]) : ""; } catch {} uris.push([t, u]); }
      });
      await pool(uris.slice(0, 1500), 8, async ([t, u]) => { const im = await tokenImage(u, t.token); if (im !== null) t.img = im; });
    }
    // Start ticks the log scan could not give (chains with slow or limited log RPCs): find the launch block from the
    // launch time by binary search, then read the TokenLaunched event in a small range. At most 25 tokens a run, and each
    // token at most once a day: public RPCs that pruned old logs fail every time, so retrying each run only wastes requests.
    const tried = ((state.chains[key] ||= {}).tickTry ||= {}); const nowS = Math.floor(Date.now() / 1000);
    for (const a of Object.keys(tried)) if (toks.get(a)?.tick != null || !toks.has(a)) delete tried[a];
    const noTick = [...toks.values()].filter((t) => t.tick == null && t.time && nowS - (tried[lc(t.token)] || 0) > 86400).slice(0, 25);
    for (const t of noTick) tried[lc(t.token)] = nowS;
    if (noTick.length) {
      const urls = c.logs.concat(c.rpc); const ts = new Map();
      const timeOf = async (b) => { if (!ts.has(b)) ts.set(b, Number(BigInt((await rpc(urls, "eth_getBlockByNumber", [hex(b), false])).timestamp))); return ts.get(b); };
      let found = 0;
      for (const t of noTick) {
        try {
          let lo = Math.max(0, head - 50_000_000), hi = head;
          if (await timeOf(lo) > t.time) lo = 0;
          while (hi - lo > 40) { const mid = Math.floor((lo + hi) / 2); if (await timeOf(mid) < t.time) lo = mid; else hi = mid; }
          const logs = await rpc(urls, "eth_getLogs", [{ address: c.factory, topics: [Object.keys(TOPIC).find((k) => TOPIC[k] === "launch"), "0x" + t.token.slice(2).toLowerCase().padStart(64, "0")], fromBlock: hex(Math.max(0, lo - 200)), toBlock: hex(hi + 200) }]);
          if (logs?.[0]) { t.tick = int24(words(logs[0].data)[1]); found++; }
        } catch {}
      }
      console.log(`${key}: start ticks by launch time ${found}/${noTick.length}`);
    }
    // Chain-only launches: time from their block.
    await pool([...toks.values()].filter((t) => !t.time && t.block), 4, async (t) => { try { t.time = Number(BigInt((await rpc(c.logs.concat(c.rpc), "eth_getBlockByNumber", [hex(t.block), false])).timestamp)); } catch {} });
    const list = [...toks.values()].sort((a, b) => (b.time || 0) - (a.time || 0));
    writeFileSync(join(OUT, `tokens-${key}.json`), JSON.stringify({ chain: key, generated: out.generated, fields: FIELDS, tokens: list.map((t) => FIELDS.map((f) => t[f] ?? null)) }));
    ch.tokens = list.length;
    // Start market cap of each launch: total supply x start price (1.0001^startTick, quote per token) x the quote's USD price today.
    const quoteUsd = (q) => c.usdc && lc(q) === lc(c.usdc) ? 1 : lc(q) === lc(c.weth) ? PRICES[c.native] ?? null : null; // other quotes (e.g. tokenized stocks): no price, skipped
    const startOf = (t) => {
      if (t.tick == null || !t.quote || !t.supply) return null;
      const dec = c.dec ? (c.usdc && lc(t.quote) === lc(c.usdc) ? c.dec.usdc : c.dec.weth) : c.usdc && lc(t.quote) === lc(c.usdc) ? (key === "bsc" ? 18 : 6) : key === "arc" ? 6 : 18; // BNB Chain USDC has 18 decimals; Arc's native USDC token 6
      const q = t.supply * Math.pow(1.0001, t.tick) * Math.pow(10, 18 - dec); const u = quoteUsd(t.quote); // the event's tick is always quote per token
      return u == null ? null : q * u;
    };
    for (const p of ch.pads) {
      const v = list.filter((t) => t.pad === p.id).map(startOf).filter((x) => x != null && isFinite(x)).sort((a, b) => a - b);
      const at = (f) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * f))]); // percentiles, so a few odd launches do not set the range
      p.startSeen = v.length ? { median: at(0.5), low: at(0.1), high: at(0.9), n: v.length } : null;
    }
    ch.verify = {
      api: api ? api.length : null, onchain: list.filter((t) => t.onchain).length, notOnchain: list.filter((t) => !t.onchain).length,
      inLogs: list.filter((t) => t.src !== "api").length, chainOnly: list.filter((t) => t.src === "chain").length, hidden: list.filter((t) => t.hidden).length,
    };
    console.log(`${key}: ${list.length} tokens ${JSON.stringify(ch.verify)}`);
  } catch (e) {
    console.log(`${key}: ERROR ${e.message}`);
    if (prevCh) Object.assign(ch, prevCh);
    ch.error = String(e.message).slice(0, 200);
  }
  out.chains.push(ch);
  save(false); // keep progress if a later chain fails or the run is stopped
}
function save(final) {
  const done = new Set(out.chains.map((c) => c.key));
  const pads = { ...out, chains: [...out.chains, ...(final ? [] : (prevPads?.chains || []).filter((c) => !done.has(c.key)))] };
  writeFileSync(join(OUT, "pads.json"), JSON.stringify(pads));
  if (final) { // drop logo files no pad uses any more (a logo that changed format or a pad that changed its logo)
    const kept = (prevPads?.chains || []).filter((c) => !done.has(c.key)); // a chain that failed this run keeps its logos
    const used = new Set([...pads.chains, ...kept].flatMap((c) => c.pads.map((p) => p.logo)).filter((l) => l?.startsWith("logos/")).map((l) => l.slice(6)));
    for (const f of readdirSync(join(OUT, "logos"))) if (!used.has(f)) try { unlinkSync(join(OUT, "logos", f)); } catch {}
  }
  writeFileSync(join(OUT, "history.json"), JSON.stringify(history));
  writeFileSync(join(OUT, "state.json"), JSON.stringify(state));
}
save(true);
console.log(`done in ${Math.round((Date.now() - T0) / 1000)}s -> ${OUT}`);
