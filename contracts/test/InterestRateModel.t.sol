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
    address internal laterBorrower = address(0xCAFE);

    function _interestAtRate(uint256 principal_, uint256 rateBps, uint256 elapsed) internal pure returns (uint256) {
        return principal_ * rateBps * elapsed / (10_000 * 365 days);
    }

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
        assertEq(pool.getBorrowAPR(address(usdc)), pool.getBorrowAPY(address(usdc)));
        assertEq(pool.getSupplyAPR(address(usdc)), pool.getSupplyAPY(address(usdc)));
        assertEq(pool.getBorrowAPY(address(usdc)), 7e16);
        assertEq(pool.getSupplyAPY(address(usdc)), 315e14);
    }

    function testSupplierBalanceAndReserveTotalsAccrueBorrowInterest() public {
        vm.prank(borrower);
        pool.borrow(address(usdc), 500e6);
        vm.warp(vm.getBlockTimestamp() + 365 days);

        assertGt(pool.getUserBorrow(borrower, address(usdc)), 500e6);
        assertGt(pool.getUserSupply(supplier, address(usdc)), 1_000e6);
        assertEq(pool.getTotalBorrowed(address(usdc)), pool.getUserBorrow(borrower, address(usdc)));
        assertEq(pool.getTotalSupplied(address(usdc)), pool.getUserSupply(supplier, address(usdc)));
    }

    function testLaterBorrowerGetsCurrentDynamicRateWithoutOldIndexDilution() public {
        pool.setInterestRateModel(200, 800, 5_000, 8_000, 0);
        uint256 borrowerAPrincipal = 500e6;
        uint256 borrowerBPrincipal = 100e6;
        uint256 halfYear = 365 days / 2;

        vm.prank(borrower);
        pool.borrow(address(usdc), borrowerAPrincipal);
        uint256 firstRate = pool.getBorrowRateBps(address(usdc));
        assertEq(firstRate, 700);
        uint256 firstTime = vm.getBlockTimestamp();
        vm.warp(firstTime + halfYear);

        weth.mint(laterBorrower, 2 ether);
        vm.startPrank(laterBorrower);
        weth.approve(address(pool), type(uint256).max);
        pool.depositCollateral(address(weth), 2 ether);
        vm.stopPrank();

        vm.prank(laterBorrower);
        pool.borrow(address(usdc), borrowerBPrincipal);
        uint256 secondRate = pool.getBorrowRateBps(address(usdc));
        assertGt(secondRate, firstRate);
        uint256 secondTime = vm.getBlockTimestamp();
        vm.warp(secondTime + halfYear);

        uint256 borrowerAExpected = borrowerAPrincipal + _interestAtRate(borrowerAPrincipal, firstRate, halfYear)
            + _interestAtRate(borrowerAPrincipal, secondRate, halfYear);
        uint256 borrowerBExpected = borrowerBPrincipal + _interestAtRate(borrowerBPrincipal, secondRate, halfYear);
        assertEq(pool.getUserBorrow(borrower, address(usdc)), borrowerAExpected);
        assertEq(pool.getUserBorrow(laterBorrower, address(usdc)), borrowerBExpected);
        assertEq(pool.getTotalBorrowed(address(usdc)), borrowerAExpected + borrowerBExpected);
    }

    function testOwnerCanSetLegacyFlatRateModelButCannotSetUnsafeParameters() public {
        pool.setInterestRateModel(500, 0, 0, 8000, 0);
        assertEq(pool.getBorrowRateBps(address(usdc)), 500);
        vm.expectRevert("Invalid optimal utilization");
        pool.setInterestRateModel(500, 0, 0, 10_000, 0);
    }
}
