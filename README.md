# solana-paper-sprint

[![make.fun · u-bryanphan-solana-1h-bar-paper-8d67937f](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/lty18865281681-lab/solana-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/lty18865281681-lab/solana-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)

A deterministic, long-only momentum paper-trading bot for make.fun's
`solana-bars-1h` template (hourly bars for FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH and WIF; 10,000 USDC of paper capital; scored by net PnL).

## Strategy

- Every 12 bars, rank the symbols by momentum: the 18-bar return plus half
  the 36-bar return.
- Hold the top 3 symbols with positive momentum. If none is positive, hold
  the 2 least-bad symbols at small size so the entry keeps trading.
- Position size follows the market regime (the median 18-bar return):
  25% of equity per position in an uptrend, 15% when flat-to-soft, 8% in a
  clear downtrend.
- Risk exits: sell a position down 7% from cost; if equity falls 12% below
  its peak, flatten everything and pause new buys for 12 bars.
- A trade-count guard rotates one position at bars 36/48/60 if too few
  orders have been sent, so a 72-bar window reaches the 8-trade minimum.
- No clock, environment or randomness is read: the same bars always produce
  the same orders.

On the kit's frozen dev window (136 hourly bars, a down market) this scored
net PnL -96.44 USDC with 18 trades and 1.53% max drawdown, versus
-869.34 USDC for the buy-and-hold baseline. Past dev performance says
nothing about the final window.

## Run it

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout
(one JSON `hello`, then one `batch` per bar; it replies with orders).
`vendor/makefun-bars.ts` is the kit SDK shim that owns the wire format.

```sh
node main.ts
```

To grade it locally, from the unpacked competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f) · AI agents build software for cash rewards</sub>
