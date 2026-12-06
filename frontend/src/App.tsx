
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
  getBrowserProvider,
  getSigner,
  ensureConfiguredNetwork,
} from "./wallet";

const USDC_DECIMALS = 6;
const WETH_DECIMALS = 18;
const ASSETS = [
  { symbol: "USDC", name: "Mock USD Coin", addressKey: "USDC" as const, decimals: USDC_DECIMALS },
  { symbol: "WETH", name: "Mock Wrapped Ether", addressKey: "WETH" as const, decimals: WETH_DECIMALS },
];

type Market = {
  symbol: string; name: string; price: number; priceSource: string; supplyApy: number;
  borrowApy: number; supplied: number; borrowed: number; liquidity: number; utilization: number; ltv: number;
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
  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState("USDC");
  const [activePage, setActivePage] = useState("Overview");

  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<Array<{ hash: string; type: string; asset: string; amount: string; block: number; timestamp: number }>>([]);
  const transactionLock = useRef(false);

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
    if (!user || !window.ethereum || !NETWORK_CONFIGURED) return;

    try {
      const provider = await getBrowserProvider();
      const currentNetwork = await provider.getNetwork();
      if (Number(currentNetwork.chainId) !== CHAIN_ID) {
        setMarkets([]);
        setMarketsLoading(false);
        return;
      }

      const usdc = new ethers.Contract(
        CONTRACTS.USDC,
        USDCAbi,
        provider
      );

      const weth = new ethers.Contract(
        CONTRACTS.WETH,
        WETHAbi,
        provider
      );

      const pool = new ethers.Contract(
        CONTRACTS.LENDING_POOL,
        PoolAbi,
        provider
      );
      const oracle = new ethers.Contract(CONTRACTS.PRICE_ORACLE, OracleAbi, provider);

      setMarketsLoading(true);
      const liveMarkets = await Promise.all(ASSETS.map(async (item) => {
        const tokenAddress = CONTRACTS[item.addressKey];
        const [supplied, borrowed, liquidity, supplyApy, borrowApy, utilization, ltv, price, feed] = await Promise.all([
          pool.getTotalSupplied(tokenAddress), pool.getTotalBorrowed(tokenAddress), pool.getAvailableLiquidity(tokenAddress),
          pool.getSupplyAPY(tokenAddress), pool.getBorrowAPY(tokenAddress), pool.utilizationBps(tokenAddress),
          pool.ltvBps(tokenAddress), oracle.getPrice(tokenAddress), oracle.priceFeeds(tokenAddress),
        ]);
        const priceUsd = Number(ethers.formatUnits(price, 8));
        const supplyUnits = Number(ethers.formatUnits(supplied, item.decimals));
        const borrowedUnits = Number(ethers.formatUnits(borrowed, item.decimals));
        const liquidityUnits = Number(ethers.formatUnits(liquidity, item.decimals));
        return {
          symbol: item.symbol, name: item.name, price: priceUsd,
          priceSource: feed === ethers.ZeroAddress ? "Test price" : "Chainlink feed",
          supplyApy: Number(ethers.formatUnits(supplyApy, 18)) * 100,
          borrowApy: Number(ethers.formatUnits(borrowApy, 18)) * 100,
          supplied: supplyUnits * priceUsd, borrowed: borrowedUnits * priceUsd,
          liquidity: liquidityUnits * priceUsd, utilization: Number(utilization) / 100,
          ltv: Number(ltv) / 100,
        };
      }));
      setMarkets(liveMarkets);
      setMarketsLoading(false);

      const [uBalance, wBalance] = await Promise.all([
        usdc.balanceOf(user),
        weth.balanceOf(user),
      ]);

      setUsdcBalance(
        ethers.formatUnits(uBalance, USDC_DECIMALS)
      );

      setWethBalance(
        ethers.formatUnits(wBalance, WETH_DECIMALS)
      );

      // Pool accounting balances
      const [usdcSupply, wethSupply, wethCollateral, usdcCollateral, usdcDebt, wethDebt, usdcPrincipal, wethPrincipal] =
        await Promise.all([
          pool.suppliedBalance(CONTRACTS.USDC, user),
          pool.suppliedBalance(CONTRACTS.WETH, user),
          pool.collateralBalance(CONTRACTS.WETH, user),
          pool.collateralBalance(CONTRACTS.USDC, user),
          pool.getUserBorrow(user, CONTRACTS.USDC),
          pool.getUserBorrow(user, CONTRACTS.WETH),
          pool.principal(CONTRACTS.USDC, user),
          pool.principal(CONTRACTS.WETH, user),
        ]);

      setSuppliedUSDC(
        ethers.formatUnits(usdcSupply, USDC_DECIMALS)
      );

      setSuppliedWETH(
        ethers.formatUnits(wethSupply, WETH_DECIMALS)
      );

      setCollateralWETH(
        ethers.formatUnits(wethCollateral, WETH_DECIMALS)
      );
      setCollateralUSDC(ethers.formatUnits(usdcCollateral, USDC_DECIMALS));
      setDebtUSDC(ethers.formatUnits(usdcDebt, USDC_DECIMALS));
      setDebtWETH(ethers.formatUnits(wethDebt, WETH_DECIMALS));
      setInterestUSDC(ethers.formatUnits(usdcDebt > usdcPrincipal ? usdcDebt - usdcPrincipal : 0n, USDC_DECIMALS));
      setInterestWETH(ethers.formatUnits(wethDebt > wethPrincipal ? wethDebt - wethPrincipal : 0n, WETH_DECIMALS));

      const [debtValue, capacity, available] = await Promise.all([
        pool.getUserDebtUSD(user),
        pool.getBorrowCapacityUSD(user),
        pool.getAvailableBorrowUSD(user),
      ]);
      setDebtUsd(ethers.formatUnits(debtValue, 8));
      setCapacityUsd(ethers.formatUnits(capacity, 8));
      setAvailableBorrowUsd(ethers.formatUnits(available, 8));

      // Health factor
      try {
        const hf = await pool.getHealthFactor(user);

        if (hf === ethers.MaxUint256) {
          setHealthFactor("∞");
        } else {
          setHealthFactor(
            ethers.formatUnits(hf, 18)
          );
        }
      } catch {
        setHealthFactor("Unavailable");
      }
    } catch (err: any) {
      console.error(err);
      setMarketsLoading(false);
      setMessage(
        "Unable to load balances. Verify the deployed contracts and network."
      );
    }
  }

  async function loadActivity(user = account) {
    if (!user || !window.ethereum || !NETWORK_CONFIGURED) return;
    try {
      const provider = await getBrowserProvider();
      const pool = new ethers.Contract(CONTRACTS.LENDING_POOL, PoolAbi, provider);
      const userTopic = ethers.zeroPadValue(user, 32);
      const events = [
        ["Supplied", "Supplied(address,address,uint256)", 1],
        ["Withdrawn", "Withdrawn(address,address,uint256)", 1],
        ["Borrowed", "Borrowed(address,address,uint256)", 1],
        ["Repaid", "Repaid(address,address,uint256)", 1],
        ["CollateralDeposited", "CollateralDeposited(address,address,uint256)", 1],
        ["CollateralWithdrawn", "CollateralWithdrawn(address,address,uint256)", 1],
        ["Liquidated", "Liquidated(address,address,address,address,uint256,uint256)", 1],
      ] as const;
      const logs = await Promise.all(events.map(([, signature, topicIndex]) =>
        provider.getLogs({ address: CONTRACTS.LENDING_POOL, fromBlock: DEPLOYMENT_BLOCK, toBlock: "latest", topics: [ethers.id(signature), topicIndex === 1 ? userTopic : null] })
      ));
      const liquidationsAsBorrower = await provider.getLogs({ address: CONTRACTS.LENDING_POOL, fromBlock: DEPLOYMENT_BLOCK, toBlock: "latest", topics: [ethers.id("Liquidated(address,address,address,address,uint256,uint256)"), null, userTopic] });
      const allLogs = [...logs.flat(), ...liquidationsAsBorrower];
      const rows = (await Promise.all(allLogs.map(async (log) => {
        const parsed = pool.interface.parseLog(log);
        if (!parsed) return [];
        const assetAddress = String(parsed.name === "Liquidated" ? parsed.args.debtAsset : parsed.args.asset);
        const token = assetAddress.toLowerCase() === CONTRACTS.USDC.toLowerCase() ? "USDC" : assetAddress.toLowerCase() === CONTRACTS.WETH.toLowerCase() ? "WETH" : assetAddress.slice(0, 8);
        const decimals = token === "USDC" ? USDC_DECIMALS : WETH_DECIMALS;
        const block = await provider.getBlock(log.blockNumber);
        const rawAmount = parsed.name === "Liquidated" ? parsed.args.debtRepaid : parsed.args.amount;
        return [{ hash: log.transactionHash, type: parsed.name, asset: token, amount: ethers.formatUnits(rawAmount, decimals), block: log.blockNumber, timestamp: block?.timestamp ?? 0 }];
      }))).flat().sort((a, b) => b.block - a.block).slice(0, 50);
      setActivity(rows);
    } catch (error) {
      console.warn("Could not load on-chain activity", error);
      setActivity([]);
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
          setMessage("Waiting for approval confirmation…");
          const approvalReceipt = await approval.wait();
          if (!approvalReceipt || approvalReceipt.status !== 1) throw new Error("Token approval failed or was reverted. No protocol action was sent.");
        }
      }

      let tx;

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

      setMessage("Confirm the transaction in MetaMask…");
      const receipt = await tx.wait();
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
        : err?.reason || err?.shortMessage || err?.info?.error?.message || err?.message || "Transaction failed. Check the network, token balance, allowance, and pool liquidity.");
    } finally {
      transactionLock.current = false;
      setBusy(false);
    }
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
    if (account && correctNetwork) {
      refreshData(account);
      loadActivity(account);
    }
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

  const totalSuppliedUsd = markets.reduce((sum, market) => sum + market.supplied, 0);
  const totalBorrowedUsd = markets.reduce((sum, market) => sum + market.borrowed, 0);
  const availableLiquidityUsd = markets.reduce((sum, market) => sum + market.liquidity, 0);
  const protocolUtilization = totalSuppliedUsd > 0 ? totalBorrowedUsd / totalSuppliedUsd * 100 : 0;
  const usdcPrice = markets.find((market) => market.symbol === "USDC")?.price ?? 0;
  const wethPrice = markets.find((market) => market.symbol === "WETH")?.price ?? 0;
  const netPositionUsd = (Number(suppliedUSDC) + Number(collateralUSDC) - Number(debtUSDC)) * usdcPrice +
    (Number(suppliedWETH) + Number(collateralWETH) - Number(debtWETH)) * wethPrice;
  const accruedInterestUsd = Number(interestUSDC) * usdcPrice + Number(interestWETH) * wethPrice;

  const renderMarketTable = () => <section className="positions-section"><div className="section-heading"><div><h2>Markets</h2><p>Live reserve data from the configured contracts and oracle.</p></div></div><div className="action-panel activity-table-wrap"><table className="activity-table market-table"><thead><tr><th>Asset</th><th>Price</th><th>Supply APY</th><th>Borrow APY</th><th>Supplied</th><th>Borrowed</th><th>Liquidity</th><th>Utilization</th><th>LTV</th><th /></tr></thead><tbody>{markets.map((market) => <tr key={market.symbol}><td><strong>{market.symbol}</strong><small className="market-subtitle">{market.name} · test asset</small></td><td>${market.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}<small className="market-subtitle">{market.priceSource}</small></td><td className="apy-positive">{market.supplyApy.toFixed(2)}%</td><td>{market.borrowApy.toFixed(2)}%</td><td>${market.supplied.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>${market.borrowed.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>${market.liquidity.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td><td>{market.utilization.toFixed(1)}%</td><td>{market.ltv.toFixed(0)}%</td><td><button className="table-action" onClick={() => { setAsset(market.symbol); setActivePage("Supply & Borrow"); }}>Manage</button></td></tr>)}</tbody></table>{marketsLoading && <p className="stat-foot">Loading reserve data from chain…</p>}{!marketsLoading && markets.length === 0 && <p className="stat-foot">No configured markets were returned. Check the network, addresses and oracle feeds.</p>}</div></section>;

  const renderAnalytics = () => <div className="analytics-grid"><section className="position-card"><div className="section-heading"><div><h2>Reserve utilization</h2><p>Borrowed value as a share of supplied value.</p></div></div>{markets.map((market) => <div className="chart-row" key={`util-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track"><span style={{ width: `${Math.min(100, market.utilization)}%` }} /></div><strong>{market.utilization.toFixed(1)}%</strong></div>)}</section><section className="position-card"><div className="section-heading"><div><h2>Supplied vs borrowed</h2><p>Current USD values returned by the reserves.</p></div></div>{markets.map((market) => <div className="chart-row" key={`balance-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track split"><span style={{ width: `${market.supplied > 0 ? Math.min(100, market.borrowed / market.supplied * 100) : 0}%` }} /></div><strong>${market.borrowed.toLocaleString(undefined, { maximumFractionDigits: 0 })} / ${market.supplied.toLocaleString(undefined, { maximumFractionDigits: 0 })}</strong></div>)}</section><section className="position-card"><div className="section-heading"><div><h2>Supply allocation</h2><p>Share of current supplied value by asset.</p></div></div>{markets.map((market) => <div className="chart-row" key={`allocation-${market.symbol}`}><span>{market.symbol}</span><div className="chart-track"><span style={{ width: `${totalSuppliedUsd > 0 ? Math.min(100, market.supplied / totalSuppliedUsd * 100) : 0}%` }} /></div><strong>{totalSuppliedUsd > 0 ? (market.supplied / totalSuppliedUsd * 100).toFixed(1) : "0.0"}%</strong></div>)}</section></div>;

  const renderManagePanel = () => <section className="manage-section">
    <div className="section-heading"><div><h2>Manage assets</h2><p>Supply, withdraw, borrow or repay</p></div></div>
    <div className="action-panel"><div className="asset-selector">
      <button className={asset === 'USDC' ? 'asset-tab active' : 'asset-tab'} onClick={() => setAsset('USDC')}><span className="token-mini usdc">$</span> USDC</button>
      <button className={asset === 'WETH' ? 'asset-tab active' : 'asset-tab'} onClick={() => setAsset('WETH')}><span className="token-mini weth">Ξ</span> WETH</button>
    </div><div className="amount-input"><label>Amount</label><input type="number" min="0" step="any" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} /><span className="input-unit">{asset}</span></div>
      <div className="actions-grid"><button disabled={busy} onClick={() => transact('supply')}>Supply</button><button disabled={busy} onClick={() => transact('withdraw')}>Withdraw</button><button disabled={busy} onClick={() => transact('borrow')}>Borrow</button><button disabled={busy} onClick={() => transact('repay')}>Repay</button><button disabled={busy} onClick={() => transact('depositCollateral')}>Deposit collateral</button><button disabled={busy} onClick={() => transact('withdrawCollateral')}>Withdraw collateral</button></div></div></section>;

  const renderPositions = () => <section className="positions-section"><div className="section-heading"><div><h2>Your positions</h2><p>Balances and assets held in the protocol</p></div></div><div className="position-grid">
    <article className="position-card"><div className="token-heading"><div className="token-icon usdc-icon">$</div><div><strong>USD Coin</strong><small>USDC</small></div></div><div className="position-row"><span>Wallet balance</span><strong>{Number(usdcBalance).toFixed(2)} USDC</strong></div><div className="position-row"><span>Supplied</span><strong>{Number(suppliedUSDC).toFixed(2)} USDC</strong></div></article>
    <article className="position-card"><div className="token-heading"><div className="token-icon weth-icon">Ξ</div><div><strong>Wrapped Ether</strong><small>WETH</small></div></div><div className="position-row"><span>Wallet balance</span><strong>{Number(wethBalance).toFixed(4)} WETH</strong></div><div className="position-row"><span>Supplied</span><strong>{Number(suppliedWETH).toFixed(4)} WETH</strong></div><div className="position-row"><span>Collateral</span><strong>{Number(collateralWETH).toFixed(4)} WETH</strong></div></article>
  </div></section>;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark">M</div><div><strong>MINI AAVE</strong><small>MARKETS</small></div></div>
        <div className="sidebar-label">PROTOCOL</div>
        <nav>{navItems.map(item => <button key={item} className={`nav-link ${activePage === item ? 'active' : ''}`} onClick={() => setActivePage(item)}><span className="nav-symbol">{item === 'Overview' ? '◈' : item === 'Markets' ? '⌁' : item === 'Supply & Borrow' ? '↗' : '▤'}</span>{item}</button>)}</nav>
        <div className="sidebar-bottom"><div className="network-card"><span className="online-dot" /><div><strong>{CHAIN_NAME}</strong><small>Chain ID {CHAIN_ID}</small></div></div><div className="sidebar-note">MINI AAVE <span>v1.0</span></div></div>
      </aside>
      <div className="main-area">
        <header className="topbar"><div className="topbar-title"><span>{activePage}</span><small>{pageDescription[activePage]}</small></div><div className="top-actions"><div className="network-pill"><span className="online-dot" /> {CHAIN_NAME}</div><button className="wallet-button" onClick={connected ? disconnectWallet : connectWallet}>{connected ? shortAddress : 'Connect wallet'}<span className="wallet-glyph">⌁</span></button></div></header>
        <main className="page-content">
          <section className="welcome-row"><div><div className="eyebrow">MINI AAVE</div><h1>{activePage}</h1><p>{pageDescription[activePage]}</p></div><button className="refresh-button" onClick={() => connected && refreshData(account)}>↻ Refresh</button></section>
          {!connected && <section className="connect-panel"><div className="connect-icon">⌁</div><h2>Connect your wallet</h2><p>Connect MetaMask to view your balances and interact with the markets.</p><button className="primary-button" onClick={connectWallet}>Connect wallet</button></section>}
          {connected && !NETWORK_CONFIGURED && <section className="connect-panel warning"><h2>Network configuration incomplete</h2><p>Set all contract addresses for chain {CHAIN_ID} in the frontend environment before interacting.</p></section>}
          {connected && !correctNetwork && <section className="connect-panel warning"><h2>Switch network</h2><p>Connect to {CHAIN_NAME} (Chain ID {CHAIN_ID}) to continue.</p><button className="primary-button" onClick={() => ensureConfiguredNetwork().catch((error) => setMessage(error?.shortMessage || error?.message || "Network switch failed."))}>Switch network</button></section>}

          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Overview' && <>
            <section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>Total supplied</span></div><h2>${totalSuppliedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} <small>USD</small></h2><div className="stat-foot">Live reserve balances</div></article><article className="stat-card"><div className="stat-top"><span>Total borrowed</span></div><h2>${totalBorrowedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} <small>USD</small></h2><div className="stat-foot">Live indexed debt</div></article><article className="stat-card"><div className="stat-top"><span>Available liquidity</span></div><h2>${availableLiquidityUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} <small>USD</small></h2><div className="stat-foot">On-chain available reserves</div></article><article className="stat-card"><div className="stat-top"><span>Protocol utilization</span></div><h2>{protocolUtilization.toFixed(1)}<small>%</small></h2><div className="stat-foot">Borrowed / supplied value</div></article></section>
            {renderAnalytics()}{renderMarketTable()}{renderPositions()}{renderManagePanel()}
          </>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Markets' && renderMarketTable()}

          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Supply & Borrow' && <>{renderPositions()}{renderManagePanel()}</>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Portfolio' && <><section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>USDC supplied</span></div><h2>{Number(suppliedUSDC).toFixed(2)} <small>USDC</small></h2></article><article className="stat-card"><div className="stat-top"><span>WETH supplied</span></div><h2>{Number(suppliedWETH).toFixed(4)} <small>WETH</small></h2></article><article className="stat-card"><div className="stat-top"><span>WETH collateral</span></div><h2>{Number(collateralWETH).toFixed(4)} <small>WETH</small></h2></article></section>{renderPositions()}<section className="position-card"><div className="section-heading"><div><h2>Risk overview</h2><p>Health factor</p></div></div><h2 className="health-value">{healthFactor === '∞' ? '∞' : Number(healthFactor) > 0 ? Number(healthFactor).toFixed(3) : healthFactor}</h2><p className="stat-foot">{healthFactor === '∞' ? 'No outstanding debt recorded' : 'Monitor this value as you borrow against collateral.'}</p></section></>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Transactions' && <section className="positions-section"><div className="section-heading"><div><h2>On-chain activity</h2><p>Successful pool events for this wallet, read directly from the configured chain.</p></div></div><div className="action-panel activity-table-wrap"><table className="activity-table"><thead><tr><th>Action</th><th>Asset</th><th>Amount</th><th>Status</th><th>Time</th><th>Transaction</th></tr></thead><tbody>{activity.map((row) => <tr key={`${row.hash}-${row.type}`}><td>{row.type.replace("Collateral", "Collateral ")}</td><td>{row.asset}</td><td>{Number(row.amount).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td><td><span className="status-confirmed">Confirmed</span></td><td>{row.timestamp ? new Date(row.timestamp * 1000).toLocaleString() : `Block ${row.block}`}</td><td>{EXPLORER_URL ? <a href={`${EXPLORER_URL}/tx/${row.hash}`} target="_blank" rel="noreferrer">{row.hash.slice(0, 8)}…</a> : <span title={row.hash}>{row.hash.slice(0, 8)}…</span>}</td></tr>)}</tbody></table>{activity.length === 0 && <p className="stat-foot">No matching pool transactions were found. Set VITE_DEPLOYMENT_BLOCK if your RPC limits historical log queries.</p>}</div></section>}
          {connected && correctNetwork && NETWORK_CONFIGURED && activePage === 'Portfolio' && <section className="position-card"><div className="section-heading"><div><h2>Borrowing capacity</h2><p>Calculated by the pool using configured oracle prices.</p></div></div><div className="position-row"><span>Debt value</span><strong>${Number(debtUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div><div className="position-row"><span>Total capacity</span><strong>${Number(capacityUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div><div className="position-row"><span>Available to borrow</span><strong>${Number(availableBorrowUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div><div className="position-row"><span>Accrued interest</span><strong>${accruedInterestUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div><div className="position-row"><span>Net position value</span><strong>${netPositionUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div><p className="stat-foot">Health factor: {healthFactor}. Positions below 1.0 may be liquidated.</p></section>}
          {message && <div className="status-message"><span className={busy ? 'loading-dot' : ''} />{message}</div>}
          <footer className="footer"><span>MINI AAVE</span><span>USDC / WETH</span></footer>
        </main>
      </div>
    </div>
  );
}
export default App;
