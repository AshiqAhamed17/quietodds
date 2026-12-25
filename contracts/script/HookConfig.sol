// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Network} from "./Network.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

/// The chain's Uniswap and token addresses (deployments/<network>.json) and the
/// QuietOdds ETH/USDC pool key.
abstract contract HookConfig is Network {
    address immutable POOL_MANAGER = ext(".uniswapV4.PoolManager");
    address immutable POSITION_MANAGER = ext(".uniswapV4.PositionManager");
    address immutable PERMIT2 = ext(".uniswapV4.Permit2");
    address immutable USDC = ext(".tokens.USDC.address");
    address immutable ETH_USD_FEED = ext(".chainlinkFeeds.ETH_USD");

    /// Dynamic: the hook charges 0.30%, or more for a swap that reverses the block's move.
    uint24 constant FEE = LPFeeLibrary.DYNAMIC_FEE_FLAG;
    int24 constant TICK_SPACING = 60;

    string CORE_JSON = deploymentPath("quietodds");
    string HOOK_JSON = deploymentPath("hook");

    /// Native ETH / USDC, so currency0 is ETH.
    function poolKey(address hook) internal view returns (PoolKey memory) {
        return PoolKey(Currency.wrap(address(0)), Currency.wrap(USDC), FEE, TICK_SPACING, IHooks(hook));
    }

    function hookAddress() internal view returns (address) {
        return vm.parseJsonAddress(vm.readFile(HOOK_JSON), ".QuietOddsHook");
    }
}
