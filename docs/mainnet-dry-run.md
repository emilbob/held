# Mainnet dry run: plan

Status: PLANNED, not started (Nov 24, 2026). Nothing is deployed on mainnet. Start only when the user says go.

Goal: prove Held works on Tempo mainnet (chain 4217) with only the user's own money, about $3-5. No outside
buyers or merchants. Result: a few real transaction links for the interview / accelerator, plus a tested
mainnet setup for the later private pilot (that one waits for legal advice).

Rules for the dry run
- Only wallets the user owns. No outside users, no public links to the mainnet site.
- The mainnet site stays unlisted: no link from getheld.xyz, no announcement.
- Fee stays off: network.mainnet.json fee.start = 1814400000 (Jun 30, 2027), so no fee is taken.
- Order limit already set: maxOrder $250; exposure alert $500 / pause $1,000 per shop. Dry-run orders are $0.10-1.

## Before (user, about 1 h + funding)
1. Mainnet-only resolver wallet (review finding F11). Hardware wallet or a new Tempo Wallet passkey account.
   Send me the address only, never a key.
2. Fee wallet address (can wait: the fee is off; config keeps 0x0 until the beta fee starts).
3. Buyer wallet and merchant wallet: two wallets the user owns (existing ones are fine).
4. Funding, about $3-5 of USDC.e on Tempo mainnet: ~$2 to the buyer, ~$1 each to merchant and resolver
   (gas is paid in stablecoins on Tempo). Plus ~$1 for the deployer of HeldPayCheck.
   Unknown: how the user gets USDC.e onto Tempo (exchange / bridge). This is the step that can take a day.

## Build (me, about 3 h)
5. Deploy HeldPayCheck on mainnet, verify it on explore.tempo.xyz, put its address in network.mainnet.json "payCheck"
   (until then the buyer page refuses to pay on mainnet).
6. Set network.mainnet.json defaultResolver to the new resolver address (today it is the testnet key 0xcFbD...81B9).
7. Check MetaMask on mainnet: does payChecked need pathUSD for the fee, and is pathUSD available? If not, Tempo
   Wallet only for the dry run.
8. New free Vercel project (e.g. held-mainnet) from the same repo: HELD_NETWORK=mainnet, Postgres schema
   held_mainnet (pre-flight passed Oct 2), its own env vars, daily cron. Deploy, then read-only checks: /api/config
   shows chain 4217, faucet returns 404, no sandbox.
9. Commit locally; push only when the user says push.

## Dry run (together, about 2 h)
10. Merchant creates a shop on the mainnet site with the merchant wallet; the shop contract is deployed and
    auto-verified.
11. Order A, $0.50: buyer pays -> money held -> merchant marks delivered -> buyer releases -> merchant receives $0.50.
12. Order B, $0.50: buyer pays -> buyer opens a dispute -> resolver refunds -> buyer gets $0.50 back.
13. Order C, $0.10 (optional): buyer pays, no action -> check the deadline path later (window is 7 days).
14. Steal test: try to send held money to a third wallet as merchant and as resolver -> must fail.
15. Check every dollar on the explorer: each payment ended with the buyer or the merchant, nowhere else.
16. Save all transaction links in research/ for the interview.

## After
- Money left in the wallets stays with the user. Leave the shop and orders (they are real history).
- Fix anything found (1 h buffer).
- Next, only after legal advice: private pilot with a few real sellers. DM Bloqarl for an audit quote.

Estimate: ~6-8 h in total, 1-2 days if funding is slow. Estimate, not measured; give a measured update during the run.
