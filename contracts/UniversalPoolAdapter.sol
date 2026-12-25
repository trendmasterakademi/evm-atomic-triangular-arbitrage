// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface ICLFactory {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

interface IAlgebraFactory {
    function poolByPair(address tokenA, address tokenB) external view returns (address);
}

/**
 * @title UniversalPoolAdapter
 * @author algoteknik
 * @notice Stateless adapter allowing TriangularArbitrage v3 to resolve & direct-swap on
 *         Aerodrome Slipstream (Base), Velodrome Slipstream (Optimism), Camelot V3 (Arbitrum),
 *         and QuickSwap V3 (Polygon) pools with zero router overhead.
 * @custom:link https://www.mql5.com/en/users/bugraky123
 */
contract UniversalPoolAdapter {
    address public immutable targetFactory;
    bool public immutable isAlgebra;

    constructor(address _targetFactory, bool _isAlgebra) {
        targetFactory = _targetFactory;
        isAlgebra = _isAlgebra;
    }

    function factory() external view returns (address) {
        return address(this);
    }

    function getPool(address tokenA, address tokenB, uint24 feeOrTickSpacing) external view returns (address) {
        if (isAlgebra) {
            return IAlgebraFactory(targetFactory).poolByPair(tokenA, tokenB);
        } else {
            return ICLFactory(targetFactory).getPool(tokenA, tokenB, int24(uint24(feeOrTickSpacing)));
        }
    }
}
