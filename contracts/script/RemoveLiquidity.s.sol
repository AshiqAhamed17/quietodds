// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {HookConfig} from "./HookConfig.sol";

/// Burns the deployer's position in the current hook pool (hook-<network>.json
/// .positionId) and takes both tokens back, e.g. to move the liquidity to a
/// redeployed pool. Run before DeployHook overwrites the file.
contract RemoveLiquidity is HookConfig {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address me = vm.addr(pk);
        uint256 tokenId = vm.parseJsonUint(vm.readFile(HOOK_JSON), ".positionId");
        address hook = hookAddress();
        require(IERC721(POSITION_MANAGER).ownerOf(tokenId) == me, "deployer doesn't own the position");

        bytes memory actions = abi.encodePacked(uint8(Actions.BURN_POSITION), uint8(Actions.TAKE_PAIR));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(poolKey(hook).currency0, poolKey(hook).currency1, me);

        uint256 eth = me.balance;
        uint256 usdc = IERC20(USDC).balanceOf(me);
        vm.startBroadcast(pk);
        IPositionManager(POSITION_MANAGER).modifyLiquidities(abi.encode(actions, params), block.timestamp + 1 hours);
        vm.stopBroadcast();

        console.log("burned position", tokenId, "of hook", hook);
        console.log("USDC back", IERC20(USDC).balanceOf(me) - usdc);
        console.log("ETH back (wei, before gas)", me.balance - eth);
    }
}
