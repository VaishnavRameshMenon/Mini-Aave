// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {MockUSDC} from "../src/MockUSDC.sol";
import {MockWETH} from "../src/MockWETH.sol";
import {LendingPool} from "../src/LendingPool.sol";

contract Deploy is Script {
    address internal constant SEPOLIA_ETH_USD_FEED = 0x694AA1769357215DE4FAC081bf1f309aDC325306;

    function run() external {
        vm.startBroadcast();

        // Deploy mock tokens
        MockUSDC usdc = new MockUSDC();
        MockWETH weth = new MockWETH();

        // Deploy lending pool (it creates its own PriceOracle)
        LendingPool pool = new LendingPool();

        // Register supported assets
        pool.addAsset(address(usdc));
        pool.addAsset(address(weth));

        // MockUSDC has an explicitly test-only $1 manual price. MockWETH can
        // use Chainlink ETH/USD on Sepolia; local runs use deterministic mock prices.
        pool.setAssetPrice(address(usdc), 1e8);
        if (block.chainid == 11155111) {
            address wethFeed = vm.envOr("SEPOLIA_WETH_USD_FEED", SEPOLIA_ETH_USD_FEED);
            pool.setPriceFeed(address(weth), wethFeed, 1 hours);
        } else {
            pool.setAssetPrice(address(weth), 2_000e8);
        }

        // Set Loan-to-Value ratios (Basis Points)
        pool.setLTV(address(usdc), 7500); // 75%
        pool.setLTV(address(weth), 7500); // 75%

        vm.stopBroadcast();

        // Log deployed addresses
        console2.log("========== MINI AAVE DEPLOYED ==========");
        console2.log("MockUSDC:", address(usdc));
        console2.log("MockWETH:", address(weth));
        console2.log("LendingPool:", address(pool));
        console2.log("PriceOracle:", address(pool.priceOracle()));
        console2.log("========================================");
    }
}
