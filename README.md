# Bankr SDK Pad Index

**Independent index of Bankr Launch SDK launchpads.**

A public, live index of every launchpad built on the [Bankr Launch SDK](https://docs.bankr.bot/token-launching/launch-sdk/overview), on all six chains the SDK supports (Base, Robinhood Chain, Arbitrum, Arc, Ethereum and BNB Chain), and of every token launched through them.

For each launchpad it shows:

- live status: open, paused, or gated by an operator signer, plus whether Bankr has verified it
- its official name, website, socials and logo, as the operator published them on-chain
- fee settings (steady fee and its allowed range, start fee, decay), start market cap, holder and auto-LP shares, creator vesting, metadata limit, quote tokens, vanity suffix, operator and signer
- its history: registration, pause and unpause, signer, metadata, verification and operator changes
- every token launched through it, with market cap and 24h volume

**Not affiliated with Bankr.** This is an independent project. It is not endorsed or operated by Bankr. "Bankr" is used only to name the SDK and contracts whose public data it reads. Launchpad names and logos belong to their operators. Nothing here is financial advice.

Terms follow the Bankr docs. A *launchpad* is an entry in the Bankr contracts with its own rules and payees. Its *operator* is the wallet or Safe that registered it. A *signer* is the key that must approve each launch on a launchpad that has one.

## How it stays fresh at zero cost

| Layer | What | When | Where it runs |
|---|---|---|---|
| Live | pad status (paused, signer, verified) and new launches with market data | on open, then every 30 s while the tab is visible | the visitor's browser, calling public RPCs and the Bankr API directly |
| Snapshot | pads, metadata, logos, token logos, on-chain verification, history | every 30 min | GitHub Actions (`.github/workflows/update-data.yml`), published to the `data` branch |
| Site | static page | on each push to `main` | Vercel |

The site has no server and no database, and it stores nothing about visitors. The `data` branch always holds a single commit, force-pushed by `github-actions[bot]`, so the repository does not grow. If the live sources are unreachable, the page shows the snapshot. If GitHub is unreachable, it falls back to the copy bundled in `public/data/`.

Request budget: each visitor makes about one RPC batch per chain and one Bankr API request per open chain every 30 seconds, from their own IP. Bankr allows 120 requests a minute. The collector makes about 20 to 30 API requests per run, spaced 0.7 s apart, and one Multicall3 call per chain for all pads.

## Data sources

| What | Source |
|---|---|
| Pad count | `registry.launchpadCount()` |
| Operator, signer, paused, verified, vanity | `registry.getLaunchpad(uint64 id)` → `(operator, pendingOperator, signer, paused, verified, (vanity uint24, nibbles uint8))` |
| Name, website, logo, description, socials | `registry.metadataUriOf(uint64 id)`: a JSON URL, a `data:` URI, or the pad's website (its title and icon are used then). When the JSON has a website but no image, the website's icon is used. Many pads publish no metadata at all; they are shown as "No name published" |
| Fees, market cap, vesting, metadata limit | `settings.knobOf(uint64 id, uint8 knob)` → `(min, max, default)`, with `settings = factory.settings()` |
| Quote tokens | `settings.isQuoteAllowed(uint64 id, address quote)` |
| History | registry events `LaunchpadRegistered`, `LaunchpadPausedSet`, `LaunchpadSignerSet`, `LaunchpadMetadataSet`, `LaunchpadVerifiedSet`, `LaunchpadOperatorTransferred`, `LaunchpadVanitySet` |
| Tokens | Bankr API `GET https://api.bankr.bot/launches?chain=…&visibility=all`, launches with `provider: bankr_v4` only |
| On-chain check | `factory.launcherOf(token)` for every token, plus factory `TokenLaunched` events to find launches the API misses |
| Token logos | each token's `metadataUri()` on-chain, else the API's `imageUrl`. Small `data:` images are kept inline, larger ones are saved under `tlogos/`. IPFS files load through ipfs.filebase.io, then gateway.pinata.cloud (ipfs.io and dweb.link no longer serve files directly) |
| Market cap, 24h volume | the `market` field of the Bankr API |
| Hidden by Bankr | the API's `hidden` flag. These tokens are listed for completeness but are off by default |

Pad reads go through Multicall3 (`0xcA11bde05977b3631167028862bE2a173976CA11`).

Knob numbers: 0 steady fee (pips, 10000 = 1%), 1 start fee (pips), 2 fee decay (seconds), 4 holders share (bps), 5 auto-LP share (bps), 7 creator vest (bps), 18 start market cap (USD), 19 metadata URI bytes.

**Dev buy rejected** is the only hand-kept field (`NO_DEV_BUY` in `scripts/collect.mjs`). It marks pads where a launch with a dev buy reverted with `NotAllowedByLaunchpad(1)`.

### Contracts

From the Bankr docs page [Chains and addresses](https://docs.bankr.bot/token-launching/launch-sdk/chains). The registry has the same address on every chain: `0x893Bfef8dD523e9cf28f91498eE305Cbeb37ac80`.

| Chain | Chain ID | Launch factory | Settings |
|---|---|---|---|
| Base | 8453 | `0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E` | `0xdaaee43D50D7b081C6b990eD362E2d4cFc56e1aa` |
| Robinhood Chain | 4663 | `0x2F2FDedE5b61D9B624462FB9e138913fD2620427` | `0x7fD2Bd17387e3dA342db0952Ba0b2f250114Fda2` |
| Arbitrum | 42161 | same as Robinhood | same as Robinhood |
| Arc | 5042 | same as Robinhood | same as Robinhood |
| Ethereum | 1 | same as Robinhood | same as Robinhood |
| BNB Chain | 56 | same as Robinhood | same as Robinhood |

Arc has no RPC in the Bankr docs. The collector uses the endpoints of viem's `arc` chain, which the SDK uses: `rpc.mainnet.arc.io` and its mirrors.

### Verify it yourself

With [Foundry's cast](https://getfoundry.sh):

```sh
R=https://base-rpc.publicnode.com
REG=0x893Bfef8dD523e9cf28f91498eE305Cbeb37ac80
cast call $REG "launchpadCount()(uint256)" --rpc-url $R
cast call $REG "getLaunchpad(uint64)((address,address,address,bool,bool,(uint24,uint8)))" 23 --rpc-url $R
cast call $REG "metadataUriOf(uint64)(string)" 23 --rpc-url $R
cast call 0xdaaee43D50D7b081C6b990eD362E2d4cFc56e1aa "knobOf(uint64,uint8)((uint64,uint64,uint64))" 23 0 --rpc-url $R
cast call 0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E "launcherOf(address)(address)" <token> --rpc-url $R
curl "https://api.bankr.bot/launches?chain=base&launchpad=23&visibility=all"
```

The page's "Sources and how to verify" section lists, per chain, how many tokens came from the API, how many were verified on-chain, how many were found only on-chain, and how far the log history has been scanned.

## Run it locally

Needs Node 18 or newer. No packages, no keys.

```sh
node scripts/collect.mjs            # writes public/data/ (incremental after the first run)
npx serve public                    # or any static server
```

The first run scans each chain's log history from the factory's deployment block, which takes several minutes. Later runs read only new blocks.

## Repository layout

```
public/index.html                  the site (static, no build step)
public/data/                       bundled snapshot (fallback); live copy on the `data` branch
scripts/collect.mjs                the collector (read-only)
.github/workflows/update-data.yml  runs the collector every 30 minutes
vercel.json                        static hosting, cache and security headers
```
