// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {MockWETH} from "../src/MockWETH.sol";
import {LendingPool} from "../src/LendingPool.sol";

contract InterestRateModelTest is Test {
    MockUSDC internal usdc;
    MockWETH internal weth;
    LendingPool internal pool;
    address internal supplier = address(0xA11CE);
    address internal borrower = address(0xB0B);

    function setUp() public {
        usdc = new MockUSDC();
        weth = new MockWETH();
        pool = new LendingPool();
        pool.addAsset(address(usdc));
        pool.addAsset(address(weth));
        pool.setAssetPrice(address(usdc), 1e8);
        pool.setAssetPrice(address(weth), 2_000e8);
        pool.setLTV(address(weth), 7500);
        usdc.mint(supplier, 2_000e6);
        weth.mint(borrower, 10 ether);
        vm.startPrank(supplier);
        usdc.approve(address(pool), type(uint256).max);
        pool.supply(address(usdc), 1_000e6);
        vm.stopPrank();
        vm.startPrank(borrower);
        weth.approve(address(pool), type(uint256).max);
        pool.depositCollateral(address(weth), 10 ether);
        vm.stopPrank();
    }

    function testBorrowRateRisesWithUtilization() public {
        uint256 emptyRate = pool.getBorrowRateBps(address(usdc));
        vm.prank(borrower);
        pool.borrow(address(usdc), 500e6);
        uint256 halfUtilizationRate = pool.getBorrowRateBps(address(usdc));
        vm.prank(borrower);
        pool.borrow(address(usdc), 300e6);
        uint256 optimalRate = pool.getBorrowRateBps(address(usdc));
        vm.prank(borrower);
        pool.borrow(address(usdc), 200e6);
        uint256 fullUtilizationRate = pool.getBorrowRateBps(address(usdc));

        assertEq(emptyRate, 200);
        assertEq(halfUtilizationRate, 700);
        assertEq(optimalRate, 1_000);
        assertEq(fullUtilizationRate, 6_000);
        assertEq(pool.utilizationBps(address(usdc)), 10_000);
    }

    function testSupplyRateIsBorrowRateTimesUtilizationAndAfterReserveFactor() public {
        vm.prank(borrower);
        pool.borrow(address(usdc), 500e6);

        // At 50% utilization: 7% borrow APR × 50% × 90% supplier share = 3.15%.
        assertEq(pool.getBorrowAPY(address(usdc)), 7e16);
        assertEq(pool.getSupplyAPY(address(usdc)), 315e14);
    }

    function testSupplierBalanceAndReserveTotalsAccrueBorrowInterest() public {
        vm.prank(borrower);
        pool.borrow(address(usdc), 500e6);
        vm.warp(block.timestamp + 365 days);

        assertGt(pool.getUserBorrow(borrower, address(usdc)), 500e6);
        assertGt(pool.getUserSupply(supplier, address(usdc)), 1_000e6);
        assertEq(pool.getTotalBorrowed(address(usdc)), pool.getUserBorrow(borrower, address(usdc)));
        assertEq(pool.getTotalSupplied(address(usdc)), pool.getUserSupply(supplier, address(usdc)));
    }

    function testOwnerCanSetLegacyFlatRateModelButCannotSetUnsafeParameters() public {
        pool.setInterestRateModel(500, 0, 0, 8000, 0);
        assertEq(pool.getBorrowRateBps(address(usdc)), 500);
        vm.expectRevert("Invalid optimal utilization");
        pool.setInterestRateModel(500, 0, 0, 10_000, 0);
    }
}
