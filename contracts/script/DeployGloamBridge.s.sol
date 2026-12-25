// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script, console} from "forge-std/Script.sol";
import {ShieldedPool} from "../src/ShieldedPool.sol";
import {IGloamVault} from "../src/interfaces/IGloamVault.sol";
import {GloamBridge} from "../src/GloamBridge.sol";

/// Deploys GloamBridge against the live ShieldedPool and Gloam's Ethereum Sepolia vault.
///   forge script script/DeployGloamBridge.s.sol --rpc-url sepolia --broadcast --verify --gas-estimate-multiplier 750
/// (Sepolia charges far more for contract creation than forge's local EVM assumes.)
/// Writes deployments/gloam-sepolia.json.
contract DeployGloamBridge is Script {
    // testnetNetwork("ethereum").pool in @gloamtrade/sdk 0.18.0 (Groth16, final keys).
    address constant GLOAM_VAULT = 0x465EbfcdE1e384C7B1e8388E1aFEA95438c7A0ef;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address pool = vm.parseJsonAddress(vm.readFile("../deployments/quietodds-sepolia.json"), ".ShieldedPool");

        vm.startBroadcast(pk);
        GloamBridge bridge = new GloamBridge(IGloamVault(GLOAM_VAULT), ShieldedPool(pool));
        vm.stopBroadcast();

        string memory k = "gloam";
        vm.serializeUint(k, "deployBlock", block.number);
        vm.serializeAddress(k, "GloamVault", GLOAM_VAULT);
        string memory json = vm.serializeAddress(k, "GloamBridge", address(bridge));
        vm.writeJson(json, "../deployments/gloam-sepolia.json");

        console.log("GloamBridge", address(bridge));
    }
}
