// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PriceOracle} from "./PriceOracle.sol";

interface IERC20Metadata {
    function decimals() external view returns (uint8);
}

contract LendingPool is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant ANNUAL_RATE_BPS = 500; // Compatibility: legacy test rate.
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant SECONDS_PER_YEAR = 365 days;
    uint256 public constant USD_DECIMALS = 1e8;
    uint256 public constant LTV_DENOMINATOR = 10_000;
    uint256 public constant LIQUIDATION_THRESHOLD_BPS = 8_000;
    uint256 public constant LIQUIDATION_BONUS_BPS = 1_000;
    uint256 public constant HEALTH_FACTOR_SCALE = 1e18;
    uint256 public constant MAX_LIQUIDATION_CLOSE_FACTOR_BPS = 5_000;
    uint256 public constant MAX_SUPPORTED_ASSETS = 32;
    uint256 private constant INDEX_SCALE = 1e18;

    struct Reserve {
        bool active;
        uint256 totalSupplied;
        uint256 totalBorrowed;
        uint256 totalSupplyShares;
        // Despite the legacy ABI name, this is principal denominated in token
        // base units; reserve borrowIndex is a cumulative simple-rate index.
        uint256 totalBorrowShares;
        uint256 supplyIndex;
        uint256 borrowIndex;
        uint256 lastUpdateTimestamp;
        uint256 currentBorrowRateBps;
    }

    mapping(address => Reserve) public reserves;
    address[] public supportedAssets;
    mapping(address => uint8) public assetDecimals;

    // principal and accruedInterest remain separate so accrued interest never
    // becomes part of the interest-bearing base.
    mapping(address => mapping(address => uint256)) public principal;
    mapping(address => mapping(address => uint256)) public accruedInterest;
    mapping(address => mapping(address => uint256)) public lastAccrualTimestamp;
    mapping(address => mapping(address => uint256)) private _supplyShares;
    // Borrow shares are principal units (in the asset's smallest denomination).
    // A cumulative simple-rate checkpoint accrues interest only on principal.
    mapping(address => mapping(address => uint256)) public borrowShares;
    mapping(address => mapping(address => uint256)) private _borrowRateCheckpoint;
    mapping(address => mapping(address => uint256)) public collateralBalance;
    mapping(address => uint256) public totalCollateral;
    mapping(address => uint256) public ltvBps;

    uint256 public baseBorrowRateBps = 200;
    uint256 public slope1Bps = 800;
    uint256 public slope2Bps = 5_000;
    uint256 public optimalUtilizationBps = 8_000;
    uint256 public reserveFactorBps = 1_000;

    PriceOracle public priceOracle;

    event AssetListed(address indexed asset);
    event AssetDecimalsCached(address indexed asset, uint8 decimals);
    event Supplied(address indexed user, address indexed asset, uint256 amount);
    event Withdrawn(address indexed user, address indexed asset, uint256 amount);
    event Borrowed(address indexed user, address indexed asset, uint256 amount);
    event Repaid(address indexed user, address indexed asset, uint256 amount);
    event CollateralDeposited(address indexed user, address indexed asset, uint256 amount);
    event CollateralWithdrawn(address indexed user, address indexed asset, uint256 amount);
    event PriceUpdated(address indexed asset, uint256 price);
    event LTVUpdated(address indexed asset, uint256 ltv);
    event InterestRateModelUpdated(uint256 baseRateBps, uint256 slope1Bps, uint256 slope2Bps, uint256 optimalUtilizationBps, uint256 reserveFactorBps);
    event Liquidated(address indexed liquidator, address indexed borrower, address indexed debtAsset, address collateralAsset, uint256 debtRepaid, uint256 collateralSeized);

    constructor() Ownable(msg.sender) {
        priceOracle = new PriceOracle();
    }

    function setInterestRateModel(
        uint256 baseRate,
        uint256 slope1,
        uint256 slope2,
        uint256 optimalUtilization,
        uint256 reserveFactor
    ) external onlyOwner {
        require(baseRate <= 100_000 && slope1 <= 100_000 && slope2 <= 100_000, "Rate too high");
        require(optimalUtilization > 0 && optimalUtilization < BPS_DENOMINATOR, "Invalid optimal utilization");
        require(reserveFactor <= 3_000, "Reserve factor too high");
        for (uint256 i; i < supportedAssets.length; ++i) _accrueReserve(supportedAssets[i]);
        baseBorrowRateBps = baseRate;
        slope1Bps = slope1;
        slope2Bps = slope2;
        optimalUtilizationBps = optimalUtilization;
        reserveFactorBps = reserveFactor;
        for (uint256 i; i < supportedAssets.length; ++i) {
            address asset = supportedAssets[i];
            reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        }
        emit InterestRateModelUpdated(baseRate, slope1, slope2, optimalUtilization, reserveFactor);
    }

    function addAsset(address asset) external onlyOwner {
        require(asset != address(0), "Invalid asset");
        require(!reserves[asset].active, "Asset already listed");
        require(supportedAssets.length < MAX_SUPPORTED_ASSETS, "Maximum supported assets reached");
        uint8 tokenDecimals = IERC20Metadata(asset).decimals();
        require(tokenDecimals <= 36, "Unsupported token decimals");
        assetDecimals[asset] = tokenDecimals;
        reserves[asset] = Reserve({
            active: true,
            totalSupplied: 0,
            totalBorrowed: 0,
            totalSupplyShares: 0,
            totalBorrowShares: 0,
            supplyIndex: INDEX_SCALE,
            borrowIndex: 0,
            lastUpdateTimestamp: block.timestamp,
            currentBorrowRateBps: baseBorrowRateBps
        });
        supportedAssets.push(asset);
        emit AssetListed(asset);
        emit AssetDecimalsCached(asset, tokenDecimals);
    }

    function setAssetPrice(address asset, uint256 price) external onlyOwner {
        require(reserves[asset].active, "Unsupported asset");
        priceOracle.setPrice(asset, price);
        emit PriceUpdated(asset, price);
    }

    function setPriceFeed(address asset, address feed, uint256 maxAge) external onlyOwner {
        require(reserves[asset].active, "Unsupported asset");
        priceOracle.setPriceFeed(asset, feed, maxAge);
    }

    function setLTV(address asset, uint256 ltv) external onlyOwner {
        require(reserves[asset].active, "Unsupported asset");
        require(ltv > 0 && ltv <= LIQUIDATION_THRESHOLD_BPS, "Invalid LTV");
        ltvBps[asset] = ltv;
        emit LTVUpdated(asset, ltv);
    }

    function utilizationBps(address asset) public view returns (uint256) {
        Reserve storage r = reserves[asset];
        if (!r.active || r.totalSupplied == 0) return 0;
        uint256 debt = _previewTotalBorrowed(asset);
        uint256 supplied = _previewTotalSupplied(asset);
        if (supplied == 0) return debt == 0 ? 0 : BPS_DENOMINATOR;
        uint256 utilization = Math.mulDiv(debt, BPS_DENOMINATOR, supplied);
        return utilization > BPS_DENOMINATOR ? BPS_DENOMINATOR : utilization;
    }

    function getBorrowRateBps(address asset) public view returns (uint256) {
        require(reserves[asset].active, "Unsupported asset");
        return _borrowRateBps(asset, _previewTotalBorrowed(asset), _previewTotalSupplied(asset));
    }

    function getSupplyRateBps(address asset) public view returns (uint256) {
        uint256 utilization = utilizationBps(asset);
        uint256 borrowRate = getBorrowRateBps(asset);
        return Math.mulDiv(Math.mulDiv(borrowRate, utilization, BPS_DENOMINATOR), BPS_DENOMINATOR - reserveFactorBps, BPS_DENOMINATOR);
    }

    /// @notice Simple annualized borrow rate. Debt accrues without compounding.
    function getBorrowAPR(address asset) public view returns (uint256) {
        return Math.mulDiv(getBorrowRateBps(asset), INDEX_SCALE, BPS_DENOMINATOR);
    }

    /// @notice Simple annualized supplier rate, net of the reserve factor.
    function getSupplyAPR(address asset) public view returns (uint256) {
        return Math.mulDiv(getSupplyRateBps(asset), INDEX_SCALE, BPS_DENOMINATOR);
    }

    /// @dev Compatibility aliases. These return simple APR, not compounded APY.
    function getBorrowAPY(address asset) external view returns (uint256) { return getBorrowAPR(asset); }
    function getSupplyAPY(address asset) external view returns (uint256) { return getSupplyAPR(asset); }

    function _borrowRateBps(address, uint256 debt, uint256 totalSupply) internal view returns (uint256) {
        uint256 utilization = totalSupply == 0 ? 0 : Math.mulDiv(debt, BPS_DENOMINATOR, totalSupply);
        if (utilization > BPS_DENOMINATOR) utilization = BPS_DENOMINATOR;
        if (utilization <= optimalUtilizationBps) {
            return baseBorrowRateBps + Math.mulDiv(slope1Bps, utilization, optimalUtilizationBps);
        }
        uint256 excessUtilization = utilization - optimalUtilizationBps;
        return baseBorrowRateBps + slope1Bps + Math.mulDiv(slope2Bps, excessUtilization, BPS_DENOMINATOR - optimalUtilizationBps);
    }

    function _previewBorrowIndex(address asset) internal view returns (uint256) {
        Reserve storage r = reserves[asset];
        // Timestamp granularity is required for elapsed-time interest; any
        // validator influence is bounded to the current block's timestamp.
        uint256 elapsed = block.timestamp - r.lastUpdateTimestamp;
        if (elapsed == 0 || r.currentBorrowRateBps == 0) return r.borrowIndex;
        uint256 rateTime = r.currentBorrowRateBps * elapsed;
        return r.borrowIndex + Math.mulDiv(INDEX_SCALE, rateTime, BPS_DENOMINATOR * SECONDS_PER_YEAR);
    }

    function _previewSupplyIndex(address asset) internal view returns (uint256) {
        Reserve storage r = reserves[asset];
        if (r.totalSupplyShares == 0) return r.supplyIndex;
        uint256 debtIndex = _previewBorrowIndex(asset);
        uint256 debtInterest = Math.mulDiv(r.totalBorrowShares, debtIndex - r.borrowIndex, INDEX_SCALE);
        uint256 supplierInterest = Math.mulDiv(debtInterest, BPS_DENOMINATOR - reserveFactorBps, BPS_DENOMINATOR);
        uint256 indexIncrease = Math.mulDiv(supplierInterest, INDEX_SCALE, r.totalSupplyShares);
        return r.supplyIndex + indexIncrease;
    }

    function _previewTotalBorrowed(address asset) internal view returns (uint256) {
        Reserve storage r = reserves[asset];
        uint256 currentRateIndex = _previewBorrowIndex(asset);
        uint256 unmaterializedInterest = Math.mulDiv(r.totalBorrowShares, currentRateIndex - r.borrowIndex, INDEX_SCALE);
        return r.totalBorrowed + unmaterializedInterest;
    }

    function _previewTotalSupplied(address asset) internal view returns (uint256) {
        Reserve storage r = reserves[asset];
        return Math.mulDiv(r.totalSupplyShares, _previewSupplyIndex(asset), INDEX_SCALE);
    }

    function _accrueReserve(address asset) internal {
        Reserve storage r = reserves[asset];
        if (r.lastUpdateTimestamp == 0) {
            r.lastUpdateTimestamp = block.timestamp;
            return;
        }
        uint256 elapsed = block.timestamp - r.lastUpdateTimestamp;
        // Do not advance the index twice in one timestamp; this is the
        // zero-elapsed-time guard for simple interest accrual.
        if (elapsed > 0) {
            uint256 previousBorrowIndex = r.borrowIndex;
            r.borrowIndex = _previewBorrowIndex(asset);
            uint256 debtInterest = Math.mulDiv(r.totalBorrowShares, r.borrowIndex - previousBorrowIndex, INDEX_SCALE);
            if (debtInterest > 0 && r.totalSupplyShares > 0) {
                uint256 supplierInterest = Math.mulDiv(debtInterest, BPS_DENOMINATOR - reserveFactorBps, BPS_DENOMINATOR);
                r.supplyIndex += Math.mulDiv(supplierInterest, INDEX_SCALE, r.totalSupplyShares);
            }
            r.totalBorrowed += debtInterest;
            r.totalSupplied = Math.mulDiv(r.totalSupplyShares, r.supplyIndex, INDEX_SCALE);
            r.lastUpdateTimestamp = block.timestamp;
        }
        r.currentBorrowRateBps = _borrowRateBps(asset, r.totalBorrowed, r.totalSupplied);
    }

    function _syncBorrower(address asset, address user) internal returns (uint256 debt) {
        uint256 currentRateIndex = reserves[asset].borrowIndex;
        uint256 checkpoint = _borrowRateCheckpoint[asset][user];
        uint256 userPrincipal = principal[asset][user];
        if (userPrincipal > 0 && currentRateIndex > checkpoint) {
            accruedInterest[asset][user] += Math.mulDiv(userPrincipal, currentRateIndex - checkpoint, INDEX_SCALE);
        }
        _borrowRateCheckpoint[asset][user] = currentRateIndex;
        debt = userPrincipal + accruedInterest[asset][user];
        lastAccrualTimestamp[asset][user] = debt == 0 ? 0 : block.timestamp;
    }

    function _reduceReserveDebt(address asset, uint256 repaid, uint256 principalPaid) internal {
        Reserve storage r = reserves[asset];
        r.totalBorrowShares -= principalPaid;
        uint256 remainingPrincipal = r.totalBorrowShares;
        r.totalBorrowed = repaid >= r.totalBorrowed ? remainingPrincipal : r.totalBorrowed - repaid;
        // Independent integer rounding can leave aggregate interest a few
        // base units below a borrower's settled amount; never erase other
        // borrowers' principal to absorb that rounding dust.
        if (r.totalBorrowed < remainingPrincipal) r.totalBorrowed = remainingPrincipal;
    }

    function _safeTransferFromExact(address asset, address from, uint256 amount) internal {
        uint256 beforeBalance = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(from, address(this), amount);
        uint256 afterBalance = IERC20(asset).balanceOf(address(this));
        // Exact equality is intentional: accounting the requested amount when
        // fewer tokens arrived would create unbacked supply or collateral.
        require(afterBalance >= beforeBalance && afterBalance - beforeBalance == amount, "Unsupported transfer fee");
    }

    function _safeTransferExact(address asset, address to, uint256 amount) internal {
        uint256 poolBefore = IERC20(asset).balanceOf(address(this));
        uint256 recipientBefore = IERC20(asset).balanceOf(to);
        IERC20(asset).safeTransfer(to, amount);
        uint256 poolAfter = IERC20(asset).balanceOf(address(this));
        uint256 recipientAfter = IERC20(asset).balanceOf(to);
        // Exact deltas reject fee-on-transfer and rebasing behavior on egress.
        require(poolBefore >= poolAfter && poolBefore - poolAfter == amount, "Unsupported transfer fee");
        require(recipientAfter >= recipientBefore && recipientAfter - recipientBefore == amount, "Unsupported transfer fee");
    }

    function supply(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        _safeTransferFromExact(asset, msg.sender, amount);
        uint256 shares = Math.mulDiv(amount, INDEX_SCALE, reserves[asset].supplyIndex);
        require(shares > 0, "Amount too small");
        _supplyShares[asset][msg.sender] += shares;
        reserves[asset].totalSupplyShares += shares;
        reserves[asset].totalSupplied = Math.mulDiv(reserves[asset].totalSupplyShares, reserves[asset].supplyIndex, INDEX_SCALE);
        reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        emit Supplied(msg.sender, asset, amount);
    }

    function withdraw(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        uint256 userShares = _supplyShares[asset][msg.sender];
        uint256 userBalance = Math.mulDiv(userShares, reserves[asset].supplyIndex, INDEX_SCALE);
        require(userBalance >= amount, "Insufficient supplied balance");
        require(_lenderLiquidity(asset) >= amount, "Insufficient pool liquidity");
        uint256 sharesToBurn = amount == userBalance ? userShares : Math.mulDiv(amount, INDEX_SCALE, reserves[asset].supplyIndex, Math.Rounding.Ceil);
        require(sharesToBurn <= userShares, "Insufficient supplied balance");
        _supplyShares[asset][msg.sender] = userShares - sharesToBurn;
        reserves[asset].totalSupplyShares -= sharesToBurn;
        reserves[asset].totalSupplied = Math.mulDiv(reserves[asset].totalSupplyShares, reserves[asset].supplyIndex, INDEX_SCALE);
        reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        _safeTransferExact(asset, msg.sender, amount);
        emit Withdrawn(msg.sender, asset, amount);
    }

    function depositCollateral(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(ltvBps[asset] > 0, "LTV not configured");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        uint256 assetPrice = priceOracle.getPrice(asset);
        require(assetPrice > 0, "Invalid asset price");
        _safeTransferFromExact(asset, msg.sender, amount);
        collateralBalance[asset][msg.sender] += amount;
        totalCollateral[asset] += amount;
        emit CollateralDeposited(msg.sender, asset, amount);
    }

    function withdrawCollateral(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        uint256 userCollateral = collateralBalance[asset][msg.sender];
        require(userCollateral >= amount, "Insufficient collateral");
        collateralBalance[asset][msg.sender] = userCollateral - amount;
        totalCollateral[asset] -= amount;
        uint256 debtValue = _userDebtValueUSD(msg.sender);
        if (debtValue > 0) require(debtValue <= _userBorrowCapacityUSD(msg.sender), "Withdrawal exceeds borrowing limit");
        require(IERC20(asset).balanceOf(address(this)) >= amount, "Insufficient token liquidity");
        _safeTransferExact(asset, msg.sender, amount);
        emit CollateralWithdrawn(msg.sender, asset, amount);
    }

    function _valueInUSD(address asset, uint256 amount) internal view returns (uint256) {
        uint256 price = priceOracle.getPrice(asset);
        uint8 tokenDecimals = assetDecimals[asset];
        return Math.mulDiv(amount, price, 10 ** tokenDecimals);
    }

    function _userBorrowCapacityUSD(address user) internal view returns (uint256 capacity) {
        for (uint256 i; i < supportedAssets.length; ++i) {
            address asset = supportedAssets[i];
            uint256 amount = collateralBalance[asset][user];
            if (amount > 0) capacity += Math.mulDiv(_valueInUSD(asset, amount), ltvBps[asset], LTV_DENOMINATOR);
        }
    }

    function _userDebtValueUSD(address user) internal view returns (uint256 debtValue) {
        for (uint256 i; i < supportedAssets.length; ++i) {
            address asset = supportedAssets[i];
            uint256 debt = _currentDebt(asset, user);
            if (debt > 0) debtValue += _valueInUSD(asset, debt);
        }
    }

    function _weightedLiquidationCollateralUSD(address user) internal view returns (uint256 value) {
        for (uint256 i; i < supportedAssets.length; ++i) {
            address asset = supportedAssets[i];
            uint256 amount = collateralBalance[asset][user];
            if (amount > 0) value += Math.mulDiv(_valueInUSD(asset, amount), LIQUIDATION_THRESHOLD_BPS, LTV_DENOMINATOR);
        }
    }

    function getBorrowCapacityUSD(address user) external view returns (uint256) { return _userBorrowCapacityUSD(user); }
    function getUserDebtUSD(address user) external view returns (uint256) { return _userDebtValueUSD(user); }
    function getAvailableBorrowUSD(address user) external view returns (uint256) {
        uint256 capacity = _userBorrowCapacityUSD(user);
        uint256 debt = _userDebtValueUSD(user);
        return debt >= capacity ? 0 : capacity - debt;
    }
    function getHealthFactor(address user) public view returns (uint256) {
        uint256 debt = _userDebtValueUSD(user);
        return debt == 0 ? type(uint256).max : Math.mulDiv(_weightedLiquidationCollateralUSD(user), HEALTH_FACTOR_SCALE, debt);
    }

    function borrow(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        require(_lenderLiquidity(asset) >= amount, "Insufficient pool liquidity");
        uint256 existingDebtUSD = _userDebtValueUSD(msg.sender);
        uint256 newBorrowUSD = _valueInUSD(asset, amount);
        require(existingDebtUSD + newBorrowUSD <= _userBorrowCapacityUSD(msg.sender), "Exceeds borrowing capacity");
        uint256 currentDebt = _syncBorrower(asset, msg.sender);
        principal[asset][msg.sender] += amount;
        borrowShares[asset][msg.sender] += amount;
        reserves[asset].totalBorrowShares += amount;
        reserves[asset].totalBorrowed += amount;
        reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        if (currentDebt == 0) lastAccrualTimestamp[asset][msg.sender] = block.timestamp;
        _safeTransferExact(asset, msg.sender, amount);
        emit Borrowed(msg.sender, asset, amount);
    }

    function repay(address asset, uint256 amount) external nonReentrant {
        require(reserves[asset].active, "Unsupported asset");
        require(amount > 0, "Amount must be greater than zero");
        _accrueReserve(asset);
        uint256 totalDebt = _syncBorrower(asset, msg.sender);
        require(totalDebt > 0, "No outstanding debt");
        uint256 repayAmount = amount > totalDebt ? totalDebt : amount;
        uint256 interestDue = accruedInterest[asset][msg.sender];
        uint256 principalPaid = 0;
        if (repayAmount >= interestDue) {
            principalPaid = repayAmount - interestDue;
            accruedInterest[asset][msg.sender] = 0;
            principal[asset][msg.sender] -= principalPaid;
        } else {
            accruedInterest[asset][msg.sender] = interestDue - repayAmount;
        }
        uint256 remainingDebt = totalDebt - repayAmount;
        borrowShares[asset][msg.sender] -= principalPaid;
        _reduceReserveDebt(asset, repayAmount, principalPaid);
        reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        if (remainingDebt == 0) {
            principal[asset][msg.sender] = 0;
            accruedInterest[asset][msg.sender] = 0;
            lastAccrualTimestamp[asset][msg.sender] = 0;
            _borrowRateCheckpoint[asset][msg.sender] = reserves[asset].borrowIndex;
        }
        _safeTransferFromExact(asset, msg.sender, repayAmount);
        emit Repaid(msg.sender, asset, repayAmount);
    }

    function liquidate(address borrower, address debtAsset, address collateralAsset, uint256 debtToRepay)
        external nonReentrant returns (uint256 actualDebtRepaid, uint256 collateralSeized)
    {
        require(borrower != msg.sender, "Cannot self-liquidate");
        require(reserves[debtAsset].active && reserves[collateralAsset].active, "Unsupported asset");
        require(debtToRepay > 0, "Amount must be greater than zero");
        _accrueReserve(debtAsset);
        if (collateralAsset != debtAsset) _accrueReserve(collateralAsset);
        require(getHealthFactor(borrower) < HEALTH_FACTOR_SCALE, "Borrower is healthy");
        uint256 borrowerDebt = _syncBorrower(debtAsset, borrower);
        require(borrowerDebt > 0, "No debt in selected asset");
        require(collateralBalance[collateralAsset][borrower] > 0, "No collateral in selected asset");
        uint256 closeLimit = Math.mulDiv(borrowerDebt, MAX_LIQUIDATION_CLOSE_FACTOR_BPS, LTV_DENOMINATOR);
        if (closeLimit == 0) closeLimit = borrowerDebt;
        actualDebtRepaid = debtToRepay > closeLimit ? closeLimit : debtToRepay;
        uint256 seizeValueUSD = Math.mulDiv(_valueInUSD(debtAsset, actualDebtRepaid), LTV_DENOMINATOR + LIQUIDATION_BONUS_BPS, LTV_DENOMINATOR);
        uint8 collateralDecimals = assetDecimals[collateralAsset];
        collateralSeized = Math.mulDiv(seizeValueUSD, 10 ** collateralDecimals, priceOracle.getPrice(collateralAsset));
        uint256 availableCollateral = collateralBalance[collateralAsset][borrower];
        if (collateralSeized > availableCollateral) {
            collateralSeized = availableCollateral;
            uint256 cappedValue = _valueInUSD(collateralAsset, collateralSeized);
            uint256 repayValue = Math.mulDiv(cappedValue, LTV_DENOMINATOR, LTV_DENOMINATOR + LIQUIDATION_BONUS_BPS);
            actualDebtRepaid = Math.mulDiv(repayValue, 10 ** assetDecimals[debtAsset], priceOracle.getPrice(debtAsset));
            if (actualDebtRepaid > borrowerDebt) actualDebtRepaid = borrowerDebt;
        }
        require(actualDebtRepaid > 0 && collateralSeized > 0, "Liquidation too small");
        _reduceDebtAfterLiquidation(debtAsset, borrower, borrowerDebt, actualDebtRepaid);
        collateralBalance[collateralAsset][borrower] -= collateralSeized;
        totalCollateral[collateralAsset] -= collateralSeized;
        _safeTransferFromExact(debtAsset, msg.sender, actualDebtRepaid);
        _safeTransferExact(collateralAsset, msg.sender, collateralSeized);
        emit Liquidated(msg.sender, borrower, debtAsset, collateralAsset, actualDebtRepaid, collateralSeized);
    }

    function _reduceDebtAfterLiquidation(address asset, address borrower, uint256 debt, uint256 repaid) internal {
        uint256 interestDue = accruedInterest[asset][borrower];
        uint256 principalPaid = 0;
        if (repaid >= interestDue) {
            principalPaid = repaid - interestDue;
            accruedInterest[asset][borrower] = 0;
            principal[asset][borrower] -= principalPaid;
        } else accruedInterest[asset][borrower] = interestDue - repaid;
        uint256 remainingDebt = debt - repaid;
        borrowShares[asset][borrower] -= principalPaid;
        _reduceReserveDebt(asset, repaid, principalPaid);
        reserves[asset].currentBorrowRateBps = _borrowRateBps(asset, reserves[asset].totalBorrowed, reserves[asset].totalSupplied);
        if (remainingDebt == 0) {
            principal[asset][borrower] = 0;
            accruedInterest[asset][borrower] = 0;
            lastAccrualTimestamp[asset][borrower] = 0;
            _borrowRateCheckpoint[asset][borrower] = reserves[asset].borrowIndex;
        }
    }

    function _lenderLiquidity(address asset) internal view returns (uint256) {
        uint256 balance = IERC20(asset).balanceOf(address(this));
        return balance <= totalCollateral[asset] ? 0 : balance - totalCollateral[asset];
    }

    function suppliedBalance(address asset, address user) public view returns (uint256) {
        return Math.mulDiv(_supplyShares[asset][user], _previewSupplyIndex(asset), INDEX_SCALE);
    }
    function getUserSupply(address user, address asset) external view returns (uint256) { return suppliedBalance(asset, user); }
    function getTotalSupplied(address asset) external view returns (uint256) { return _previewTotalSupplied(asset); }
    function _currentDebt(address asset, address user) internal view returns (uint256) {
        uint256 userPrincipal = principal[asset][user];
        uint256 currentRateIndex = _previewBorrowIndex(asset);
        uint256 checkpoint = _borrowRateCheckpoint[asset][user];
        uint256 unmaterializedInterest = userPrincipal == 0 || currentRateIndex <= checkpoint
            ? 0
            : Math.mulDiv(userPrincipal, currentRateIndex - checkpoint, INDEX_SCALE);
        return userPrincipal + accruedInterest[asset][user] + unmaterializedInterest;
    }
    function getUserBorrow(address user, address asset) external view returns (uint256) { return _currentDebt(asset, user); }
    function getTotalBorrowed(address asset) external view returns (uint256) { return _previewTotalBorrowed(asset); }
    function getAvailableLiquidity(address asset) external view returns (uint256) { return _lenderLiquidity(asset); }
    function getUserCollateral(address user, address asset) external view returns (uint256) { return collateralBalance[asset][user]; }
    function getTotalCollateral(address asset) external view returns (uint256) { return totalCollateral[asset]; }
}
