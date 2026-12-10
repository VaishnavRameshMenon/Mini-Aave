# MINI AAVE

MINI AAVE is a non-upgradeable EVM lending pool with mock USDC/WETH markets and a React interface. It is a testnet project, has not received an independent security audit, and must not be used with funds of value.

## Implemented

- ERC-20 supply, withdrawal, collateral deposit/withdrawal, borrow, repayment and liquidation.
- Reserve-level supply shares and a cumulative simple-rate borrow index with per-borrower checkpoints. Borrow interest accrues on principal at the rate observed for each reserve interval, independent of when each borrower entered; accrued interest does not compound. Lender yield receives the reserve-factor-adjusted portion. Rates use a kinked utilization curve.
- Live reserve totals, utilization, supply and borrow rates, borrowing capacity, health factor, collateral thresholds and liquidation bonus.
- OpenZeppelin `SafeERC20`, ownership and reentrancy protections. Non-standard transfer-fee tokens are rejected through exact balance-delta checks.
- Owner-managed manual 8-decimal test prices plus validated Chainlink AggregatorV3 feeds with positive-answer, round and freshness checks.
- React/TypeScript/Vite UI with wallet and chain checks, approval reuse, transaction feedback, market snapshots, portfolio values and pool event history.

The UI displays simple annualized APR (interest does not compound). Legacy `getBorrowAPY` and `getSupplyAPY` contract methods remain for ABI compatibility but return the same simple APR values. The charts show current on-chain snapshots only. Historical time series are not indexed or fabricated. Mock token names and manually configured prices are test data.

## Architecture

| Component | Implementation |
| --- | --- |
| Contracts | Solidity 0.8.20, Foundry, OpenZeppelin Contracts |
| Pool / oracle | `contracts/src/LendingPool.sol`, `contracts/src/PriceOracle.sol` |
| Test assets | MockUSDC (6 decimals), MockWETH (18 decimals) |
| Frontend | React, TypeScript, Vite, ethers.js 6 |
| Wallet | Injected EIP-1193 provider (MetaMask) |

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

`contracts/script/Deploy.s.sol` deploys **mock tokens**, not canonical USDC or WETH. MockUSDC uses an explicitly test-only manual `$1` price. On Sepolia, MockWETH uses Chainlink ETH/USD by default, with a one-hour maximum age; this represents the mock token’s ETH exposure for test purposes and does not make it canonical WETH. The official Sepolia ETH/USD proxy is [documented by Chainlink](https://docs.chain.link/data-feeds/price-feeds/api-reference). Set `SEPOLIA_WETH_USD_FEED` to override it.

1. Install Foundry, obtain a Sepolia RPC endpoint and request Sepolia test ETH for a dedicated deployer wallet.
2. Import that test-only key into Foundry’s encrypted keystore with `cast wallet import sepolia-deployer`. Put `SEPOLIA_RPC_URL`, `SEPOLIA_DEPLOYER_ADDRESS`, optional `ETHERSCAN_API_KEY`, and optional `SEPOLIA_WETH_USD_FEED` in ignored `contracts/.env`. Never send credentials in chat or commit them.
3. Review the deployment script and expected test-ETH cost, then deploy from `contracts`:

   ```powershell
   forge script script/Deploy.s.sol:Deploy --rpc-url $env:SEPOLIA_RPC_URL --broadcast --account sepolia-deployer --sender $env:SEPOLIA_DEPLOYER_ADDRESS
   ```

   Foundry may prompt for keystore access and the deployment requires wallet authorization and test ETH. This repository change has **not** deployed contracts or spent test ETH.
4. Record the four printed addresses (MockUSDC, MockWETH, LendingPool, PriceOracle), verify sources where supported, and populate the Sepolia values in `frontend/.env.local` from `frontend/.env.example`. Set chain ID `11155111`, explorer `https://sepolia.etherscan.io`, RPC URL and the deployment block.
5. Build with `npm run build` in `frontend`, then publish the `frontend` directory through your Vercel account. Add only public `VITE_*` configuration in the hosting settings. Hosting and live interaction have not been performed; no live URL or deployed address exists yet.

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

Frontend automated tests are not configured. The contract tests cover existing pool behavior plus dynamic rate points, supplier index accrual, and Chainlink feed decimal/freshness/round validation. A production build checks TypeScript and Vite bundling but does not replace browser tests against deployed contracts.

## Limitations and safety

- The owner is trusted for listing assets, LTVs, interest model parameters, and manual prices. Oracle feeds are checked for freshness and round validity, but there is no independent deviation circuit breaker or governance.
- The reserve model is intentionally compact and does not implement all Aave features (e.g. isolation modes, e-mode, flash loans, reserve caps or upgrade controls).
- The UI currently supports the two configured markets; the event history scans pool logs from the configured deployment block and is subject to RPC log-range limits.
- No public addresses or frontend URL are recorded until an authorized deployment and hosting step is completed.
- This project is unaudited and intended for testnets only.
