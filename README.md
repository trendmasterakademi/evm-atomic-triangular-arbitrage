# Atomic Multi-Hop Triangular Arbitrage Engine (EVM L2)

Capital-efficient, atomic 3-hop flash-loan arbitrage smart contracts and high-throughput Multicall3 pricing engine scanning cross-DEX price dislocations across **Uniswap v3, Uniswap v4, Camelot, SushiSwap, and WooFi** on Arbitrum, Base, Optimism, Polygon, and Ethereum.

## System Architecture

```mermaid
flowchart LR
    Scanner["Multicall3 Math Engine (Node.js)"] -->|"Detect 3-Hop Net Surplus > Gas"| Router["TriangularArbitrage.sol"]
    Router -->|"0-Fee Flash Loan"| Balancer["Balancer v2 Vault"]
    Router -->|"Hop 1"| AdapterA["UniversalPoolAdapter (UniV3 / UniV4)"]
    AdapterA -->|"Hop 2"| AdapterB["Camelot / WooFi Pool"]
    AdapterB -->|"Hop 3"| AdapterC["Settlement Pool"]
    AdapterC -->|"Principal Repayment + Revert Guard"| Balancer
```

## Key Components

- `contracts/TriangularArbitrage.sol` & `BaseFlashLoanArbitrage.sol` — Flash-loan callback router enforcing strict `amountOut >= principal + minProfit` atomic revert protection.
- `contracts/UniversalPoolAdapter.sol` & `UniV4WooFiHub.sol` — Unified low-overhead swap adapters normalizing heterogeneous DEX ABIs.
- `multicall_math_engine.js` — Batched on-chain slot0/reserve reader computing exact Q64.96 sqrtPriceX96 slippage and optimal input sizing off-chain before transaction submission.

## Testing & Build

```bash
npm install
cp .env.example .env
npx hardhat compile
npx hardhat test
```

## License

MIT License.
