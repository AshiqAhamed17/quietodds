// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console} from "forge-std/Script.sol";
import {Network} from "./Network.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SpendVerifier} from "../src/verifiers/SpendVerifier.sol";
import {Spend2Verifier} from "../src/verifiers/Spend2Verifier.sol";
import {RedeemVerifier} from "../src/verifiers/RedeemVerifier.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {Markets} from "../src/Markets.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {BatchSwapper} from "../src/BatchSwapper.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {ResolverReceiver} from "../src/ResolverReceiver.sol";

/// Deploys the QuietOdds core and wires it together, on the chain the RPC is for.
///   forge script script/Deploy.s.sol --rpc-url sepolia --broadcast --verify --slow \
///     --gas-estimate-multiplier 1000 --libraries <each of deployments/<network>.json .libraries>
/// Sepolia charges ~1,400 gas per byte of new code, far above forge's local
/// estimate, hence the multiplier. External addresses come from deployments/<network>.json; QuietOdds' go to
/// deployments/quietodds-<network>.json.
contract Deploy is Network {
    struct Core {
        SpendVerifier spendVerifier;
        Spend2Verifier spend2Verifier;
        RedeemVerifier redeemVerifier;
        Markets markets;
        BatchSwapper batches;
        ShieldedPool pool;
        ResolverReceiver receiver;
    }

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);

        vm.startBroadcast(pk);
        Core memory c = _deploy(deployer);
        c.markets.setPool(address(c.pool));
        c.markets.setResolver(address(c.receiver));
        c.batches.setPool(c.pool); // the pool key is set after the hook (DeployHook.s.sol)
        _limits(c.pool);
        vm.stopBroadcast();

        string memory k = "quietodds";
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "SpendVerifier", address(c.spendVerifier));
        vm.serializeAddress(k, "Spend2Verifier", address(c.spend2Verifier));
        vm.serializeAddress(k, "RedeemVerifier", address(c.redeemVerifier));
        vm.serializeAddress(k, "Markets", address(c.markets));
        vm.serializeAddress(k, "ResolverReceiver", address(c.receiver));
        vm.serializeAddress(k, "BatchSwapper", address(c.batches));
        string memory json = vm.serializeAddress(k, "ShieldedPool", address(c.pool));
        vm.writeJson(json, deploymentPath("quietodds"));

        console.log("ShieldedPool     ", address(c.pool));
        console.log("Markets          ", address(c.markets));
        console.log("ResolverReceiver ", address(c.receiver));
        console.log("BatchSwapper     ", address(c.batches));
    }

    function _deploy(address deployer) internal returns (Core memory c) {
        IERC20 usdc = IERC20(ext(".tokens.USDC.address"));
        IERC20 weth = IERC20(ext(".tokens.WETH.address"));
        // The verifiers only depend on the circuits: reuse deployed ones when they
        // haven't changed (SPEND_VERIFIER / SPEND2_VERIFIER / REDEEM_VERIFIER). Each costs ~28M gas on Sepolia.
        c.spendVerifier = SpendVerifier(_reuse("SPEND_VERIFIER"));
        c.spend2Verifier = Spend2Verifier(_reuse("SPEND2_VERIFIER"));
        c.redeemVerifier = RedeemVerifier(_reuse("REDEEM_VERIFIER"));
        if (address(c.spendVerifier) == address(0)) c.spendVerifier = new SpendVerifier();
        if (address(c.spend2Verifier) == address(0)) c.spend2Verifier = new Spend2Verifier();
        if (address(c.redeemVerifier) == address(0)) c.redeemVerifier = new RedeemVerifier();
        c.markets = new Markets(deployer);
        c.batches = new BatchSwapper(
            deployer,
            IPoolManager(ext(".uniswapV4.PoolManager")),
            AggregatorV3Interface(ext(".chainlinkFeeds.ETH_USD")),
            usdc,
            weth
        );
        c.pool = new ShieldedPool(
            deployer,
            IVerifier(address(c.spendVerifier)),
            IVerifier(address(c.spend2Verifier)),
            IVerifier(address(c.redeemVerifier)),
            c.markets,
            c.batches,
            usdc,
            weth
        );
        // CRE MockKeystoneForwarder, used by `cre workflow simulate --broadcast`; any
        // workflow owner. Change both through the receiver's 2-day proposeConfig.
        c.receiver = new ResolverReceiver(deployer, c.markets, c.batches, ext(".cre.simulationForwarder"), address(0));
    }

    function _reuse(string memory name) internal view returns (address a) {
        a = vm.envOr(name, address(0));
        require(a == address(0) || a.code.length > 0, string.concat(name, " has no code"));
    }

    /// Deposit caps (0 = none). Defaults suit a testnet; set the env for a launch.
    function _limits(ShieldedPool pool) internal {
        pool.setLimits(
            pool.ASSET_USDC(),
            uint128(vm.envOr("MAX_DEPOSIT_USDC", uint256(1_000e6))),
            uint128(vm.envOr("TVL_CAP_USDC", uint256(50_000e6)))
        );
        pool.setLimits(
            pool.ASSET_WETH(),
            uint128(vm.envOr("MAX_DEPOSIT_WETH", uint256(0.5 ether))),
            uint128(vm.envOr("TVL_CAP_WETH", uint256(20 ether)))
        );
    }
}
