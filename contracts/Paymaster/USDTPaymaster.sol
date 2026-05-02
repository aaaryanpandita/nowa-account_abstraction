// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.23;

import "../core/BasePaymaster.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * NOWA USDT Paymaster
 * User pays gas in USDT, paymaster sponsors native NOWA gas
 */
contract USDTPaymaster is BasePaymaster {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdt;
    uint256 public usdtGasPrice; // how much USDT per gas unit (in USDT wei, 6 decimals)

    event USDTCollected(address indexed user, uint256 usdtAmount);
    event GasPriceUpdated(uint256 newPrice);

    // usdtGasPrice example: 2000 = 0.002 USDT per gas unit
    constructor(IEntryPoint _entryPoint, IERC20 _usdt, uint256 _usdtGasPrice) 
    BasePaymaster(_entryPoint, msg.sender) {
    usdt = _usdt;
    usdtGasPrice = _usdtGasPrice;
    }

    function setUsdtGasPrice(uint256 _usdtGasPrice) external onlyOwner {
        usdtGasPrice = _usdtGasPrice;
        emit GasPriceUpdated(_usdtGasPrice);
    }

    // Owner withdraws collected USDT
    function withdrawUSDT(address to, uint256 amount) external onlyOwner {
        usdt.safeTransfer(to, amount);
    }

    function _validatePaymasterUserOp(
        PackedUserOperation calldata userOp,
        bytes32 /*userOpHash*/,
        uint256 maxCost
    ) internal override returns (bytes memory context, uint256 validationData) {
        // Calculate how much USDT to charge for this op
        uint256 usdtAmount = (maxCost * usdtGasPrice) / 1e12; // convert from 18 decimals to 6 decimals

        // Pull USDT from the smart account (must have approved this paymaster)
        usdt.safeTransferFrom(userOp.sender, address(this), usdtAmount);

        emit USDTCollected(userOp.sender, usdtAmount);

        // Pass usdtAmount and sender in context for postOp refund if needed
        context = abi.encode(userOp.sender, usdtAmount, maxCost);
        validationData = 0; // 0 = valid
    }

    function _postOp(
        PostOpMode mode,
        bytes calldata context,
        uint256 actualGasCost,
        uint256 /*actualUserOpFeePerGas*/
    ) internal override {
        if (mode == PostOpMode.postOpReverted) return;

        (address sender, uint256 chargedUsdt, uint256 estimatedCost) = abi.decode(context, (address, uint256, uint256));

        // Refund excess USDT if actual cost was less than estimated
        if (actualGasCost < estimatedCost) {
            uint256 refundUsdt = ((estimatedCost - actualGasCost) * usdtGasPrice) / 1e12;
            if (refundUsdt > 0 && refundUsdt <= chargedUsdt) {
                usdt.safeTransfer(sender, refundUsdt);
            }
        }
    }
}