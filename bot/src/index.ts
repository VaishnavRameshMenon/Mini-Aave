import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseAbiItem,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const poolAbi = parseAbi([
  "function supportedAssets() view returns (address[])",
  "function getHealthFactor(address user) view returns (uint256)",
  "function getUserBorrow(address user, address asset) view returns (uint256)",
  "function getUserCollateral(address user, address asset) view returns (uint256)",
  "function liquidate(address borrower, address debtAsset, address collateralAsset, uint256 debtToRepay) returns (uint256 actualDebtRepaid, uint256 collateralSeized)",
]);
const borrowedEvent = parseAbiItem("event Borrowed(address indexed user, address indexed asset, uint256 amount)");
const collateralDepositedEvent = parseAbiItem("event CollateralDeposited(address indexed user, address indexed asset, uint256 amount)");
const erc20Abi = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const required = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required ${name} in bot/.env`);
  return value;
};
const asAddress = (name: string) => {
  const value = required(name);
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${name} is not an EVM address`);
  return value as Address;
};
const parseInteger = (name: string, fallback?: number) => {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
};

const rpcUrl = required("SEPOLIA_RPC_URL");
const poolAddress = asAddress("LENDING_POOL_ADDRESS");
const configuredAssets = [asAddress("USDC_ADDRESS"), asAddress("WETH_ADDRESS")];
const deploymentBlock = BigInt(parseInteger("DEPLOYMENT_BLOCK"));
const pollIntervalMs = parseInteger("POLL_INTERVAL_MS", 15_000);
const blockChunk = BigInt(parseInteger("LOG_BLOCK_CHUNK", 1_000));
const statePath = resolve(process.env.STATE_FILE || ".state.json");
const executeLiquidations = process.env.BOT_LIQUIDATE?.toLowerCase() === "true";

if (pollIntervalMs < 1_000 || blockChunk < 1n || blockChunk > 10_000n) {
  throw new Error("POLL_INTERVAL_MS must be >=1000 and LOG_BLOCK_CHUNK must be between 1 and 10000");
}

const privateKeyText = process.env.BOT_PRIVATE_KEY?.trim();
if (executeLiquidations && !privateKeyText) throw new Error("BOT_PRIVATE_KEY is required only when BOT_LIQUIDATE=true");
if (privateKeyText && !/^0x[0-9a-fA-F]{64}$/.test(privateKeyText)) throw new Error("BOT_PRIVATE_KEY must be a 32-byte hex key with 0x prefix");
const botAccount = privateKeyText ? privateKeyToAccount(privateKeyText as Hex) : undefined;

const transport = http(rpcUrl, { timeout: 20_000, retryCount: 2 });
const publicClient = createPublicClient({ chain: sepolia, transport });
const walletClient = botAccount ? createWalletClient({ account: botAccount, chain: sepolia, transport }) : undefined;
const HEALTH_FACTOR_ONE = 10n ** 18n;

type BotState = { chainId: number; pool: string; deploymentBlock: string; cursor: string; borrowers: string[] };

function initialState(): BotState {
  return {
    chainId: sepolia.id,
    pool: poolAddress.toLowerCase(),
    deploymentBlock: deploymentBlock.toString(),
    cursor: (deploymentBlock - 1n).toString(),
    borrowers: [],
  };
}

async function loadState(): Promise<BotState> {
  try {
    const parsed = JSON.parse(await readFile(statePath, "utf8")) as BotState;
    if (!Array.isArray(parsed.borrowers) || !/^-?\d+$/.test(parsed.cursor)) throw new Error("invalid state format");
    if (parsed.chainId !== sepolia.id || parsed.pool?.toLowerCase() !== poolAddress.toLowerCase() || parsed.deploymentBlock !== deploymentBlock.toString()) {
      console.warn("Stored monitor state belongs to another pool/deployment; rebuilding borrower discovery from deployment block.");
      return initialState();
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`Ignoring unreadable state at ${statePath}; starting event discovery at deployment block.`);
    }
    return initialState();
  }
}

async function saveState(state: BotState) {
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function discoverBorrowers(state: BotState, head: bigint) {
  let cursor = BigInt(state.cursor);
  const known = new Set(state.borrowers.map((address) => address.toLowerCase()));
  while (cursor < head) {
    const toBlock = cursor + blockChunk < head ? cursor + blockChunk : head;
    const fromBlock = cursor + 1n;
    const [borrowEvents, collateralEvents] = await Promise.all([
      publicClient.getLogs({ address: poolAddress, event: borrowedEvent, fromBlock, toBlock }),
      publicClient.getLogs({ address: poolAddress, event: collateralDepositedEvent, fromBlock, toBlock }),
    ]);
    for (const event of [...borrowEvents, ...collateralEvents]) {
      if (event.args.user) known.add(event.args.user.toLowerCase());
    }
    cursor = toBlock;
  }
  return { ...state, cursor: cursor.toString(), borrowers: [...known] };
}

async function attemptLiquidation(borrower: Address, assets: readonly Address[]) {
  const health = await publicClient.readContract({ address: poolAddress, abi: poolAbi, functionName: "getHealthFactor", args: [borrower] });
  if (health >= HEALTH_FACTOR_ONE) return;
  console.info(`Unhealthy position ${borrower}: health factor ${health} (<1e18)`);

  for (const debtAsset of assets) {
    const debt = await publicClient.readContract({ address: poolAddress, abi: poolAbi, functionName: "getUserBorrow", args: [borrower, debtAsset] });
    if (debt === 0n) continue;
    const debtToRepay = debt / 2n;
    if (debtToRepay === 0n) continue;

    for (const collateralAsset of assets) {
      const collateral = await publicClient.readContract({ address: poolAddress, abi: poolAbi, functionName: "getUserCollateral", args: [borrower, collateralAsset] });
      if (collateral === 0n) continue;

      if (!executeLiquidations) {
        console.info(`DRY RUN candidate: debt=${debtAsset} collateral=${collateralAsset} requestedRepayment=${debtToRepay}; set BOT_LIQUIDATE=true to execute after funding and review.`);
        continue;
      }
      if (!botAccount || !walletClient) throw new Error("Execution was enabled without an initialized signer");

      const allowance = await publicClient.readContract({ address: debtAsset, abi: erc20Abi, functionName: "allowance", args: [botAccount.address, poolAddress] });
      if (allowance < debtToRepay) {
        const approvalHash = await walletClient.writeContract({ address: debtAsset, abi: erc20Abi, functionName: "approve", args: [poolAddress, debtToRepay] });
        const approvalReceipt = await publicClient.waitForTransactionReceipt({ hash: approvalHash });
        if (approvalReceipt.status !== "success") throw new Error(`Approval reverted: ${approvalHash}`);
        console.info(`Exact repayment allowance confirmed in ${approvalHash}`);
      }

      try {
        await publicClient.simulateContract({
          account: botAccount,
          address: poolAddress,
          abi: poolAbi,
          functionName: "liquidate",
          args: [borrower, debtAsset, collateralAsset, debtToRepay],
        });
      } catch (error) {
        console.warn(`Liquidation candidate not executable for this asset pair: ${String(error)}`);
        continue;
      }

      const hash = await walletClient.writeContract({
        account: botAccount,
        address: poolAddress,
        abi: poolAbi,
        functionName: "liquidate",
        args: [borrower, debtAsset, collateralAsset, debtToRepay],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`Liquidation reverted: ${hash}`);
      console.info(`Liquidation confirmed: ${hash}`);
      return;
    }
  }
  if (executeLiquidations) console.warn(`No executable liquidation pair found for ${borrower}; check bot token balance, feed status, and allowance.`);
}

async function main() {
  const chainId = await publicClient.getChainId();
  if (chainId !== sepolia.id) throw new Error(`Configured RPC is chain ${chainId}; this bot is restricted to Sepolia (${sepolia.id})`);
  if (!(await publicClient.getBytecode({ address: poolAddress }))) throw new Error("LENDING_POOL_ADDRESS has no contract bytecode on the configured network");
  const configuredAssetSet = new Set(configuredAssets.map((address) => address.toLowerCase()));
  const poolAssets = await publicClient.readContract({ address: poolAddress, abi: poolAbi, functionName: "supportedAssets" });
  if (poolAssets.length !== configuredAssets.length || poolAssets.some((asset) => !configuredAssetSet.has(asset.toLowerCase()))) {
    throw new Error("USDC_ADDRESS/WETH_ADDRESS do not exactly match the pool's supported assets");
  }
  if (executeLiquidations && botAccount) console.warn(`LIVE LIQUIDATION ENABLED for bot wallet ${botAccount.address}; this can spend its test tokens and gas.`);
  else console.info("Dry-run monitor only; no transactions will be sent.");

  let state = await loadState();
  for (;;) {
    try {
      const head = await publicClient.getBlockNumber();
      state = await discoverBorrowers(state, head);
      await saveState(state);
      const assets = poolAssets as readonly Address[];
      for (const address of state.borrowers) await attemptLiquidation(address as Address, assets);
      console.info(`Scanned through block ${state.cursor}; monitoring ${state.borrowers.length} borrower accounts.`);
    } catch (error) {
      console.error("Monitor cycle failed; will retry after the configured interval:", error);
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, pollIntervalMs));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
