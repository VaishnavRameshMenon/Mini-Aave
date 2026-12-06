// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

contract PriceOracle is Ownable {
    mapping(address => uint256) public prices;
    mapping(address => address) public priceFeeds;
    mapping(address => uint256) public feedMaxAge;

    uint256 public constant PRICE_DECIMALS = 1e8;
    uint8 public constant PRICE_DECIMAL_PLACES = 8;

    error InvalidAsset();
    error InvalidPrice();
    error InvalidFeed();
    error StalePrice();

    event PriceUpdated(address indexed asset, uint256 price);
    event PriceFeedSet(address indexed asset, address indexed feed, uint256 maxAge);
    event PriceFeedRemoved(address indexed asset);

    constructor() Ownable(msg.sender) {}

    /// @notice Manual 8-decimal prices are retained for local mock markets.
    /// Public testnet assets should be configured with a validated feed.
    function setPrice(address asset, uint256 price) external onlyOwner {
        if (asset == address(0)) revert InvalidAsset();
        if (price == 0) revert InvalidPrice();
        prices[asset] = price;
        emit PriceUpdated(asset, price);
    }

    function setPriceFeed(address asset, address feed, uint256 maxAge) external onlyOwner {
        if (asset == address(0)) revert InvalidAsset();
        if (feed.code.length == 0 || maxAge == 0 || maxAge > 30 days) revert InvalidFeed();
        try IAggregatorV3(feed).decimals() returns (uint8 feedDecimals) {
            if (feedDecimals > 18) revert InvalidFeed();
        } catch {
            revert InvalidFeed();
        }
        priceFeeds[asset] = feed;
        feedMaxAge[asset] = maxAge;
        // Validate that the configured feed already returns a usable price.
        _readFeedPrice(asset, feed, maxAge);
        emit PriceFeedSet(asset, feed, maxAge);
    }

    function removePriceFeed(address asset) external onlyOwner {
        if (priceFeeds[asset] == address(0)) revert InvalidFeed();
        delete priceFeeds[asset];
        delete feedMaxAge[asset];
        emit PriceFeedRemoved(asset);
    }

    function getPrice(address asset) external view returns (uint256) {
        address feed = priceFeeds[asset];
        if (feed != address(0)) return _readFeedPrice(asset, feed, feedMaxAge[asset]);
        uint256 manualPrice = prices[asset];
        if (manualPrice == 0) revert InvalidPrice();
        return manualPrice;
    }

    function _readFeedPrice(address, address feed, uint256 maxAge) internal view returns (uint256) {
        uint80 roundId;
        int256 answer;
        uint256 updatedAt;
        uint80 answeredInRound;
        try IAggregatorV3(feed).latestRoundData() returns (
            uint80 round,
            int256 value,
            uint256,
            uint256 updated,
            uint80 answered
        ) {
            roundId = round;
            answer = value;
            updatedAt = updated;
            answeredInRound = answered;
        } catch {
            revert InvalidFeed();
        }
        if (answer <= 0 || roundId == 0 || answeredInRound < roundId) revert InvalidPrice();
        if (updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > maxAge) revert StalePrice();
        uint8 decimals_ = IAggregatorV3(feed).decimals();
        uint256 normalizedPrice;
        if (decimals_ == PRICE_DECIMAL_PLACES) normalizedPrice = uint256(answer);
        else if (decimals_ < PRICE_DECIMAL_PLACES) normalizedPrice = uint256(answer) * (10 ** (PRICE_DECIMAL_PLACES - decimals_));
        else normalizedPrice = uint256(answer) / (10 ** (decimals_ - PRICE_DECIMAL_PLACES));
        if (normalizedPrice == 0) revert InvalidPrice();
        return normalizedPrice;
    }
}
