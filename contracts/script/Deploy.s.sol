// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console} from "forge-std/Script.sol";
import {Network} from "./Network.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SpendVerifier} from "../src/verifiers/SpendVerifier.sol";
import {RedeemVerifier} from "../src/verifiers/RedeemVerifier.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {Markets} from "../src/Markets.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {BatchSwapper} from "../src/BatchSwapper.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {ResolverReceiver} from "../src/ResolverReceiver.sol";

/// Deploys the QuietOdds core and wires it together, on the chain the RPC is for.
///   forge script script/Deploy.s.sol --rpc-url sepolia --broadcast --verify
/// External addresses come from deployments/<network>.json; QuietOdds' go to
/// deployments/quietodds-<network>.json.
contract Deploy is Network {
    function run() external {
        address USDC = ext(".tokens.USDC.address");
        address WETH = ext(".tokens.WETH.address");
        address POOL_MANAGER = ext(".uniswapV4.PoolManager");
        address ETH_USD_FEED = ext(".chainlinkFeeds.ETH_USD");
        // CRE MockKeystoneForwarder, used by `cre workflow simulate --broadcast`.
        // Switch with ResolverReceiver's forwarder timelock for a deployed workflow.
        address CRE_SIM_FORWARDER = ext(".cre.simulationForwarder");

        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);

        vm.startBroadcast(pk);
        SpendVerifier spendVerifier = new SpendVerifier();
        RedeemVerifier redeemVerifier = new RedeemVerifier();
        Markets markets = new Markets(deployer);
        BatchSwapper batches = new BatchSwapper(
            deployer, IPoolManager(POOL_MANAGER), AggregatorV3Interface(ETH_USD_FEED), IERC20(USDC), IERC20(WETH)
        );
        ShieldedPool pool = new ShieldedPool(
            IVerifier(address(spendVerifier)),
            IVerifier(address(redeemVerifier)),
            markets,
            batches,
            IERC20(USDC),
            IERC20(WETH)
        );
        ResolverReceiver receiver = new ResolverReceiver(deployer, markets, batches, CRE_SIM_FORWARDER);
        markets.setPool(address(pool));
        markets.setResolver(address(receiver));
        batches.setPool(pool); // the pool key is set after the hook (DeployHook.s.sol)
        vm.stopBroadcast();

        string memory k = "quietodds";
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "SpendVerifier", address(spendVerifier));
        vm.serializeAddress(k, "RedeemVerifier", address(redeemVerifier));
        vm.serializeAddress(k, "Markets", address(markets));
        vm.serializeAddress(k, "ResolverReceiver", address(receiver));
        vm.serializeAddress(k, "BatchSwapper", address(batches));
        string memory json = vm.serializeAddress(k, "ShieldedPool", address(pool));
        vm.writeJson(json, deploymentPath("quietodds"));

        console.log("ShieldedPool     ", address(pool));
        console.log("Markets          ", address(markets));
        console.log("ResolverReceiver ", address(receiver));
        console.log("BatchSwapper     ", address(batches));
    }
}
