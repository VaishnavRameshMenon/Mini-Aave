// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";

import {MockUSDC} from "../src/MockUSDC.sol";
import {MockWETH} from "../src/MockWETH.sol";
import {LendingPool} from "../src/LendingPool.sol";

contract Deploy is Script {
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

        // Set oracle prices (8 decimal precision)
        pool.setAssetPrice(address(usdc), 1e8);       // $1
        pool.setAssetPrice(address(weth), 2000e8);    // $2,000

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