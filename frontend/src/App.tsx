
import { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";
import "./App.css";

import USDCAbi from "./abis/MockUSDC.json";
import WETHAbi from "./abis/MockWETH.json";
import PoolAbi from "./abis/LendingPool.json";
import OracleAbi from "./abis/PriceOracle.json";

import {
  CONTRACTS,
  CHAIN_ID,
  CHAIN_NAME,
  NETWORK_CONFIGURED,
  DEPLOYMENT_BLOCK,
  EXPLORER_URL,
  getReadProvider,
  getBrowserProvider,
  getSigner,
  ensureConfiguredNetwork,
} from "./wallet";

const USDC_DECIMALS = 6;
const WETH_DECIMALS = 18;
const ACTIVITY_BLOCK_RANGE = 2_000;
const MAX_ACTIVITY_ROWS = 50;
const ASSETS = [
  { symbol: "USDC", name: "Mock USD Coin", addressKey: "USDC" as const, decimals: USDC_DECIMALS },
  { symbol: "WETH", name: "Mock Wrapped Ether", addressKey: "WETH" as const, decimals: WETH_DECIMALS },
];

async function waitForTransaction(transaction: ethers.TransactionResponse) {
  try {
    return await transaction.wait();
  } catch (error: any) {
    // Ethers reports speed-ups/cancellations as TRANSACTION_REPLACED instead
    // of returning the mined receipt. Surface the actual replacement result.
    if (error?.code === "TRANSACTION_REPLACED" && error.receipt) {
      if (error.cancelled) throw new Error("The transaction was cancelled or replaced in MetaMask.");
      return error.receipt as ethers.TransactionReceipt;
    }
    throw error;
  }
}

function transactionErrorMessage(error: any) {
  if (error?.code === "TRANSACTION_REPLACED" && error.cancelled) {
    return "The transaction was cancelled or replaced in MetaMask.";
  }
  const detail = error?.reason || error?.shortMessage || error?.info?.error?.message || error?.message;
  if (typeof detail === "string" && /already imported/i.test(detail)) {
    return "Anvil has already received this signed transaction. Check MetaMask Activity and the account nonce before retrying; no second transaction was submitted by the app.";
  }
  if (typeof detail === "string" && /execution reverted/i.test(detail)) {
    return `Transaction reverted: ${detail}`;
  }
  return detail || "Transaction failed. Check the network, token balance, allowance, and pool liquidity.";
}

function activityRpcDetail(error: any) {
  return String(error?.info?.error?.message || error?.error?.message || error?.reason || error?.shortMessage || error?.message || "");
}

function activityRangeLimit(error: any) {
  const detail = activityRpcDetail(error);
  const matches = [
    /up to a?\s*(\d+)\s*block range/i,
    /(?:maximum|max)\s+(?:eth_getLogs\s+)?(?:block )?range(?: is)?\s*(?:of|:)?\s*(\d+)\s*blocks?/i,
    /range limited to\s*(\d+)\s*blocks?/i,
  ];
  for (const pattern of matches) {
    const match = detail.match(pattern);
    const limit = match ? Number(match[1]) : 0;
    if (Number.isSafeInteger(limit) && limit > 0) return limit;
  }
  return null;
}

function safeActivityError(error: any) {
  const detail = activityRpcDetail(error).replace(/https?:\/\/[^\s"'<>]+/gi, "[RPC endpoint]");
  if (detail) return detail.slice(0, 260);
  return "The configured read RPC did not return transaction logs.";
}

type Market = {
  symbol: string; name: string; price: number; priceSource: string; supplyApr: number;
  borrowApr: number; supplied: number; borrowed: number; liquidity: number; utilization: number; ltv: number;
  active: boolean; error?: string;
};

function App() {
  const [account, setAccount] = useState("");
  const [chainId, setChainId] = useState<number | null>(null);
  const [usdcBalance, setUsdcBalance] = useState("0");
  const [wethBalance, setWethBalance] = useState("0");
  const [suppliedUSDC, setSuppliedUSDC] = useState("0");
  const [suppliedWETH, setSuppliedWETH] = useState("0");
  const [collateralWETH, setCollateralWETH] = useState("0");
  const [collateralUSDC, setCollateralUSDC] = useState("0");
  const [debtUSDC, setDebtUSDC] = useState("0");
  const [debtWETH, setDebtWETH] = useState("0");
  const [interestUSDC, setInterestUSDC] = useState("0");
  const [interestWETH, setInterestWETH] = useState("0");
  const [healthFactor, setHealthFactor] = useState("—");

  const [debtUsd, setDebtUsd] = useState("0");
  const [capacityUsd, setCapacityUsd] = useState("0");
  const [availableBorrowUsd, setAvailableBorrowUsd] = useState("0");
  const [markets, setMarkets] = useState<Market[]>([]);
  const [marketsLoading, setMarketsLoading] = useState(false);
  const [marketError, setMarketError] = useState("");
  const [positionsLoading, setPositionsLoading] = useState(false);
  const [positionsError, setPositionsError] = useState("");
  const [marketSearch, setMarketSearch] = useState("");
  const [marketSort, setMarketSort] = useState<"symbol" | "supplyApr" | "borrowApr" | "liquidity">("symbol");
  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState("USDC");
  const [activePage, setActivePage] = useState("Overview");

  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<Array<{ hash: string; type: string; asset: string; amount: string; block: number; timestamp: number }>>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const transactionLock = useRef(false);
  const refreshSequence = useRef(0);
  const activitySequence = useRef(0);

  const connected = !!account;
  const correctNetwork = chainId === CHAIN_ID;

  async function connectWallet() {
    try {
      setMessage("Connecting wallet...");
      const provider = await getBrowserProvider();
      await provider.send("eth_requestAccounts", []);
      const signer = await provider.getSigner();
      const address = await signer.getAddress();

      const network = await provider.getNetwork();

      setAccount(address);
      setChainId(Number(network.chainId));
      setMessage(Number(network.chainId) === CHAIN_ID ? "Wallet connected." : `Connected. Switch to ${CHAIN_NAME} to use the markets.`);

    } catch (err: any) {
      setMessage(err?.shortMessage || err?.message || "Connection failed.");
    }
  }

  async function refreshData(user = account) {
    if (!NETWORK_CONFIGURED) return;
    const requestId = ++refreshSequence.current;
    const isCurrent = () => requestId === refreshSequence.current;
    setMarketsLoading(true);
    setMarketError("");
    if (user) {
      setPositionsLoading(true);
      setPositionsError("");
    }

    let provider: ethers.JsonRpcProvider;
    let pool: ethers.Contract;
    try {
      provider = getReadProvider();
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== CHAIN_ID) throw new Error(`Read RPC is on chain ${network.chainId}; expected ${CHAIN_ID}.`);
      const configuredCode = await Promise.all(Object.values(CONTRACTS).map((address) => provider.getCode(address)));
      if (configuredCode.some((code) => code === "0x")) throw new Error("One or more configured contract addresses have no bytecode on the target chain.");
      pool = new ethers.Contract(CONTRACTS.LENDING_POOL, PoolAbi, provider);
      const oracle = new ethers.Contract(CONTRACTS.PRICE_ORACLE, OracleAbi, provider);
      const liveMarkets = await Promise.all(ASSETS.map(async (item): Promise<Market> => {
        try {
          const tokenAddress = CONTRACTS[item.addressKey];
          const [reserve, supplied, borrowed, liquidity, supplyApr, borrowApr, utilization, ltv, price, feed] = await Promise.all([
            pool.reserves(tokenAddress), pool.getTotalSupplied(tokenAddress), pool.getTotalBorrowed(tokenAddress), pool.getAvailableLiquidity(tokenAddress),
            pool.getSupplyAPR(tokenAddress), pool.getBorrowAPR(tokenAddress), pool.utilizationBps(tokenAddress),
            pool.ltvBps(tokenAddress), oracle.getPrice(tokenAddress), oracle.priceFeeds(tokenAddress),
          ]);
          const priceUsd = Number(ethers.formatUnits(price, 8));
          const supplyUnits = Number(ethers.formatUnits(supplied, item.decimals));
          const borrowedUnits = Number(ethers.formatUnits(borrowed, item.decimals));
          const liquidityUnits = Number(ethers.formatUnits(liquidity, item.decimals));
          return {
            symbol: item.symbol, name: item.name, price: priceUsd,
            priceSource: feed === ethers.ZeroAddress ? "Test price" : "Chainlink feed",
            supplyApr: Number(ethers.formatUnits(supplyApr, 18)) * 100,
            borrowApr: Number(ethers.formatUnits(borrowApr, 18)) * 100,
            supplied: supplyUnits * priceUsd, borrowed: borrowedUnits * priceUsd,
            liquidity: liquidityUnits * priceUsd, utilization: Number(utilization) / 100,
            ltv: Number(ltv) / 100, active: Boolean(reserve.active ?? reserve[0]),
          };
        } catch (error: any) {
          return { symbol: item.symbol, name: item.name, price: 0, priceSource: "Unavailable", supplyApr: 0, borrowApr: 0, supplied: 0, borrowed: 0, liquidity: 0, utilization: 0, ltv: 0, active: false, error: error?.shortMessage || error?.message || "Market read failed." };
        }
      }));
      if (isCurrent()) setMarkets(liveMarkets);
    } catch (error: any) {
      if (isCurrent()) {
        setMarkets([]);
        setMarketError(error?.shortMessage || error?.message || "Unable to read market data from the configured RPC.");
        if (user) setPositionsError("Account data could not be loaded because the configured RPC is unavailable.");
        setMarketsLoading(false);
        setPositionsLoading(false);
      }
      return;
    }
    if (isCurrent()) setMarketsLoading(false);
    if (!user) return;

    try {
      const usdc = new ethers.Contract(CONTRACTS.USDC, USDCAbi, provider!);
      const weth = new ethers.Contract(CONTRACTS.WETH, WETHAbi, provider!);
      const [uBalance, wBalance, usdcSupply, wethSupply, wethCollateral, usdcCollateral, usdcDebt, wethDebt, usdcPrincipal, wethPrincipal] = await Promise.all([
        usdc.balanceOf(user), weth.balanceOf(user),
        pool!.suppliedBalance(CONTRACTS.USDC, user), pool!.suppliedBalance(CONTRACTS.WETH, user),
        pool!.collateralBalance(CONTRACTS.WETH, user), pool!.collateralBalance(CONTRACTS.USDC, user),
        pool!.getUserBorrow(user, CONTRACTS.USDC), pool!.getUserBorrow(user, CONTRACTS.WETH),
        pool!.principal(CONTRACTS.USDC, user), pool!.principal(CONTRACTS.WETH, user),
      ]);
      const [debtValue, capacity, available, hf] = await Promise.all([
        pool!.getUserDebtUSD(user), pool!.getBorrowCapacityUSD(user), pool!.getAvailableBorrowUSD(user), pool!.getHealthFactor(user),
      ]);
      if (!isCurrent()) return;
      setUsdcBalance(ethers.formatUnits(uBalance, USDC_DECIMALS));
      setWethBalance(ethers.formatUnits(wBalance, WETH_DECIMALS));
      setSuppliedUSDC(ethers.formatUnits(usdcSupply, USDC_DECIMALS));
      setSuppliedWETH(ethers.formatUnits(wethSupply, WETH_DECIMALS));
      setCollateralWETH(ethers.formatUnits(wethCollateral, WETH_DECIMALS));
      setCollateralUSDC(ethers.formatUnits(usdcCollateral, USDC_DECIMALS));
      setDebtUSDC(ethers.formatUnits(usdcDebt, USDC_DECIMALS));
      setDebtWETH(ethers.formatUnits(wethDebt, WETH_DECIMALS));
      setInterestUSDC(ethers.formatUnits(usdcDebt > usdcPrincipal ? usdcDebt - usdcPrincipal : 0n, USDC_DECIMALS));
      setInterestWETH(ethers.formatUnits(wethDebt > wethPrincipal ? wethDebt - wethPrincipal : 0n, WETH_DECIMALS));
      setDebtUsd(ethers.formatUnits(debtValue, 8));
      setCapacityUsd(ethers.formatUnits(capacity, 8));
      setAvailableBorrowUsd(ethers.formatUnits(available, 8));
      setHealthFactor(hf === ethers.MaxUint256 ? "∞" : ethers.formatUnits(hf, 18));
    } catch (error: any) {
      if (isCurrent()) setPositionsError(error?.shortMessage || error?.message || "Unable to load this wallet's positions.");
    } finally {
      if (isCurrent()) setPositionsLoading(false);
    }
  }

  async function loadActivity(user = account) {
    if (!user || !NETWORK_CONFIGURED) return;
    const requestId = ++activitySequence.current;
    setActivityLoading(true);
    setActivityError("");
    try {
      const provider = getReadProvider();
      const chain = await provider.getNetwork();
      if (Number(chain.chainId) !== CHAIN_ID) throw new Error(`Read RPC is on chain ${chain.chainId}; expected ${CHAIN_ID}.`);
      const pool = new ethers.Contract(CONTRACTS.LENDING_POOL, PoolAbi, provider);
      const latestBlock = await provider.getBlockNumber();
      if (CHAIN_ID === 11155111 && DEPLOYMENT_BLOCK <= 0) {
        throw new Error("VITE_DEPLOYMENT_BLOCK must be set to the Sepolia LendingPool deployment block to scan history safely.");
      }
      if (DEPLOYMENT_BLOCK > latestBlock) {
        throw new Error(`VITE_DEPLOYMENT_BLOCK (${DEPLOYMENT_BLOCK}) is newer than the Sepolia RPC head (${latestBlock}).`);
      }
      // Scan from the configured deployment block. Pages run newest-first and
      // stop only after collecting 50 wallet events, so no blocks are silently
      // omitted when the wallet has fewer than 50 events.
      const historyFloor = DEPLOYMENT_BLOCK;
      const regularEventTopics = [
        "Supplied(address,address,uint256)",
        "Withdrawn(address,address,uint256)",
        "Borrowed(address,address,uint256)",
        "Repaid(address,address,uint256)",
        "CollateralDeposited(address,address,uint256)",
        "CollateralWithdrawn(address,address,uint256)",
        "Liquidated(address,address,address,address,uint256,uint256)",
      ].map((signature) => ethers.id(signature));
      let scanEnd = latestBlock;
      let allLogs: ethers.Log[] = [];
      let rangeSize = ACTIVITY_BLOCK_RANGE;
      while (scanEnd >= historyFloor && allLogs.length < MAX_ACTIVITY_ROWS) {
        const scanStart = Math.max(historyFloor, scanEnd - rangeSize + 1);
        let chunkLogs: ethers.Log[];
        try {
          // A single topic-0 OR filter covers all six user actions plus
          // liquidation. Decode and wallet-filter locally because Liquidated
          // indexes the wallet in two different topic positions.
          chunkLogs = await provider.getLogs({
            address: CONTRACTS.LENDING_POOL,
            fromBlock: scanStart,
            toBlock: scanEnd,
            topics: [regularEventTopics],
          });
        } catch (error) {
          const providerLimit = activityRangeLimit(error);
          const message = activityRpcDetail(error).toLowerCase();
          const isRangeError = providerLimit !== null || message.includes("block range") || message.includes("too many blocks");
          if (!isRangeError || rangeSize <= 1) throw error;
          // Some RPC tiers (including Alchemy Free) enforce a small getLogs
          // range. Adapt to the provider's stated cap and retry the same tail;
          // scanEnd is unchanged, so no blocks are skipped.
          rangeSize = Math.max(1, Math.min(rangeSize - 1, providerLimit ?? Math.floor(rangeSize / 2)));
          continue;
        }
        const walletLogs = chunkLogs.filter((log) => {
          const parsed = pool.interface.parseLog(log);
          if (!parsed) return false;
          if (parsed.name === "Liquidated") {
            return String(parsed.args.liquidator).toLowerCase() === user.toLowerCase()
              || String(parsed.args.borrower).toLowerCase() === user.toLowerCase();
          }
          return String(parsed.args.user).toLowerCase() === user.toLowerCase();
        });
        allLogs = [...allLogs, ...walletLogs];
        scanEnd = scanStart - 1;
      }
      allLogs = [...new Map(allLogs.map((log) => [`${log.transactionHash}-${log.index}`, log])).values()];
      const selectedLogs = allLogs.sort((a, b) => b.blockNumber - a.blockNumber || b.index - a.index).slice(0, MAX_ACTIVITY_ROWS);
      const blockTimestamps = new Map<number, number>();
      for (const blockNumber of new Set(selectedLogs.map((log) => log.blockNumber))) {
        try {
          const block = await provider.getBlock(blockNumber);
          if (block) blockTimestamps.set(blockNumber, block.timestamp);
        } catch {
          // A missing timestamp should not hide an otherwise confirmed event.
        }
      }
      const rows = selectedLogs.map((log) => {
        const parsed = pool.interface.parseLog(log);
        if (!parsed) return null;
        const assetAddress = String(parsed.name === "Liquidated" ? parsed.args.debtAsset : parsed.args.asset);
        const token = assetAddress.toLowerCase() === CONTRACTS.USDC.toLowerCase() ? "USDC" : assetAddress.toLowerCase() === CONTRACTS.WETH.toLowerCase() ? "WETH" : assetAddress.slice(0, 8);
        const decimals = token === "USDC" ? USDC_DECIMALS : WETH_DECIMALS;
        const rawAmount = parsed.name === "Liquidated" ? parsed.args.debtRepaid : parsed.args.amount;
        return { hash: log.transactionHash, type: parsed.name, asset: token, amount: ethers.formatUnits(rawAmount, decimals), block: log.blockNumber, timestamp: blockTimestamps.get(log.blockNumber) ?? 0 };
      }).filter((row): row is NonNullable<typeof row> => row !== null);
      if (requestId === activitySequence.current) setActivity(rows);
    } catch (error) {
      if (requestId === activitySequence.current) {
        setActivity([]);
        const message = String((error as any)?.shortMessage || (error as any)?.message || "").toLowerCase();
        const rpcError = error as any;
        const rpcCode = rpcError?.info?.error?.code ?? rpcError?.error?.code ?? rpcError?.code;
        const rpcDetail = String(rpcError?.info?.error?.message || rpcError?.error?.message || rpcError?.reason || message).toLowerCase();
        const safeDetail = safeActivityError(error);
        // The detail is endpoint-redacted; it is also rendered so the provider
        // failure is actionable rather than masked as a generic coalescing error.
        console.warn("Transaction history request failed", { code: String(rpcCode || "unknown"), detail: safeDetail });
        setActivityError(message.includes("chain")
          ? "Transaction history is unavailable because the read connection is on the wrong network. Switch to Sepolia and refresh."
          : rpcDetail.includes("rate") || rpcDetail.includes("limit") || rpcCode === -32005
            ? `The read RPC rejected the log query: ${safeDetail}`
            : message.includes("deployment_block")
              ? safeDetail
              : `Transaction history could not be loaded: ${safeDetail}`);
      }
    } finally {
      if (requestId === activitySequence.current) setActivityLoading(false);
    }
  }

  async function transact(
    action: "supply" | "withdraw" | "borrow" | "repay" | "depositCollateral" | "withdrawCollateral"
  ) {
    if (transactionLock.current) return;
    if (!NETWORK_CONFIGURED) {
      setMessage("This network has no contract addresses configured. Set the VITE_*_ADDRESS values and reload.");
      return;
    }
    if (!account || !amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      setMessage("Enter a valid amount.");
      return;
    }

    transactionLock.current = true;
    setBusy(true);
    setMessage("Preparing transaction...");

    try {
      const signer = await getSigner();
      const walletNetwork = await signer.provider.getNetwork();
      if (Number(walletNetwork.chainId) !== CHAIN_ID) throw new Error(`Wallet changed network. Switch to ${CHAIN_NAME} and retry.`);

      const tokenAddress =
        asset === "USDC" ? CONTRACTS.USDC : CONTRACTS.WETH;

      const [poolCode, tokenCode] = await Promise.all([
        signer.provider.getCode(CONTRACTS.LENDING_POOL),
        signer.provider.getCode(tokenAddress),
      ]);
      if (poolCode === "0x" || tokenCode === "0x") {
        throw new Error("The configured pool or token has no bytecode on this network. Check the contract addresses and chain.");
      }

      const decimals =
        asset === "USDC" ? USDC_DECIMALS : WETH_DECIMALS;

      const tokenABI =
        asset === "USDC" ? USDCAbi : WETHAbi;

      const token = new ethers.Contract(
        tokenAddress,
        tokenABI,
        signer
      );

      const pool = new ethers.Contract(
        CONTRACTS.LENDING_POOL,
        PoolAbi,
        signer
      );

      const parsedAmount = ethers.parseUnits(amount, decimals);

      if (["supply", "depositCollateral", "repay"].includes(action)) {
        const allowance: bigint = await token.allowance(account, CONTRACTS.LENDING_POOL);
        if (allowance < parsedAmount) {
          setMessage(`Approve ${asset} in MetaMask…`);
          const approval = await token.approve(CONTRACTS.LENDING_POOL, parsedAmount);
          setMessage(`Approval ${approval.hash.slice(0, 10)}… submitted; waiting for confirmation…`);
          const approvalReceipt = await waitForTransaction(approval);
          if (!approvalReceipt || approvalReceipt.status !== 1) throw new Error("Token approval failed or was reverted. No protocol action was sent.");

          // A successful receipt should make the exact requested allowance
          // visible. Verify it before opening a second wallet transaction.
          const confirmedAllowance: bigint = await token.allowance(account, CONTRACTS.LENDING_POOL);
          if (confirmedAllowance < parsedAmount) {
            throw new Error(`Approval confirmed, but ${asset} allowance is still below the requested amount. Refresh the wallet and retry.`);
          }
        }
      }

      let tx;

      setMessage(`Confirm ${actionLabel(action)} in MetaMask…`);

      switch (action) {
        case "supply":
          tx = await pool.supply(tokenAddress, parsedAmount);
          break;

        case "withdraw":
          tx = await pool.withdraw(tokenAddress, parsedAmount);
          break;

        case "borrow":
          tx = await pool.borrow(tokenAddress, parsedAmount);
          break;

        case "repay":
          tx = await pool.repay(tokenAddress, parsedAmount);
          break;

        case "depositCollateral":
          tx = await pool.depositCollateral(
            tokenAddress,
            parsedAmount
          );
          break;

        case "withdrawCollateral":
          tx = await pool.withdrawCollateral(
            tokenAddress,
            parsedAmount
          );
          break;
      }

      setMessage(`Transaction ${tx.hash.slice(0, 10)}… submitted; waiting for confirmation…`);
      const receipt = await waitForTransaction(tx);
      if (!receipt || receipt.status !== 1) throw new Error("Transaction reverted. Your wallet should show the failed transaction details.");

      setMessage("Transaction successful!");
      setAmount("");

      await refreshData(account);
      await loadActivity(account);
    } catch (err: any) {
      console.error(err);

      const code = err?.code;
      setMessage(code === 4001
        ? "Transaction rejected in MetaMask."
        : transactionErrorMessage(err));
    } finally {
      transactionLock.current = false;
      setBusy(false);
    }
  }

  function actionLabel(action: "supply" | "withdraw" | "borrow" | "repay" | "depositCollateral" | "withdrawCollateral") {
    return ({
      supply: "supply", withdraw: "withdraw", borrow: "borrow", repay: "repay",
      depositCollateral: "collateral deposit", withdrawCollateral: "collateral withdrawal",
    })[action];
  }

  function disconnectWallet() {
    setAccount("");
    setMessage("Wallet disconnected from this app.");
  }

  useEffect(() => {
    if (!window.ethereum) return;

    const handleAccounts = (accounts: string[]) => {
      if (accounts.length === 0) {
        setAccount("");
      } else {
        setAccount(accounts[0]);
      }
    };

    const handleChain = (chain: string) => {
      setChainId(parseInt(chain, 16));
    };

    window.ethereum.on?.("accountsChanged", handleAccounts);
    window.ethereum.on?.("chainChanged", handleChain);

    return () => {
      window.ethereum?.removeListener?.(
        "accountsChanged",
        handleAccounts
      );
      window.ethereum?.removeListener?.(
        "chainChanged",
        handleChain
      );
    };
  }, []);

  useEffect(() => {
    if (!NETWORK_CONFIGURED) return;
    refreshData(account && correctNetwork ? account : "");
    if (account && correctNetwork) loadActivity(account);
  }, [account, correctNetwork]);

  const shortAddress = account
    ? `${account.slice(0, 6)}...${account.slice(-4)}`
    : "";

  const pageDescription: Record<string, string> = {
    Overview: "Manage your supply, collateral and borrowing positions.",
    Markets: "Explore the assets available in Mini Aave.",
    "Supply & Borrow": "Manage deposits, collateral and debt.",
    Portfolio: "Review your wallet and protocol positions.",
    Transactions: "On-chain activity recorded by the lending pool.",
  };

  const navItems = ["Overview", "Markets", "Supply & Borrow", "Portfolio", "Transactions"];

  const validMarkets = markets.filter((market) => !market.error && market.active);
  const totalSuppliedUsd = validMarkets.reduce((sum, market) => sum + market.supplied, 0);
  const totalBorrowedUsd = validMarkets.reduce((sum, market) => sum + market.borrowed, 0);
  const availableLiquidityUsd = validMarkets.reduce((sum, market) => sum + market.liquidity, 0);
  const marketTotalsAvailable = validMarkets.length === ASSETS.length;
  const protocolUtilization = totalSuppliedUsd > 0 ? totalBorrowedUsd / totalSuppliedUsd * 100 : 0;
  const usdcMarket = markets.find((market) => market.symbol === "USDC");
  const wethMarket = markets.find((market) => market.symbol === "WETH");
  const portfolioPricesAvailable = Boolean(usdcMarket && wethMarket && !usdcMarket.error && !wethMarket.error);
  const usdcPrice = portfolioPricesAvailable ? usdcMarket!.price : 0;
  const wethPrice = portfolioPricesAvailable ? wethMarket!.price : 0;
  const formatMarketMetric = (value: number) => marketsLoading ? "Loading…" : marketTotalsAvailable ? `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} USD` : "Unavailable";
  const displayedMarkets = markets
    .filter((market) => `${market.symbol} ${market.name}`.toLowerCase().includes(marketSearch.toLowerCase()))
    .sort((a, b) => marketSort === "symbol" ? a.symbol.localeCompare(b.symbol) : (b[marketSort] ?? 0) - (a[marketSort] ?? 0));
  const netPositionUsd = (Number(suppliedUSDC) + Number(collateralUSDC) - Number(debtUSDC)) * usdcPrice +
    (Number(suppliedWETH) + Number(collateralWETH) - Number(debtWETH)) * wethPrice;
  const accruedInterestUsd = Number(interestUSDC) * usdcPrice + Number(interestWETH) * wethPrice;
  const formatUserUsd = (value: number) => positionsLoading ? "Loading…" : positionsError || !portfolioPricesAvailable ? "Unavailable" : `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const renderMarketTable = () => <section className="positions-section">
    <div className="section-heading"><div><h2>Markets</h2><p>Current reserve snapshots from the configured RPC and oracle.</p></div></div>
    <div className="market-controls"><input aria-label="Search markets" placeholder="Search assets" value={marketSearch} onChange={(event) => setMarketSearch(event.target.value)} /><label>Sort by <select value={marketSort} onChange={(event) => setMarketSort(event.target.value as typeof marketSort)}><option value="symbol">Asset</option><option value="supplyApr">Supply APR</option><option value="borrowApr">Borrow APR</option><option value="liquidity">Liquidity</option></select></label></div>
    <div className="action-panel activity-table-wrap"><table className="activity-table market-table"><thead><tr><th>Asset</th><th>Price</th><th>Supply APR</th><th>Borrow APR</th><th>Supplied</th><th>Borrowed</th><th>Liquidity</th><th>Utilization</th><th>LTV</th><th>Status</th><th /></tr></thead><tbody>
      {displayedMarkets.map((market) => <tr key={market.symbol}><td><strong>{market.symbol}</strong><small className="market-subtitle">{market.name} · test asset</small></td>{market.error ? <td colSpan={9} className="market-error" title={market.error}>Unavailable · {market.error.slice(0, 90)}</td> : <><td>${market.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}<small className="market-subtitle">{market.priceSource}</small></td><td className="apy-positive">{market.supplyApr.toFixed(2)}%</td><td>{market.borrowApr.toFixed(2)}%</td><td>${market.supplied.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>${market.borrowed.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>${market.liquidity.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>{market.utilization.toFixed(1)}%</td><td>{market.ltv.toFixed(0)}%</td><td>{market.active ? "Active" : "Inactive"}</td></>}<td><button className="table-action" disabled={!market.active || !!market.error} onClick={() => { setAsset(market.symbol); setActivePage("Supply & Borrow"); }}>Manage</button></td></tr>)}
    </tbody></table>{marketsLoading && <p className="stat-foot">Loading reserve data from configured RPC…</p>}{marketError && <p className="error-foot">{marketError}</p>}{!marketsLoading && !marketError && displayedMarkets.length === 0 && <p className="stat-foot">No matching markets were found.</p>}</div>
  </section>;

  const renderAnalytics = () => <div className="analytics-grid">
    <section className="position-card"><div className="section-heading"><div><h2>Reserve utilization</h2><p>Borrowed value as a share of supplied value.</p></div></div>{validMarkets.map((market) => <div className="chart-row" key={`util-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track"><span style={{ width: `${Math.min(100, market.utilization)}%` }} /></div><strong>{market.utilization.toFixed(1)}%</strong></div>)}{validMarkets.length === 0 && <p className="stat-foot">Utilization is unavailable until market reads succeed.</p>}</section>
    <section className="position-card"><div className="section-heading"><div><h2>Supplied vs borrowed</h2><p>Current USD values returned by the reserves.</p></div></div>{validMarkets.map((market) => <div className="chart-row" key={`balance-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track split"><span style={{ width: `${market.supplied > 0 ? Math.min(100, market.borrowed / market.supplied * 100) : 0}%` }} /></div><strong>${market.borrowed.toLocaleString(undefined, { maximumFractionDigits: 0 })} / ${market.supplied.toLocaleString(undefined, { maximumFractionDigits: 0 })}</strong></div>)}</section>
    <section className="position-card"><div className="section-heading"><div><h2>Supply allocation</h2><p>Share of current supplied value by asset.</p></div></div>{validMarkets.map((market) => <div className="chart-row" key={`allocation-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track"><span style={{ width: `${totalSuppliedUsd > 0 ? Math.min(100, market.supplied / totalSuppliedUsd * 100) : 0}%` }} /></div><strong>{totalSuppliedUsd > 0 ? (market.supplied / totalSuppliedUsd * 100).toFixed(1) : "0.0"}%</strong></div>)}</section>
  </div>;

  const renderManagePanel = () => <section className="manage-section">
    <div className="section-heading"><div><h2>Manage assets</h2><p>Supply, withdraw, borrow or repay</p></div></div>
    <div className="action-panel"><div className="asset-selector">
      <button className={asset === 'USDC' ? 'asset-tab active' : 'asset-tab'} onClick={() => setAsset('USDC')}><span className="token-mini usdc">$</span> USDC</button>
      <button className={asset === 'WETH' ? 'asset-tab active' : 'asset-tab'} onClick={() => setAsset('WETH')}><span className="token-mini weth">Ξ</span> WETH</button>
    </div><div className="amount-input"><label>Amount</label><input type="number" min="0" step="any" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} /><span className="input-unit">{asset}</span></div>
      <div className="actions-grid"><button disabled={busy} onClick={() => transact('supply')}>Supply</button><button disabled={busy} onClick={() => transact('withdraw')}>Withdraw</button><button disabled={busy} onClick={() => transact('borrow')}>Borrow</button><button disabled={busy} onClick={() => transact('repay')}>Repay</button><button disabled={busy} onClick={() => transact('depositCollateral')}>Deposit collateral</button><button disabled={busy} onClick={() => transact('withdrawCollateral')}>Withdraw collateral</button></div></div></section>;

  const formatUserAmount = (value: string, decimals: number, symbol: string) => positionsLoading ? "Loading…" : positionsError ? "Unavailable" : `${Number(value).toFixed(decimals)} ${symbol}`;

  const renderPositions = () => <section className="positions-section"><div className="section-heading"><div><h2>Your positions</h2><p>Wallet balances, supplied assets, collateral and debt read from the configured chain.</p></div></div>{positionsError && <p className="error-foot">{positionsError}</p>}<div className="position-grid">
    <article className="position-card"><div className="token-heading"><div className="token-icon usdc-icon">$</div><div><strong>Mock USD Coin</strong><small>USDC</small></div></div><div className="position-row"><span>Wallet balance</span><strong>{formatUserAmount(usdcBalance, 2, "USDC")}</strong></div><div className="position-row"><span>Supplied</span><strong>{formatUserAmount(suppliedUSDC, 2, "USDC")}</strong></div><div className="position-row"><span>Collateral</span><strong>{formatUserAmount(collateralUSDC, 2, "USDC")}</strong></div><div className="position-row"><span>Borrowed</span><strong>{formatUserAmount(debtUSDC, 2, "USDC")}</strong></div></article>
    <article className="position-card"><div className="token-heading"><div className="token-icon weth-icon">Ξ</div><div><strong>Mock Wrapped Ether</strong><small>WETH</small></div></div><div className="position-row"><span>Wallet balance</span><strong>{formatUserAmount(wethBalance, 4, "WETH")}</strong></div><div className="position-row"><span>Supplied</span><strong>{formatUserAmount(suppliedWETH, 4, "WETH")}</strong></div><div className="position-row"><span>Collateral</span><strong>{formatUserAmount(collateralWETH, 4, "WETH")}</strong></div><div className="position-row"><span>Borrowed</span><strong>{formatUserAmount(debtWETH, 4, "WETH")}</strong></div></article>
  </div></section>;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div><strong>MINI AAVE</strong><small>MARKETS</small></div></div>
        <div className="sidebar-label">PROTOCOL</div>
        <nav>{navItems.map(item => <button key={item} className={`nav-link ${activePage === item ? 'active' : ''}`} onClick={() => setActivePage(item)}><span className="nav-symbol">{item === 'Overview' ? '◈' : item === 'Markets' ? '⌁' : item === 'Supply & Borrow' ? '↗' : '▤'}</span>{item}</button>)}</nav>
        <div className="sidebar-bottom"><div className="network-card"><span className="online-dot" /><div><strong>{CHAIN_NAME}</strong><small>Chain ID {CHAIN_ID}</small></div></div><div className="sidebar-note">MINI AAVE <span>v1.0</span></div></div>
      </aside>
      <div className="main-area">
        <header className="topbar"><div className="topbar-title"><span>{activePage}</span><small>{pageDescription[activePage]}</small></div><div className="top-actions"><div className="network-pill"><span className="online-dot" /> {CHAIN_NAME}</div><button className="wallet-button" onClick={connected ? disconnectWallet : connectWallet}>{connected ? shortAddress : 'Connect wallet'}<span className="wallet-glyph">⌁</span></button></div></header>
        <main className="page-content">
          <section className="welcome-row"><div><div className="eyebrow">MINI AAVE</div><h1>{activePage}</h1><p>{pageDescription[activePage]}</p></div><button className="refresh-button" onClick={() => refreshData(connected && correctNetwork ? account : "")}>↻ Refresh</button></section>
          {!connected && <section className="connect-panel"><div className="connect-icon">⌁</div><h2>Connect your wallet</h2><p>Browse live markets without connecting. Connect MetaMask to view positions and interact with the pool.</p><button className="primary-button" onClick={connectWallet}>Connect wallet</button></section>}
          {!NETWORK_CONFIGURED && <section className="connect-panel warning"><h2>Network configuration incomplete</h2><p>Set all contract addresses for chain {CHAIN_ID} in the frontend environment before interacting.</p></section>}
          {connected && !correctNetwork && <section className="connect-panel warning"><h2>Switch network</h2><p>Connect to {CHAIN_NAME} (Chain ID {CHAIN_ID}) to continue.</p><button className="primary-button" onClick={() => ensureConfiguredNetwork().catch((error) => setMessage(error?.shortMessage || error?.message || "Network switch failed."))}>Switch network</button></section>}

          {NETWORK_CONFIGURED && activePage === 'Overview' && <>
            <section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>Total supplied</span></div><h2>{formatMarketMetric(totalSuppliedUsd)}</h2><div className="stat-foot">Live reserve balances</div></article><article className="stat-card"><div className="stat-top"><span>Total borrowed</span></div><h2>{formatMarketMetric(totalBorrowedUsd)}</h2><div className="stat-foot">Live indexed debt</div></article><article className="stat-card"><div className="stat-top"><span>Available liquidity</span></div><h2>{formatMarketMetric(availableLiquidityUsd)}</h2><div className="stat-foot">On-chain available reserves</div></article><article className="stat-card"><div className="stat-top"><span>Protocol utilization</span></div><h2>{marketsLoading ? "Loading…" : marketTotalsAvailable ? `${protocolUtilization.toFixed(1)}%` : "Unavailable"}</h2><div className="stat-foot">Borrowed / supplied value</div></article></section>
            {connected && correctNetwork && <section className="position-card overview-user"><div className="section-heading"><div><h2>Your account</h2><p>Current positions and risk from the lending pool.</p></div></div><div className="position-row"><span>Debt</span><strong>{formatUserUsd(Number(debtUsd))}</strong></div><div className="position-row"><span>Available borrow capacity</span><strong>{formatUserUsd(Number(availableBorrowUsd))}</strong></div><div className="position-row"><span>Health factor</span><strong>{positionsLoading ? "Loading…" : positionsError ? "Unavailable" : healthFactor}</strong></div></section>}
            {renderAnalytics()}{renderMarketTable()}{connected && correctNetwork && renderPositions()}{connected && correctNetwork && renderManagePanel()}
          </>}
          {NETWORK_CONFIGURED && activePage === 'Markets' && renderMarketTable()}

          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Supply & Borrow' && <>{renderPositions()}{renderManagePanel()}</>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Portfolio' && <><section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>USDC supplied</span></div><h2>{formatUserAmount(suppliedUSDC, 2, "USDC")}</h2></article><article className="stat-card"><div className="stat-top"><span>WETH supplied</span></div><h2>{formatUserAmount(suppliedWETH, 4, "WETH")}</h2></article><article className="stat-card"><div className="stat-top"><span>WETH collateral</span></div><h2>{formatUserAmount(collateralWETH, 4, "WETH")}</h2></article></section>{renderPositions()}<section className="position-card"><div className="section-heading"><div><h2>Risk overview</h2><p>Health factor</p></div></div><h2 className="health-value">{positionsLoading ? "Loading…" : positionsError ? "Unavailable" : healthFactor === '∞' ? '∞' : Number(healthFactor) > 0 ? Number(healthFactor).toFixed(3) : healthFactor}</h2><p className="stat-foot">{healthFactor === '∞' ? 'No outstanding debt recorded' : 'Positions below 1.0 may be liquidated.'}</p></section></>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Transactions' && <section className="positions-section"><div className="section-heading"><div><h2>On-chain activity</h2><p>Confirmed pool events for this wallet, read directly from the configured chain.</p></div><button className="table-action" onClick={() => void loadActivity(account)} disabled={activityLoading}>{activityLoading ? "Refreshing…" : "Refresh"}</button></div>{activityLoading && <p className="stat-foot">Loading recent pool events…</p>}{activityError && <p className="error-foot">{activityError}</p>}<div className="action-panel activity-table-wrap"><table className="activity-table"><thead><tr><th>Action</th><th>Asset</th><th>Amount</th><th>Status</th><th>Time</th><th>Transaction</th></tr></thead><tbody>{activity.map((row) => <tr key={`${row.hash}-${row.type}`}><td>{row.type.replace("Collateral", "Collateral ")}</td><td>{row.asset}</td><td>{Number(row.amount).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td><td><span className="status-confirmed">Confirmed</span></td><td>{row.timestamp ? new Date(row.timestamp * 1000).toLocaleString() : `Block ${row.block}`}</td><td>{EXPLORER_URL ? <a href={`${EXPLORER_URL}/tx/${row.hash}`} target="_blank" rel="noreferrer">{row.hash.slice(0, 8)}…</a> : <span title={row.hash}>{row.hash.slice(0, 8)}…</span>}</td></tr>)}</tbody></table>{!activityLoading && !activityError && activity.length === 0 && <p className="stat-foot">No matching transactions have been recorded since the configured LendingPool deployment block.</p>}</div></section>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Portfolio' && <section className="position-card"><div className="section-heading"><div><h2>Borrowing capacity</h2><p>Calculated by the pool using configured oracle prices.</p></div></div><div className="position-row"><span>Debt value</span><strong>{formatUserUsd(Number(debtUsd))}</strong></div><div className="position-row"><span>Total capacity</span><strong>{formatUserUsd(Number(capacityUsd))}</strong></div><div className="position-row"><span>Available to borrow</span><strong>{formatUserUsd(Number(availableBorrowUsd))}</strong></div><div className="position-row"><span>Accrued interest</span><strong>{formatUserUsd(accruedInterestUsd)}</strong></div><div className="position-row"><span>Net position value</span><strong>{formatUserUsd(netPositionUsd)}</strong></div><p className="stat-foot">Health factor: {positionsLoading || positionsError ? "Unavailable" : healthFactor}. Positions below 1.0 may be liquidated.</p></section>}
          {message && <div className="status-message"><span className={busy ? 'loading-dot' : ''} />{message}</div>}
          <footer className="footer"><span>MINI AAVE</span><span>USDC / WETH</span></footer>
        </main>
      </div>
    </div>
  );
}
export default App;
