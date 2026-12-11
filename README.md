# MINI AAVE

MINI AAVE is a non-upgradeable EVM lending pool with mock USDC/WETH markets and a React interface. It is a testnet project, has not received an independent security audit, and must not be used with funds of value.

## Implemented

- ERC-20 supply, withdrawal, collateral deposit/withdrawal, borrow, repayment and liquidation.
- Reserve-level supply shares and a cumulative simple-rate borrow index with per-borrower checkpoints. Borrow interest accrues on principal at the rate observed for each reserve interval, independent of when each borrower entered; accrued interest does not compound. Lender yield receives the reserve-factor-adjusted portion. Rates use a kinked utilization curve.
- Live reserve totals, utilization, supply and borrow rates, borrowing capacity, health factor, collateral thresholds and liquidation bonus.
- OpenZeppelin `SafeERC20`, ownership and reentrancy protections. Non-standard transfer-fee tokens are rejected through exact balance-delta checks.
- Reserve token decimals are validated and cached at listing; the supported-asset registry is capped at 32 to bound cross-asset health-factor/oracle loops.
- Owner-managed manual 8-decimal test prices plus validated Chainlink AggregatorV3 feeds with positive-answer, round and freshness checks.
- React/TypeScript/Vite UI with wallet and chain checks, approval reuse, transaction feedback, market snapshots, portfolio values and pool event history.
- A TypeScript/viem position monitor that discovers borrowers from pool events, checks health factors, and defaults to reporting-only mode. Sending liquidations is an explicit opt-in.

The UI displays simple annualized APR (interest does not compound). Legacy `getBorrowAPY` and `getSupplyAPY` contract methods remain for ABI compatibility but return the same simple APR values. The charts show current on-chain snapshots only. Historical time series are not indexed or fabricated. Mock token names and manually configured prices are test data.

## Architecture

| Component | Implementation |
| --- | --- |
| Contracts | Solidity 0.8.20, Foundry, OpenZeppelin Contracts |
| Pool / oracle | `contracts/src/LendingPool.sol`, `contracts/src/PriceOracle.sol` |
| Test assets | MockUSDC (6 decimals), MockWETH (18 decimals) |
| Frontend | React, TypeScript, Vite, ethers.js 6 |
| Wallet | Injected EIP-1193 provider (MetaMask) |
| Liquidation monitor | TypeScript, viem, Sepolia-only RPC client |

The deployer owns the pool and the pool-created oracle. The owner lists assets, sets LTVs and configures feeds or manual prices. Public network configuration must use addresses from that network’s deployment; local Anvil addresses are never used as public network fallbacks.

## Local setup

Install [Foundry](https://getfoundry.sh/) and Node.js, then in PowerShell:

```powershell
cd contracts
forge install
forge build
forge test -vv
anvil
```

In a second terminal, from `contracts`:

```powershell
forge script script/Deploy.s.sol:Deploy --rpc-url http://127.0.0.1:8545 --broadcast --private-key <ANVIL_TEST_PRIVATE_KEY>
```

Use only a disposable local Anvil key. Configure the printed addresses in `frontend/.env.local` using `frontend/.env.example` as a template. Then:

```powershell
cd frontend
npm install
npm run dev
```

Connect MetaMask to Anvil (chain ID `31337`). The deployed mock tokens are test assets; mint them from the token owner before trying the markets. Do not import a wallet holding real funds into a local development setup.

## Environment configuration

Frontend settings (`frontend/.env.local`):

| Variable | Purpose |
| --- | --- |
| `VITE_CHAIN_ID`, `VITE_CHAIN_NAME` | Required target network identity |
| `VITE_RPC_URL` | Read-only RPC used to fetch market, portfolio and event data |
| `VITE_EXPLORER_URL` | Optional transaction links |
| `VITE_DEPLOYMENT_BLOCK` | Start block for pool event history; set to deployment block to reduce RPC range |
| `VITE_USDC_ADDRESS`, `VITE_WETH_ADDRESS` | Deployed test token addresses |
| `VITE_LENDING_POOL_ADDRESS`, `VITE_PRICE_ORACLE_ADDRESS` | Contracts from the same deployment |

Vite variables are public in the built app. Never place private keys, seed phrases or secrets in `VITE_*` values. Keep deployment credentials in an ignored local `contracts/.env` or use a Foundry keystore.

## Sepolia preparation

`contracts/script/Deploy.s.sol` deploys **mock tokens**, not canonical USDC or WETH, and refuses chains other than Anvil (`31337`) and Sepolia (`11155111`). MockUSDC uses an explicitly test-only manual `$1` price. On Sepolia, MockWETH uses the Chainlink ETH/USD proxy `0x694AA1769357215DE4FAC081bf1f309aDC325306` by default with a one-hour maximum age; this prices the mock token as ETH-exposed test collateral and does not make it canonical WETH. The address and `latestRoundData` interface are documented by [Chainlink](https://docs.chain.link/data-feeds/price-feeds/api-reference). A valid contract feed, positive answer, complete round, supported decimals and fresh timestamp are required at deployment and on every oracle read. `SEPOLIA_WETH_USD_FEED` and `SEPOLIA_WETH_USD_MAX_AGE` can override feed and age (the contract caps age at 30 days; use a short horizon such as 3600 seconds for Sepolia).

1. Install Foundry, obtain a Sepolia RPC endpoint, and request Sepolia test ETH for a dedicated deployer wallet. Do not use a mainnet key or real ETH.
2. From `contracts`, copy `.env.example` to ignored `.env`; populate feed override/max age there if needed. Import the dedicated test-only deployer key into Foundry’s encrypted keystore with `cast wallet import sepolia-deployer --interactive`. Set the RPC URL and sender address in the current PowerShell session (the secure prompt avoids echoing the RPC credential):

   ```powershell
   $rpcSecure = Read-Host "Sepolia RPC URL" -AsSecureString
   $env:SEPOLIA_RPC_URL = [System.Net.NetworkCredential]::new("", $rpcSecure).Password
   $env:SEPOLIA_DEPLOYER_ADDRESS = Read-Host "Deployer public address"
   ```

   Never send credentials in chat or commit them.
3. Review the deployment script and expected test-ETH cost, then deploy from `contracts`:

   ```powershell
   forge script script/Deploy.s.sol:Deploy --rpc-url $env:SEPOLIA_RPC_URL --broadcast --account sepolia-deployer --sender $env:SEPOLIA_DEPLOYER_ADDRESS
   ```

   Foundry may prompt for keystore access and the deployment requires wallet authorization and test ETH. This repository change has **not** deployed contracts or spent test ETH.
4. Record the four printed addresses (MockUSDC, MockWETH, LendingPool, PriceOracle). Use the first contract-creation transaction hash printed by Foundry and query `cast receipt <TX_HASH> --rpc-url $env:SEPOLIA_RPC_URL`; use its `blockNumber` as the deployment start block. Verify sources where supported. Copy `frontend/.env.sepolia.example` to ignored `frontend/.env.sepolia.local`, then set the RPC/explorer, block and all four addresses. Never set a private key in a `VITE_*` value. The current `frontend/.env.local` stays configured for Anvil; Sepolia mode-specific config takes precedence without replacing it.
5. Run locally with `npm run dev -- --mode sepolia`; build the public bundle with `npm run build -- --mode sepolia`. Then publish `frontend/dist` through your Vercel account and configure only public `VITE_*` values in hosting settings. Hosting and live interaction have not been performed; no live URL or deployed address exists yet.

### Liquidation monitor

The monitor is in `bot/` and is Sepolia-only. It discovers borrower addresses from pool events starting at the configured deployment block, persists a local cursor/borrower set in `.state.json`, reads on-chain health factors, and checks debt/collateral pairs. `BOT_LIQUIDATE=false` is the default: it reports unhealthy positions and sends no transactions. For execution, a dedicated testnet bot wallet, testnet gas and enough debt tokens are required; the bot uses an exact allowance for a candidate repayment and simulates liquidation before sending. Because the deployed assets are owner-mintable mocks, the deployer must mint test USDC to the bot address before execution, for example:

```powershell
cast send <MOCK_USDC_ADDRESS> "mint(address,uint256)" <BOT_PUBLIC_ADDRESS> 10000000000 --rpc-url $env:SEPOLIA_RPC_URL --account sepolia-deployer
```

This example mints 10,000 mock USDC (6 decimals). Never use a wallet holding valuable assets.

```powershell
cd bot
Copy-Item .env.example .env
# Edit .env with Sepolia RPC URL, deployed addresses and deployment block.
npm install
npm run build
npm start
```

Keep `BOT_LIQUIDATE=false` for monitoring. Execution requires setting that flag to `true` and placing a dedicated test wallet's key in ignored `bot/.env`. The bot will spend its test ETH on gas and debt tokens on liquidations; it has not been run against Sepolia.

## Verification commands

```powershell
cd contracts
forge build
forge build --sizes
forge test -vv
cd ..\frontend
npm run build
```

Foundry builds use the Solidity optimizer (`optimizer = true`, `optimizer_runs = 200`) with IR enabled. These are the deployment compilation settings; do not disable optimization for a deployable pool build. `forge build --sizes` reports deployed runtime bytecode sizes and still enforces the EIP-170 limit.

Frontend automated tests are not configured. Solidity tests cover pool behavior, dynamic rate points, supplier/borrower index accounting, Chainlink feed decimal/freshness/round validation, and invariant campaigns for randomized single-actor supply, withdrawal, collateral, borrowing, repayment and time advancement. Frontend production build checks TypeScript and Vite bundling but does not replace browser tests against deployed contracts. The bot has a TypeScript build check; dry-run/live RPC behavior still requires a configured Sepolia environment.

## Limitations and safety

- The owner is trusted for listing assets, LTVs, interest model parameters, and manual prices. Oracle feeds are checked for freshness and round validity, but there is no independent deviation circuit breaker or governance.
- The reserve model is intentionally compact and does not implement all Aave features (e.g. isolation modes, e-mode, flash loans, reserve caps or upgrade controls).
- The UI currently supports the two configured markets; the event history scans pool logs from the configured deployment block and is subject to RPC log-range limits.
- No public addresses or frontend URL are recorded until an authorized deployment and hosting step is completed.
- Sepolia deployment and bot execution have not been performed. The bot’s `.state.json` is local runtime data, not a deployment artifact.
- This project is unaudited and intended for testnets only.
