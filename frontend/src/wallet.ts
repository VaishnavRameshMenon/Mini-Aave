
import { ethers } from "ethers";

export const CHAIN_ID = 31337;

export const CONTRACTS = {
    USDC: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    WETH: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512",
    LENDING_POOL: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0",
    PRICE_ORACLE: "0x75537828f2ce51be7289709686A69CbFDbB714F1",
};

export const RPC_URL = "http://127.0.0.1:8545";

export async function getBrowserProvider() {
    if (!window.ethereum) {
        throw new Error("MetaMask is not installed.");
    }

    return new ethers.BrowserProvider(window.ethereum);
}

export async function getSigner() {
    const provider = await getBrowserProvider();
    return provider.getSigner();
}

export async function ensureAnvilNetwork() {
    if (!window.ethereum) {
        throw new Error("MetaMask is not installed.");
    }

    try {
        await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: "0x7a69" }],
        });
    } catch (error: any) {
        if (error.code === 4902) {
            await window.ethereum.request({
                method: "wallet_addEthereumChain",
                params: [
                    {
                        chainId: "0x7a69",
                        chainName: "Anvil Local",
                        nativeCurrency: {
                            name: "Ether",
                            symbol: "ETH",
                            decimals: 18,
                        },
                        rpcUrls: ["http://127.0.0.1:8545"],
                    },
                ],
            });
        } else {
            throw error;
        }
    }
}
