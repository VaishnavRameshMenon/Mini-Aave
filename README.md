# MINI AAVE

MINI AAVE is an EVM lending and borrowing application built around a non-upgradeable Solidity pool, ERC-20 markets, an owner-managed price oracle, and a React + TypeScript interface. It is an educational testnet project and is not audited or suitable for real funds.

## Current features

- Supply and withdraw listed ERC-20 assets.
- Deposit and withdraw collateral, borrow, repay, and liquidate unhealthy positions.
- Simple borrower interest accrual at a fixed 5% annual rate.
- Utilization/liquidity, USD borrow capacity, health factor, and liquidation bonus calculations.
- OpenZeppelin `SafeERC20`, `Ownable`, and `ReentrancyGuard` protections.
- MetaMask wallet connection, chain switching, ERC-20 allowance checks, transaction confirmation/error states, and environment-configurable network addresses.

The current UI exposes the USDC and WETH actions, balances/health factor, borrow-capacity values, and an on-chain event history view. It does **not** yet implement full market analytics, portfolio-wide asset tables, or historical charts. The pool uses a fixed interest rate, not utilization-based dynamic rates. The oracle stores owner-set prices; it does not use Chainlink, enforce a freshness window, or resist a compromised owner. Treat all supplied prices as trusted test configuration only.

## Architecture

| Area | Stack |
| --- | --- |
| Contracts | Solidity 0.8.20, Foundry, OpenZeppelin Contracts |
| Frontend | React 19, TypeScript, Vite, ethers.js 6 |
| Wallet | Injected EIP-1193 provider (MetaMask) |
| Test tokens | MockUSDC (6 decimals) and MockWETH (18 decimals) |

The pool creates its `PriceOracle` in its constructor. The deployment account owns the pool and oracle, lists assets, and configures their prices and LTVs.

## Local setup

### Contracts

Install Foundry from [getfoundry.sh](https://getfoundry.sh/), then:

```powershell
cd contracts
forge build
forge test -vv
anvil
```

In a second terminal, from `contracts`:

```powershell
forge script script/Deploy.s.sol:Deploy --rpc-url http://127.0.0.1:8545 --broadcast --private-key <ANVIL_TEST_PRIVATE_KEY>
```

Use only a disposable Anvil key locally. The deployment output prints addresses. The frontend Anvil fallback addresses match the first deployment from a fresh Anvil instance; update `frontend/src/wallet.ts` or use Vite environment variables if deploying with a different account/nonce history.

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

With a fresh local Anvil instance, connect MetaMask to `http://127.0.0.1:8545` (chain ID `31337`). Import a disposable Anvil test key, never a wallet holding real funds. The included mock tokens are owner-mintable; mint test assets from the deployment owner with Foundry `cast` or a local contract UI, then approve and interact in the app.

## Environment variables

For a public testnet, copy `frontend/.env.example` to `frontend/.env.local` and set the RPC endpoint and all four contract addresses. Vite exposes every `VITE_*` variable to the browser: use only public RPC project identifiers intended for client use, and never put a private key, seed phrase, or deployer credential in frontend variables. `VITE_CHAIN_ID` defaults to `31337` if omitted. Public networks do not receive local Anvil address fallbacks.

Contract deployment secrets belong only in a local ignored `contracts/.env` or a hardware wallet flow. Do not commit `.env` files or private keys.

## Sepolia deployment preparation

The current `Deploy.s.sol` deploys **MockUSDC and MockWETH**, not canonical bridged assets. Their prices are manually set to `$1` and `$2,000` for test interactions and can be changed by the deployer. These are explicitly test prices, not live feeds. Never treat the pool as production-ready.

After installing Foundry and obtaining a Sepolia RPC URL and test ETH:

1. Create a Sepolia RPC endpoint with an RPC provider and get Sepolia test ETH from a faucet. The deployer account needs enough test ETH for four contract creations and setup transactions.
2. Import a dedicated testnet key into Foundry's encrypted keystore with `cast wallet import sepolia-deployer` (it prompts locally for the key and keystore password). Do not use your main wallet key. Save `SEPOLIA_RPC_URL`, `SEPOLIA_DEPLOYER_ADDRESS`, and optionally `ETHERSCAN_API_KEY` in an ignored local `contracts/.env`; never share or commit secrets.
3. Load the RPC URL and deployer address in PowerShell, then deploy through the encrypted Foundry account:

   ```powershell
   forge script script/Deploy.s.sol:Deploy --rpc-url $env:SEPOLIA_RPC_URL --broadcast --account sepolia-deployer --sender $env:SEPOLIA_DEPLOYER_ADDRESS
   ```

3. Record the printed MockUSDC, MockWETH, LendingPool, and PriceOracle addresses. Verify each contract when the explorer API supports it, for example:

   ```powershell
   forge verify-contract <ADDRESS> src/LendingPool.sol:LendingPool --chain sepolia --etherscan-api-key $env:ETHERSCAN_API_KEY
   ```

   Verify each mock token with its own source path as well. For the oracle, constructor/owner relationship and deployed source should be checked against the pool-created instance.
4. Copy the addresses into `frontend/.env.local`, set `VITE_CHAIN_ID=11155111`, `VITE_CHAIN_NAME=Sepolia`, `VITE_RPC_URL`, and `VITE_EXPLORER_URL`, then run `npm run build` and deploy the `frontend` directory to Vercel with the same public `VITE_*` settings.

Deployment and Vercel publishing require your RPC provider account, explorer key if verifying, and deployer wallet signature/funds. No public testnet deployment or live URL has been performed by this repository change. Do not provide private keys in chat.

## Testing and build

```powershell
cd contracts
forge build
forge test -vv
cd ..\frontend
npm run build
```

The contract suite covers supply, withdrawal, collateral, borrowing, repayments, fixed simple interest, price handling, health factor, and liquidation. Frontend tests are not configured.

## Known limitations and security notes

- Fixed-rate, per-user simple interest; not a utilization-based reserve index.
- Owner-controlled prices with no oracle freshness, deviation, or independent feed checks.
- Mock tokens only; no canonical testnet assets or public faucet.
- The pool has not had an independent security audit. Avoid real assets.
- Frontend market/portfolio analytics, charts, and indexed transaction history remain unimplemented.
- Testnet contract addresses and a live app URL are not available until you deploy and publish the project.
- Configure a chain and matching contract addresses together. Never use Anvil addresses on a public network.

## Repository layout

- `contracts/src/` — pool, oracle, and mock ERC-20 assets.
- `contracts/script/Deploy.s.sol` — local/testnet deployment script.
- `contracts/test/` — Foundry unit tests.
- `frontend/src/` — React application, wallet configuration, and ABI JSON files.
