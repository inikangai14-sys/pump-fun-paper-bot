# pump-fun-paper-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/inikangai14-sys/pump-fun-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/inikangai14-sys/pump-fun-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot (paper money only — no real funds) for pump.fun bonding curves, written from scratch in this session. It sprays small 0.02 SOL stakes across young coins showing fresh buy flow, then rides winners with a take-profit ladder and trailing stop, cuts losers fast, exits on creator sells, and recycles its 5 slots within ~30 slots so the capital keeps working. On the kit's 24h dev window it nets +0.023 SOL after all fees across 111 coins with max drawdown 0.34% — above the 20-coin guardrail and ahead of hold-cash (0 SOL) and the kit's momentum, reversion and sniper pilots. Node 22, standard library only, no network at runtime; two runs produce byte-identical action logs.

## Run it

```sh
node main.ts
```

`main.ts` is the harness entrypoint (run by the make.fun grader as `node /bot/main.ts`); `strategy.ts` holds the strategy and its parameters. The bot reads batched bonding-curve events from stdin and writes batched orders to stdout — no network, no clock, no randomness. Paper money only: it never touches real funds.

---

<sub>Entered on [make.fun](https://make.fun/?ref=kang-ai&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
