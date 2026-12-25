// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script} from "forge-std/Script.sol";

/// Picks the deployment files for the chain a script runs on, so no script
/// hard-codes an address. deployments/<network>.json holds the chain's external
/// contracts (tokens, Uniswap, Chainlink, CRE, Privacy Pools, Gloam);
/// QuietOdds' own addresses go to deployments/<file>-<network>.json.
abstract contract Network is Script {
    function network() internal view returns (string memory) {
        if (block.chainid == 11155111) return "sepolia";
        if (block.chainid == 31337) return "local";
        revert(string.concat("no deployments/*.json for chain ", vm.toString(block.chainid)));
    }

    /// deployments/<network>.json, checked against the chain it says it's for.
    function externalJson() internal view returns (string memory json) {
        json = vm.readFile(string.concat("../deployments/", network(), ".json"));
        require(vm.parseJsonUint(json, ".chainId") == block.chainid, "deployments file is for another chain");
    }

    /// An external address, e.g. ext(".tokens.USDC.address").
    function ext(string memory key) internal view returns (address) {
        return vm.parseJsonAddress(externalJson(), key);
    }

    /// deployments/<file>-<network>.json, e.g. deploymentPath("quietodds").
    function deploymentPath(string memory file) internal view returns (string memory) {
        return string.concat("../deployments/", file, "-", network(), ".json");
    }

    /// One of QuietOdds' own addresses, e.g. deployed("quietodds", ".ShieldedPool").
    function deployed(string memory file, string memory key) internal view returns (address) {
        return vm.parseJsonAddress(vm.readFile(deploymentPath(file)), key);
    }
}
