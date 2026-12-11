import { ethers } from "ethers";

declare global {
  interface Window {
    ethereum?: ethers.Eip1193Provider & {
      on?: (event: string, listener: (...args: any[]) => void) => void;
      removeListener?: (event: string, listener: (...args: any[]) => void) => void;
    };
  }
}

const env = import.meta.env;
export const CHAIN_ID = Number(env.VITE_CHAIN_ID || 31337);
export const CHAIN_NAME = env.VITE_CHAIN_NAME || (CHAIN_ID === 31337 ? "Anvil Local" : `EVM ${CHAIN_ID}`);
export const EXPLORER_URL = env.VITE_EXPLORER_URL || "";
export const DEPLOYMENT_BLOCK = Number(env.VITE_DEPLOYMENT_BLOCK || 0);
export const CONTRACTS = {
  USDC: env.VITE_USDC_ADDRESS || (CHAIN_ID === 31337 ? "0x5FbDB2315678afecb367f032d93F642f64180aa3" : ""),
  WETH: env.VITE_WETH_ADDRESS || (CHAIN_ID === 31337 ? "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" : ""),
  LENDING_POOL: env.VITE_LENDING_POOL_ADDRESS || (CHAIN_ID === 31337 ? "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0" : ""),
  PRICE_ORACLE: env.VITE_PRICE_ORACLE_ADDRESS || (CHAIN_ID === 31337 ? "0x75537828f2ce51be7289709686A69CbFDbB714F1" : ""),
};
// Do not silently fall back to Anvil on a public network. Vercel must provide
// the build-time VITE_RPC_URL value for Sepolia (or another configured chain).
export const RPC_URL = env.VITE_RPC_URL || (CHAIN_ID === 31337 ? "http://127.0.0.1:8545" : "");
export const NETWORK_CONFIGURED = Object.values(CONTRACTS).every((address) => ethers.isAddress(address));

export async function getBrowserProvider() {
  if (!window.ethereum) throw new Error("MetaMask was not found. Install the MetaMask browser extension and try again.");
  return new ethers.BrowserProvider(window.ethereum);
}

/** Read from the configured chain RPC so public market data does not depend on
 * MetaMask being installed or pointed at the target chain. Writes still use
 * the injected wallet provider and are chain-checked before submission. */
export function getReadProvider() {
  if (!RPC_URL) {
    throw new Error(`Missing VITE_RPC_URL for ${CHAIN_NAME}. Configure it in the hosting environment and redeploy.`);
  }
  return new ethers.JsonRpcProvider(RPC_URL);
}

export async function getSigner() {
  return (await getBrowserProvider()).getSigner();
}

export async function ensureConfiguredNetwork() {
  if (!window.ethereum) throw new Error("MetaMask was not found.");
  const chainId = `0x${CHAIN_ID.toString(16)}`;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code !== 4902) throw error;
    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId,
        chainName: CHAIN_NAME,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [RPC_URL],
        ...(EXPLORER_URL ? { blockExplorerUrls: [EXPLORER_URL] } : {}),
      }],
    });
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  }
}
