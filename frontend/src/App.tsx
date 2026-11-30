
import { useEffect, useState } from "react";
import { ethers } from "ethers";
import "./App.css";

import USDCAbi from "./abis/MockUSDC.json";
import WETHAbi from "./abis/MockWETH.json";
import PoolAbi from "./abis/LendingPool.json";

import {
  CONTRACTS,
  CHAIN_ID,
  getBrowserProvider,
  getSigner,
  ensureAnvilNetwork,
} from "./wallet";

declare global {
  interface Window {
    ethereum?: any;
  }
}

const USDC_DECIMALS = 6;
const WETH_DECIMALS = 18;

function App() {
  const [account, setAccount] = useState("");
  const [chainId, setChainId] = useState<number | null>(null);
  const [usdcBalance, setUsdcBalance] = useState("0");
  const [wethBalance, setWethBalance] = useState("0");
  const [suppliedUSDC, setSuppliedUSDC] = useState("0");
  const [suppliedWETH, setSuppliedWETH] = useState("0");
  const [collateralWETH, setCollateralWETH] = useState("0");
  const [healthFactor, setHealthFactor] = useState("—");

  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState("USDC");
  const [activePage, setActivePage] = useState("Overview");

  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const connected = !!account;
  const correctNetwork = chainId === CHAIN_ID;

  async function connectWallet() {
    try {
      setMessage("Connecting wallet...");
      await ensureAnvilNetwork();

      const provider = await getBrowserProvider();
      const accounts = await provider.send("eth_requestAccounts", []);
      const signer = await provider.getSigner();
      const address = await signer.getAddress();

      const network = await provider.getNetwork();

      setAccount(address);
      setChainId(Number(network.chainId));
      setMessage("Wallet connected.");

      await refreshData(address);
    } catch (err: any) {
      setMessage(err?.shortMessage || err?.message || "Connection failed.");
    }
  }

  async function refreshData(user = account) {
    if (!user || !window.ethereum) return;

    try {
      const provider = await getBrowserProvider();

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
      const [usdcSupply, wethSupply, wethCollateral] =
        await Promise.all([
          pool.suppliedBalance(CONTRACTS.USDC, user),
          pool.suppliedBalance(CONTRACTS.WETH, user),
          pool.collateralBalance(CONTRACTS.WETH, user),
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
      setMessage(
        "Unable to load balances. Verify the deployed contracts and network."
      );
    }
  }

  async function transact(
    action: "supply" | "withdraw" | "borrow" | "repay" | "depositCollateral" | "withdrawCollateral"
  ) {
    if (!account || !amount || Number(amount) <= 0) {
      setMessage("Enter a valid amount.");
      return;
    }

    setBusy(true);
    setMessage("Preparing transaction...");

    try {
      const signer = await getSigner();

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

      if (action === "supply" || action === "depositCollateral") {
        setMessage("Approving token...");
        const approval = await token.approve(
          CONTRACTS.LENDING_POOL,
          parsedAmount
        );
        await approval.wait();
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
          const repayApproval = await token.approve(
            CONTRACTS.LENDING_POOL,
            parsedAmount
          );
          await repayApproval.wait();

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

      setMessage("Waiting for transaction confirmation...");
      await tx.wait();

      setMessage("Transaction successful!");
      setAmount("");

      await refreshData(account);
    } catch (err: any) {
      console.error(err);

      setMessage(
        err?.reason ||
        err?.shortMessage ||
        err?.message ||
        "Transaction failed."
      );
    } finally {
      setBusy(false);
    }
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

    window.ethereum.on("accountsChanged", handleAccounts);
    window.ethereum.on("chainChanged", handleChain);

    return () => {
      window.ethereum?.removeListener(
        "accountsChanged",
        handleAccounts
      );
      window.ethereum?.removeListener(
        "chainChanged",
        handleChain
      );
    };
  }, []);

  useEffect(() => {
    if (account && correctNetwork) {
      refreshData(account);
    }
  }, [account, chainId]);

  const shortAddress = account
    ? `${account.slice(0, 6)}...${account.slice(-4)}`
    : "";

  const pageDescription: Record<string, string> = {
    Overview: "Manage your supply, collateral and borrowing positions.",
    Markets: "Explore the assets available in Mini Aave.",
    "Supply & Borrow": "Manage deposits, collateral and debt.",
    Portfolio: "Review your wallet and protocol positions.",
  };

  const navItems = ["Overview", "Markets", "Supply & Borrow", "Portfolio"];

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
        <div className="sidebar-bottom"><div className="network-card"><span className="online-dot" /><div><strong>Anvil Network</strong><small>Chain ID 31337</small></div></div><div className="sidebar-note">MINI AAVE <span>v1.0</span></div></div>
      </aside>
      <div className="main-area">
        <header className="topbar"><div className="topbar-title"><span>{activePage}</span><small>{pageDescription[activePage]}</small></div><div className="top-actions"><div className="network-pill"><span className="online-dot" /> Anvil Local</div><button className="wallet-button" onClick={connectWallet}>{connected ? shortAddress : 'Connect wallet'}<span className="wallet-glyph">⌁</span></button></div></header>
        <main className="page-content">
          <section className="welcome-row"><div><div className="eyebrow">MINI AAVE</div><h1>{activePage}</h1><p>{pageDescription[activePage]}</p></div><button className="refresh-button" onClick={() => connected && refreshData(account)}>↻ Refresh</button></section>
          {!connected && <section className="connect-panel"><div className="connect-icon">⌁</div><h2>Connect your wallet</h2><p>Connect MetaMask to view your balances and interact with the markets.</p><button className="primary-button" onClick={connectWallet}>Connect wallet</button></section>}
          {connected && !correctNetwork && <section className="connect-panel warning"><h2>Switch network</h2><p>Connect to Anvil Local (Chain ID 31337) to continue.</p><button className="primary-button" onClick={ensureAnvilNetwork}>Switch to Anvil</button></section>}
          {connected && correctNetwork && activePage === 'Overview' && <>
            <section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>Wallet balance</span><span className="stat-icon">◈</span></div><h2>{Number(usdcBalance).toLocaleString(undefined, { maximumFractionDigits: 2 })} <small>USDC</small></h2><div className="stat-foot">Available in wallet</div></article><article className="stat-card"><div className="stat-top"><span>WETH balance</span><span className="stat-icon eth">Ξ</span></div><h2>{Number(wethBalance).toFixed(4)} <small>WETH</small></h2><div className="stat-foot">Available in wallet</div></article><article className="stat-card"><div className="stat-top"><span>Health factor</span><span className="stat-icon">⌁</span></div><h2 className="health-value">{healthFactor === '∞' ? '∞' : Number(healthFactor) > 0 ? Number(healthFactor).toFixed(3) : healthFactor}</h2><div className="stat-foot">{healthFactor === '∞' ? 'No outstanding debt' : 'Collateral risk indicator'}</div></article></section>
            {renderPositions()}{renderManagePanel()}
          </>}
          {connected && correctNetwork && activePage === 'Markets' && <section className="positions-section"><div className="section-heading"><div><h2>Available markets</h2><p>Assets currently supported by the protocol</p></div></div><div className="position-grid"><article className="position-card"><div className="token-heading"><div className="token-icon usdc-icon">$</div><div><strong>USD Coin</strong><small>USDC · 6 decimals</small></div></div><div className="position-row"><span>Your wallet balance</span><strong>{Number(usdcBalance).toFixed(2)} USDC</strong></div><div className="position-row"><span>Your supplied</span><strong>{Number(suppliedUSDC).toFixed(2)} USDC</strong></div><button className="primary-button market-action" onClick={() => { setAsset('USDC'); setActivePage('Supply & Borrow') }}>Manage USDC</button></article><article className="position-card"><div className="token-heading"><div className="token-icon weth-icon">Ξ</div><div><strong>Wrapped Ether</strong><small>WETH · 18 decimals</small></div></div><div className="position-row"><span>Your wallet balance</span><strong>{Number(wethBalance).toFixed(4)} WETH</strong></div><div className="position-row"><span>Supplied</span><strong>{Number(suppliedWETH).toFixed(4)} WETH</strong></div><div className="position-row"><span>Collateral</span><strong>{Number(collateralWETH).toFixed(4)} WETH</strong></div><button className="primary-button market-action" onClick={() => { setAsset('WETH'); setActivePage('Supply & Borrow') }}>Manage WETH</button></article></div></section>}
          {connected && correctNetwork && activePage === 'Supply & Borrow' && <>{renderPositions()}{renderManagePanel()}</>}
          {connected && correctNetwork && activePage === 'Portfolio' && <><section className="stats-grid"><article className="stat-card featured"><div className="stat-top"><span>USDC supplied</span></div><h2>{Number(suppliedUSDC).toFixed(2)} <small>USDC</small></h2></article><article className="stat-card"><div className="stat-top"><span>WETH supplied</span></div><h2>{Number(suppliedWETH).toFixed(4)} <small>WETH</small></h2></article><article className="stat-card"><div className="stat-top"><span>WETH collateral</span></div><h2>{Number(collateralWETH).toFixed(4)} <small>WETH</small></h2></article></section>{renderPositions()}<section className="position-card"><div className="section-heading"><div><h2>Risk overview</h2><p>Health factor</p></div></div><h2 className="health-value">{healthFactor === '∞' ? '∞' : Number(healthFactor) > 0 ? Number(healthFactor).toFixed(3) : healthFactor}</h2><p className="stat-foot">{healthFactor === '∞' ? 'No outstanding debt recorded' : 'Monitor this value as you borrow against collateral.'}</p></section></>}
          {message && <div className="status-message"><span className={busy ? 'loading-dot' : ''} />{message}</div>}
          <footer className="footer"><span>MINI AAVE</span><span>USDC / WETH</span></footer>
        </main>
      </div>
    </div>
  );
}
export default App;
