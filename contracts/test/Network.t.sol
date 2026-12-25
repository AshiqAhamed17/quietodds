// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Network} from "../script/Network.sol";

contract NetworkHarness is Network {
    function name() external view returns (string memory) {
        return network();
    }

    function external_(string memory key) external view returns (address) {
        return ext(key);
    }

    function path(string memory file) external view returns (string memory) {
        return deploymentPath(file);
    }

    function own(string memory file, string memory key) external view returns (address) {
        return deployed(file, key);
    }
}

/// The deploy scripts read every address from deployments/*.json for the chain they run on.
contract NetworkTest is Test {
    NetworkHarness h = new NetworkHarness();

    function test_sepoliaReadsItsFiles() public {
        vm.chainId(11155111);
        assertEq(h.name(), "sepolia");
        assertEq(h.external_(".tokens.USDC.address"), 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238);
        assertEq(h.external_(".uniswapV4.PoolManager"), 0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
        assertEq(h.path("quietodds"), "../deployments/quietodds-sepolia.json");
        assertTrue(h.own("quietodds", ".ShieldedPool") != address(0));
    }

    function test_unknownChainReverts() public {
        vm.chainId(1);
        vm.expectRevert(bytes("no deployments/*.json for chain 1"));
        h.name();
    }
}
