// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console} from "forge-std/Script.sol";
import {Network} from "./Network.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {IGloamVault} from "../src/interfaces/IGloamVault.sol";
import {GloamBridge} from "../src/GloamBridge.sol";

/// Deploys GloamBridge against the live ShieldedPool and the chain's Gloam vault
/// (deployments/<network>.json `.gloam`).
///   forge script script/DeployGloamBridge.s.sol --rpc-url sepolia --broadcast --verify --gas-estimate-multiplier 750
/// (Sepolia charges far more for contract creation than forge's local EVM assumes.)
/// Writes deployments/gloam-<network>.json.
contract DeployGloamBridge is Network {
    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        // Sepolia: testnetNetwork("ethereum").pool in @gloamtrade/sdk 0.18.0 (Groth16, final keys).
        string memory net = externalJson();
        address GLOAM_VAULT = vm.parseJsonAddress(net, ".gloam.GloamVault");
        address pool = deployed("quietodds", ".ShieldedPool");

        vm.startBroadcast(pk);
        GloamBridge bridge = new GloamBridge(IGloamVault(GLOAM_VAULT), ShieldedPool(pool));
        vm.stopBroadcast();

        string memory k = "gloam";
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "GloamVault", GLOAM_VAULT);
        vm.serializeUint(k, "GloamVaultDeployBlock", vm.parseJsonUint(net, ".gloam.GloamVaultDeployBlock"));
        vm.serializeAddress(k, "PayMemoBoard", vm.parseJsonAddress(net, ".gloam.PayMemoBoard"));
        string memory json = vm.serializeAddress(k, "GloamBridge", address(bridge));
        vm.writeJson(json, deploymentPath("gloam"));

        console.log("GloamBridge", address(bridge));
    }
}
