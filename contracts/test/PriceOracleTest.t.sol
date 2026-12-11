// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {PriceOracle} from "../src/PriceOracle.sol";
import {MockAggregatorV3} from "../src/mocks/MockAggregatorV3.sol";

contract MutableDecimalsAggregatorV3 {
    uint8 public decimals = 8;

    function setDecimals(uint8 value) external { decimals = value; }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 1_250e8, block.timestamp, block.timestamp, 1);
    }
}

contract PriceOracleTest is Test {
    PriceOracle internal oracle;
    MockAggregatorV3 internal feed;
    address internal constant ASSET = address(0xA55E7);

    function setUp() public {
        oracle = new PriceOracle();
        feed = new MockAggregatorV3(8, 2_500e8);
    }

    function testChainlinkFeedReturnsEightDecimalPrice() public {
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);
        assertEq(oracle.getPrice(ASSET), 2_500e8);
    }

    function testFeedDecimalsAreNormalizedToEight() public {
        MockAggregatorV3 eighteenDecimalFeed = new MockAggregatorV3(18, 2_500e18);
        oracle.setPriceFeed(ASSET, address(eighteenDecimalFeed), 1 hours);
        assertEq(oracle.getPrice(ASSET), 2_500e8);
    }

    function testStalePriceReverts() public {
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        vm.expectRevert(PriceOracle.StalePrice.selector);
        oracle.getPrice(ASSET);
    }

    function testNegativeAnswerAndIncompleteRoundRevert() public {
        feed.setRound(-1, vm.getBlockTimestamp(), 2, 2);
        vm.expectRevert(PriceOracle.InvalidPrice.selector);
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);

        feed.setRound(2_500e8, vm.getBlockTimestamp(), 2, 1);
        vm.expectRevert(PriceOracle.InvalidPrice.selector);
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);
    }

    function testZeroAnswerAndFutureTimestampAreRejected() public {
        feed.setRound(0, vm.getBlockTimestamp(), 2, 2);
        vm.expectRevert(PriceOracle.InvalidPrice.selector);
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);

        feed.setRound(2_500e8, vm.getBlockTimestamp() + 1, 2, 2);
        vm.expectRevert(PriceOracle.StalePrice.selector);
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);
    }

    function testFeedPrecisionMustBeSupportedAndNormalizeToNonzero() public {
        MockAggregatorV3 unsupported = new MockAggregatorV3(19, 2_500e19);
        vm.expectRevert(PriceOracle.InvalidFeed.selector);
        oracle.setPriceFeed(ASSET, address(unsupported), 1 hours);

        MockAggregatorV3 tooSmall = new MockAggregatorV3(18, 1);
        vm.expectRevert(PriceOracle.InvalidPrice.selector);
        oracle.setPriceFeed(ASSET, address(tooSmall), 1 hours);
    }

    function testFeedPrecisionIsCachedAndOverflowingNormalizationReverts() public {
        MutableDecimalsAggregatorV3 mutableFeed = new MutableDecimalsAggregatorV3();
        oracle.setPriceFeed(ASSET, address(mutableFeed), 1 hours);
        mutableFeed.setDecimals(19);
        assertEq(oracle.getPrice(ASSET), 1_250e8, "configured feed decimals must remain stable");

        MockAggregatorV3 overflowing = new MockAggregatorV3(0, type(int256).max);
        vm.expectRevert(PriceOracle.InvalidPrice.selector);
        oracle.setPriceFeed(ASSET, address(overflowing), 1 hours);
    }

    function testManualTestPriceRemainsAvailableWithoutFeed() public {
        oracle.setPrice(ASSET, 1e8);
        assertEq(oracle.getPrice(ASSET), 1e8);
    }

    function testOnlyOwnerCanSetFeedsAndManualPrices() public {
        vm.startPrank(address(0xBAD));
        vm.expectRevert();
        oracle.setPriceFeed(ASSET, address(feed), 1 hours);
        vm.expectRevert();
        oracle.setPrice(ASSET, 1e8);
        vm.stopPrank();
    }
}
