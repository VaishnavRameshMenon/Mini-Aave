// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../../src/MockUSDC.sol";
import {MockWETH} from "../../src/MockWETH.sol";
import {LendingPool} from "../../src/LendingPool.sol";

/// @dev Restricts fuzzed operations to one economic actor so reserve totals
/// can be compared directly with that actor's balances/debt.
contract LendingPoolHandler is Test {
    LendingPool public immutable pool;
    MockUSDC public immutable usdc;
    MockWETH public immutable weth;
    bool private initialized;

    constructor(LendingPool pool_, MockUSDC usdc_, MockWETH weth_) {
        pool = pool_;
        usdc = usdc_;
        weth = weth_;
    }

    function initialize() external {
        if (initialized) return;
        initialized = true;
        usdc.approve(address(pool), type(uint256).max);
        weth.approve(address(pool), type(uint256).max);
        pool.supply(address(usdc), 10_000e6);
        pool.depositCollateral(address(weth), 10 ether);
    }

    function supply(uint256 amount) external {
        uint256 balance = usdc.balanceOf(address(this));
        if (balance == 0) return;
        amount %= balance + 1;
        if (amount > 0) pool.supply(address(usdc), amount);
    }

    function withdraw(uint256 amount) external {
        uint256 available = pool.getAvailableLiquidity(address(usdc));
        uint256 supplied = pool.getUserSupply(address(this), address(usdc));
        uint256 maximum = supplied < available ? supplied : available;
        if (maximum == 0) return;
        amount %= maximum + 1;
        if (amount > 0) pool.withdraw(address(usdc), amount);
    }

    function depositCollateral(uint256 amount) external {
        uint256 balance = weth.balanceOf(address(this));
        if (balance == 0) return;
        amount %= balance + 1;
        if (amount > 0) pool.depositCollateral(address(weth), amount);
    }

    function withdrawCollateral(uint256 amount) external {
        if (pool.getUserDebtUSD(address(this)) != 0) return;
        uint256 collateral = pool.getUserCollateral(address(this), address(weth));
        if (collateral == 0) return;
        amount %= collateral + 1;
        if (amount > 0) pool.withdrawCollateral(address(weth), amount);
    }

    function borrow(uint256 amount) external {
        uint256 capacityInUsdc = pool.getAvailableBorrowUSD(address(this)) / 100;
        uint256 liquidity = pool.getAvailableLiquidity(address(usdc));
        uint256 maximum = capacityInUsdc < liquidity ? capacityInUsdc : liquidity;
        if (maximum == 0) return;
        amount %= maximum + 1;
        if (amount > 0) pool.borrow(address(usdc), amount);
    }

    function repay(uint256 amount) external {
        uint256 debt = pool.getUserBorrow(address(this), address(usdc));
        uint256 balance = usdc.balanceOf(address(this));
        uint256 maximum = debt < balance ? debt : balance;
        if (maximum == 0) return;
        amount %= maximum + 1;
        if (amount > 0) pool.repay(address(usdc), amount);
    }

    function advanceTime(uint32 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 1, 30 days));
    }
}

contract LendingPoolInvariantTest is StdInvariant, Test {
    MockUSDC internal usdc;
    MockWETH internal weth;
    LendingPool internal pool;
    LendingPoolHandler internal handler;

    function setUp() public {
        usdc = new MockUSDC();
        weth = new MockWETH();
        pool = new LendingPool();
        pool.addAsset(address(usdc));
        pool.addAsset(address(weth));
        pool.setAssetPrice(address(usdc), 1e8);
        pool.setAssetPrice(address(weth), 2_000e8);
        pool.setLTV(address(usdc), 7_500);
        pool.setLTV(address(weth), 7_500);

        handler = new LendingPoolHandler(pool, usdc, weth);
        usdc.mint(address(handler), 100_000e6);
        weth.mint(address(handler), 100 ether);
        handler.initialize();

        targetContract(address(handler));
    }

    function invariant_singleActorSupplyMatchesReserveAccounting() public view {
        assertEq(pool.getUserSupply(address(handler), address(usdc)), pool.getTotalSupplied(address(usdc)));
    }

    function invariant_singleActorDebtMatchesReserveAccounting() public view {
        uint256 borrowerDebt = pool.getUserBorrow(address(handler), address(usdc));
        uint256 reserveDebt = pool.getTotalBorrowed(address(usdc));
        // Reserve interest is rounded at each accrual checkpoint while a
        // borrower's view rounds over that account's index interval. With the
        // configured invariant depth, harmless base-unit dust is bounded by
        // one USDC atomic unit per possible accrual checkpoint.
        uint256 roundingDust = borrowerDebt > reserveDebt ? borrowerDebt - reserveDebt : reserveDebt - borrowerDebt;
        assertLe(roundingDust, 64, "reserve/borrower debt accounting diverged beyond rounding dust");
    }

    function invariant_collateralMatchesReserveAccounting() public view {
        assertEq(pool.getUserCollateral(address(handler), address(weth)), pool.getTotalCollateral(address(weth)));
    }

    function invariant_poolLiquidityNeverExceedsCashAfterCollateral() public view {
        uint256 poolCash = usdc.balanceOf(address(pool));
        uint256 lockedCollateral = pool.getTotalCollateral(address(usdc));
        assertGe(poolCash, lockedCollateral);
        assertLe(pool.getAvailableLiquidity(address(usdc)), poolCash - lockedCollateral);
    }
}
