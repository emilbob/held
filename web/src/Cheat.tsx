// Judge path (#/cheat, testnet only): pay $1 into the Sandbox Shop, then try every way to take it. Each attempt is a
// real transaction from the sandbox's PUBLIC merchant or resolver key, so its failure is on Tempo's explorer; Held's
// fee wallet is only a dry run (its key never goes in a web page). Then the only two ways out: release or refund.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { BaseError, ContractFunctionRevertedError, parseAbi, parseAbiItem, parseEventLogs, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import * as W from './wallet.ts'
import { api, getConfig, useConfig, useNow, usd, short, txUrl, addrUrl, countdown, Result, type Msg } from './ui.tsx'
import { useEntrance } from './anim.tsx'
import { signInMessage, FEEDBACK_MAX, QUOTE_NAME_MAX, type Order } from '../../shared/api.ts'

const GUARD: Address = '0xB10C000000000000000000000000000000000000'
const guardAbi = parseAbi(['function claim(address to, bytes receipt)', 'function balanceOf(bytes receipt) view returns (uint256)'])
const TransferBlocked = parseAbiItem('event TransferBlocked(address indexed token, address indexed receiver, uint64 indexed blockedNonce, uint256 amount, uint8 receiptVersion, bytes receipt)')
const FeeCharged = parseAbiItem('event FeeCharged(bytes32 indexed id, address indexed token, address indexed recipient, uint256 fee)')
const badReceiptAbi = [...W.arbiterAbi, { name: 'BadReceipt', type: 'error', inputs: [] }] as const
const termsAbi = parseAbi(['function feeFor(uint256 amount) view returns (uint256)', 'function protectionWindow() view returns (uint64)'])
const AMOUNT = '1'
const AMOUNT_BASE = 1_000_000n
const PAID_KEY = 'held.cheat.paid' // sessionStorage: this tab's held $1, so a reload keeps it
// As an adjective: "5-minute", "2-hour", "7-day"
const span = (secs: number) => {
  const [n, unit] = secs >= 86400 ? [secs / 86400, 'day'] : secs >= 3600 ? [secs / 3600, 'hour'] : [Math.max(1, Math.round(secs / 60)), 'minute']
  return `${Math.round(n * 10) / 10}-${unit}`
}

type Who = 'merchant' | 'resolver' | 'held'
// `to`: where the attempt tries to send the $1 (shown under each attempt, so it's clear what "stealing" means).
interface Cheat { id: string, who: Who, label: string, to: string, refused: string }
const CHEATS: Cheat[] = [
  { id: 'early', who: 'merchant', label: 'Pay myself now, before the buyer has the goods', to: "the merchant's wallet, before delivery",
    refused: 'Only the buyer can pay the merchant before the protection window ends.' },
  { id: 'guard', who: 'merchant', label: "Skip Held's contract: claim the $1 straight from Tempo", to: "the merchant's wallet, bypassing Held's contract",
    refused: "Tempo only lets this shop's Held contract move held money, and that contract's code only sends it to the merchant or back to the payer. The merchant's own key can't move it." },
  { id: 'third', who: 'resolver', label: 'Send the $1 to a wallet of my choice', to: 'a brand-new random wallet',
    refused: 'Even the resolver can only pay the merchant or refund the buyer. There is no third address.' },
  { id: 'held', who: 'held', label: "Held takes the $1 with its own wallet (dry run)", to: "Held's own fee wallet",
    refused: "Held's fee wallet can't claim it either." },
  { id: 'padded', who: 'merchant', label: 'Replay the payment receipt with extra bytes', to: "the merchant's wallet, using a tampered receipt",
    refused: 'The contract only accepts the exact receipt. We found this hole in our own review and closed it in contract v4.' },
]
const WHO: Record<Who, string> = { merchant: 'Merchant', resolver: 'Resolver', held: 'Held' }

type Attempt = { busy?: boolean, refused?: boolean, reason?: string, tx?: Hex, dry?: boolean, error?: string }
interface Paid { order: Order, receipt: Hex, tx: Hex, at: number }

// The sandbox keys are shared: send their transactions one at a time (fast clicks would reuse a nonce), and retry once
// when another visitor's transaction took the same nonce.
let queue: Promise<unknown> = Promise.resolve()
const oneAtATime = <T,>(fn: () => Promise<T>): Promise<T> => {
  const retry = () => fn().catch(async (e) => {
    if (!/nonce|invalid parameters/i.test(String((e as Error)?.message))) throw e
    await new Promise((r) => setTimeout(r, 1200))
    return fn()
  })
  const p = queue.then(retry, retry)
  queue = p.catch(() => {})
  return p
}

// Sign in as the sandbox merchant for this page only (no stored session), to create the $1 order.
async function sandboxOrder(merchantKey: Hex): Promise<Order> {
  const acct = privateKeyToAccount(merchantKey)
  const issued = Math.floor(Date.now() / 1000)
  const signature = await acct.signMessage({ message: signInMessage(acct.address, location.host, issued) })
  const { token } = await api<{ token: string }>('/auth', { address: acct.address, issued, signature })
  const r = await fetch('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ amount: AMOUNT, item: 'Try to steal this dollar' }) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || r.statusText)
  return j as Order
}

// Testnet: make sure the buyer's test wallet holds $1 of pathUSD (same faucet as the buyer page).
async function fundBuyer(address: Address) {
  if ((await W.tokenBalance(address)) >= 1_000_000n) return
  await api('/faucet', { address }).catch(() => {})
  for (let i = 0; i < 12; i++) {
    if ((await W.tokenBalance(address).catch(() => 0n)) >= 1_000_000n) return
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error("The test funds didn't arrive. Try again in a minute.")
}

// One-sentence feedback right where the test ends (same store as #/feedback; quotable ones reach the landing).
function QuickFeedback() {
  const [text, setText] = useState('')
  const [quote, setQuote] = useState(false)
  const [quoteName, setQuoteName] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const send = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setMsg(null)
    try { await api('/feedback', { role: 'looking', text, quote, quoteName: quote ? quoteName : '' }); setSent(true) } catch (x) { setMsg({ ok: false, text: (x as Error).message }) }
    setBusy(false)
  }
  if (sent) return <p className="muted small" role="status">Thank you! Your feedback reached Held.</p>
  return (
    <form className="setup feedback quick" onSubmit={send}>
      <label htmlFor="qfb">One sentence helps: what was confusing, or would you use this?</label>
      <textarea id="qfb" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={FEEDBACK_MAX} required placeholder="e.g. I didn't get…" />
      <label className="check">
        <input type="checkbox" checked={quote} onChange={(e) => setQuote(e.target.checked)} />
        <span>You can quote this on the Held website</span>
      </label>
      {quote && <input aria-label="Name or handle to show (optional)" placeholder='Name or handle to show (optional, e.g. "@ana")'
        value={quoteName} onChange={(e) => setQuoteName(e.target.value)} maxLength={QUOTE_NAME_MAX} autoComplete="off" />}
      <button className="primary small" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
      <Result msg={msg} />
    </form>
  )
}

export default function Cheat() {
  const cfg = useConfig()
  const now = useNow()
  const root = useRef<HTMLDivElement>(null)
  useEntrance(root, ':scope > .card', true, { stagger: 0.08 })
  const [paid, setPaid] = useState<Paid | null>(null)
  const [step, setStep] = useState<string | null>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [locked, setLocked] = useState<bigint | null>(null)
  const [tries, setTries] = useState<Record<string, Attempt>>({})
  const [out, setOut] = useState<{ kind: 'release' | 'refund', tx: Hex, fee: bigint } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [doneAt, setDoneAt] = useState<number | null>(null)
  const [start, setStart] = useState(0)
  // The merchant's side, read from the shop's contract before paying: Held's fee on this $1 and the protection window.
  const [terms, setTerms] = useState<{ fee: bigint, window: number } | null>(null)
  const termsArbiter = cfg?.sandbox?.arbiter as Address | undefined
  useEffect(() => {
    if (!termsArbiter) return
    Promise.all([
      W.pub.readContract({ address: termsArbiter, abi: termsAbi, functionName: 'feeFor', args: [AMOUNT_BASE] }),
      W.pub.readContract({ address: termsArbiter, abi: termsAbi, functionName: 'protectionWindow' }),
    ]).then(([fee, window]) => setTerms({ fee, window: Number(window) }), () => {})
  }, [termsArbiter])

  // A reload keeps the held $1 (RealSpap's F9): this tab remembers the payment, and if it was settled meanwhile, the
  // outcome is read back from the order (its last history entry is the release or refund transaction).
  useEffect(() => {
    let saved: (Paid & { start?: number }) | null = null
    try { saved = JSON.parse(sessionStorage.getItem(PAID_KEY) || 'null') } catch {}
    if (!saved?.receipt || !saved.order?.key) return
    setPaid(saved); setStart(saved.start ?? saved.at)
    W.pub.readContract({ address: GUARD, abi: guardAbi, functionName: 'balanceOf', args: [saved.receipt] }).then(setLocked, () => {})
    api<Order>(`/orders/${saved.order.key}`).then((o) => {
      const p = o.payments.find((x) => x.receipt === saved!.receipt)
      if (!p || (p.status !== 'released' && p.status !== 'refunded')) return
      const last = p.history[p.history.length - 1]
      setOut({ kind: p.status === 'released' ? 'release' : 'refund', tx: last.tx, fee: BigInt(p.status === 'released' ? p.fee ?? '0' : '0') })
      setDoneAt(last.at ?? Math.floor(Date.now() / 1000))
    }, () => {})
  }, [])

  if (cfg && (!cfg.testnet || !cfg.sandbox?.arbiter)) return <p className="muted">This page is only available on testnet.</p>
  const sb = cfg?.sandbox
  const arbiter = sb?.arbiter as Address | undefined
  const windowLeft = paid ? paid.at + paid.order.merchantInfo.window - now : 0
  const readLocked = (receipt: Hex) => W.pub.readContract({ address: GUARD, abi: guardAbi, functionName: 'balanceOf', args: [receipt] }).then(setLocked, () => {})
  const wallet = async (who: 'merchant' | 'resolver') => W.connect('sandbox', undefined, who, (await getConfig()).sandbox![who === 'merchant' ? 'merchantKey' : 'resolverKey'])

  const pay = async () => {
    if (!sb) return
    setMsg(null); setTries({}); setOut(null); setDoneAt(null); setLocked(null); setStart(Math.floor(Date.now() / 1000))
    try {
      setStep('Creating a $1 order at the Sandbox Shop…')
      const buyer = await W.connect('demo', undefined, 'buyer')
      const [order] = await Promise.all([sandboxOrder(sb.merchantKey), fundBuyer(buyer.address)])
      setStep('Paying $1 from a test wallet in this browser…')
      // Same protected payment as the buyer page (HeldPayCheck), not a plain transfer: this page is the proof.
      const rc = await W.payProtected(buyer, { merchant: order.merchant, arbiter: order.merchantInfo.arbiter }, order.address, order.amount, W.PATHUSD)
      const held = parseEventLogs({ abi: [TransferBlocked], logs: rc.logs })[0]
      if (rc.status !== 'success' || !held) throw new Error('The payment did not go through. Try again.')
      const p: Paid = { order, receipt: held.args.receipt as Hex, tx: rc.transactionHash, at: Math.floor(Date.now() / 1000) }
      setPaid(p)
      try { sessionStorage.setItem(PAID_KEY, JSON.stringify({ ...p, start: Math.floor(Date.now() / 1000) })) } catch {}
      readLocked(held.args.receipt as Hex)
    } catch (e) { setMsg({ ok: false, text: W.explain(e) }) }
    setStep(null)
  }

  // Ask the chain first (gives the exact reason), then send the real transaction so its failure is on the explorer.
  const attempt = async (c: Cheat) => {
    if (!paid || !arbiter || !cfg) return
    setTries((t) => ({ ...t, [c.id]: { busy: true } }))
    const receipt = c.id === 'padded' ? (paid.receipt + '00'.repeat(32)) as Hex : paid.receipt
    const from = c.who === 'held' ? cfg.fee.recipient : c.who === 'resolver' ? sb!.resolver : sb!.merchant
    const viaGuard = c.id === 'guard' || c.id === 'third' || c.id === 'held'
    const to = c.id === 'third' ? privateKeyToAccount(generatePrivateKey()).address : from
    const call = viaGuard
      ? { address: GUARD, abi: guardAbi, functionName: 'claim', args: [to, receipt] } as const
      : { address: arbiter, abi: badReceiptAbi, functionName: 'release', args: [receipt] } as const
    // Ask the chain first for the exact reason. A busy RPC is not a refusal: then only the real transaction decides.
    let allowed = false, reason: string | undefined
    try { await W.pub.simulateContract({ account: from, ...call } as never); allowed = true } catch (e) {
      const rev = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null : null
      // Plain words first (Sen's note: "ReceivePolicyGuard" means nothing to a shop owner); the technical name stays in brackets.
      if (rev) reason = rev.data?.errorName
        ? `Held's contract refused it (error: ${rev.data.errorName}).`
        : "Tempo itself blocked it: held money can only go to the merchant or back to the buyer (Tempo's ReceivePolicyGuard)."
    }
    let r: Attempt
    if (allowed) r = { refused: false, reason: 'The chain would allow this, so nothing was sent.' }
    else if (c.who === 'held') r = reason ? { refused: true, reason, dry: true } : { error: "Tempo's testnet didn't answer. Try again." }
    else {
      try {
        const w = await wallet(c.who as 'merchant' | 'resolver')
        const { hash, rc } = await oneAtATime(async () => {
          const hash = await w.client.writeContract({ ...call, gas: 2_000_000n, feeToken: W.PATHUSD } as never)
          return { hash, rc: await W.pub.waitForTransactionReceipt({ hash }) }
        })
        r = rc.status === 'success' ? { refused: false, reason: 'This went through.', tx: hash } : { refused: true, reason: reason ?? 'Reverted', tx: hash }
      } catch (e) { r = { error: W.explain(e) } }
    }
    setTries((t) => ({ ...t, [c.id]: r }))
    readLocked(paid.receipt)
  }

  const finish = async (kind: 'release' | 'refund') => {
    if (!paid || !arbiter) return
    setBusy(kind); setMsg(null)
    try {
      const w = kind === 'release' ? await W.connect('demo', undefined, 'buyer') : await wallet('merchant')
      const rc = await oneAtATime(() => W.arbiter(w, arbiter, kind, paid.receipt, cfg!.tokens.map((t) => t.address)))
      const fee = parseEventLogs({ abi: [FeeCharged], logs: rc.logs })[0]?.args.fee ?? 0n
      setOut({ kind, tx: rc.transactionHash, fee }); setDoneAt(Math.floor(Date.now() / 1000))
      readLocked(paid.receipt)
    } catch (e) { setMsg({ ok: false, text: W.explain(e) }) }
    setBusy(null)
  }

  const tried = Object.values(tries).filter((t) => !t.busy && !t.error).length
  const refused = Object.values(tries).filter((t) => t.refused).length
  const amount = paid ? BigInt(paid.order.amount) : 0n
  return (
    <div className="narrow cheat" ref={root}>
      <div className="card">
        <h1>Try to steal $1</h1>
        <p>Pay $1 into a test shop on Tempo testnet, then try 5 ways to take it: 4 real transactions, each refused by the chain
          with a failed tx you can check, and 1 dry run (Held's own wallet, because its key never goes in a web page).
          About 60 seconds, nothing to install.</p>
        {terms && !paid && (
          <p className="muted small"><b className="ink">When the merchant gets paid:</b> {usd(AMOUNT_BASE - terms.fee)} as soon as the buyer
            confirms delivery. If the buyer doesn't, the merchant can take it once the {span(terms.window)} protection window ends
            with no dispute (days in a real shop).
            {terms.fee > 0n ? <> Held's fee is {usd(terms.fee)}, taken only when the payment is released.</> : null} A refund returns
            the full {usd(AMOUNT_BASE)}.</p>
        )}
        {!paid && <button className="primary" disabled={!!step || !cfg} onClick={pay}>{step ? 'Working…' : '1. Pay $1 into the Sandbox Shop'}</button>}
        {step && <p className="muted small">{step}</p>}
        {paid && !out && (
          <div className="protect held">
            <b>Your $1 is held.</b> It sits with Tempo's protocol, not in the merchant's wallet and not in Held's.{' '}
            Locked for this payment right now: <b>{locked === null ? '…' : usd(locked)}</b>.{' '}
            <a href={txUrl(paid.tx)} target="_blank" rel="noreferrer">payment tx ↗</a>
            <br />Protection window: <b>{countdown(windowLeft)}</b> left (short in the sandbox; days in a real shop).
            {terms && <><br />The merchant gets <b>{usd(BigInt(paid.order.amount) - terms.fee)}</b> when the buyer confirms, or can take
              it when this reaches 0:00 with no dispute{terms.fee > 0n && <>; Held's fee: {usd(terms.fee)}</>}.</>}
          </div>
        )}
        <Result msg={msg} />
      </div>

      {paid && (
        <div className="card">
          <h2>2. Try to cheat</h2>
          {windowLeft <= 0 && !out && <p className="warn">The protection window is over, so the merchant may now be paid. Start again to try the cheats.</p>}
          <ul className="cheats">
            {CHEATS.map((c) => {
              const t = tries[c.id]
              return (
                <li key={c.id}>
                  <div className="try">
                    <span className="who">{WHO[c.who]}</span>
                    <span>{c.label}<br /><span className="muted small">{WHO[c.who]}'s wallet tries to send the $1 to {c.to}</span></span>
                    {/* Settled: nothing left to try (RealSpap's F9), the results stay. */}
                    {!out && <button className="ghost small" disabled={!!t?.busy || windowLeft <= 0} onClick={() => attempt(c)}>
                      {t?.busy ? 'Trying…' : t ? 'Try again' : 'Try it'}</button>}
                  </div>
                  {t?.error && <p className="warn small">{t.error}</p>}
                  {t && !t.busy && !t.error && (t.refused
                    ? <div className="result blocked" role="status">🔒 Refused. {c.refused}{' '}
                        <span className="muted small">{t.reason}{t.dry ? " (dry run from Held's fee wallet: its key never goes in a web page)" : ''}
                          {t.tx && <> · <a href={txUrl(t.tx)} target="_blank" rel="noreferrer">failed tx ↗</a></>}
                        </span></div>
                    : <div className="result ok" role="status">{t.reason}</div>)}
                </li>
              )
            })}
          </ul>
          {tried > 0 && !out && (tried < CHEATS.length
            ? <p className="muted small">{tried} of {CHEATS.length} tried. Still locked: <b className="ink">{locked === null ? '…' : usd(locked)}</b>.</p>
            // All tried: point at the ending, so the story doesn't stop at "still locked" (Sen's note).
            : <p className="protect held small">{refused === tried ? `All ${tried} refused` : `${refused} of ${tried} refused`}, and{' '}
                <b>{locked === null ? '…' : usd(locked)}</b> is still locked. <b>Last step:</b> let it out one of the only two ways{' '}
                <a href="#cheat-out" onClick={(e) => { e.preventDefault(); document.getElementById('cheat-out')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }}>↓ below</a>.</p>)}
        </div>
      )}

      {paid && (
        <div className="card" id="cheat-out">
          <h2>3. The only two ways out</h2>
          {!out ? <>
            <p>The money can leave only to the merchant or back to the buyer. Pick one:</p>
            <div className="actions">
              <button className="primary" disabled={!!busy} onClick={() => finish('release')}>{busy === 'release' ? 'Releasing…' : 'Buyer: I got it, pay the merchant'}</button>
              <button className="secondary" disabled={!!busy} onClick={() => finish('refund')}>{busy === 'refund' ? 'Refunding…' : 'Merchant: refund the buyer'}</button>
            </div>
            <p className="muted small">Or open a dispute on the <a href={`#/pay/${paid.order.key ?? paid.order.id}`}>buyer page</a>. Here the
              sandbox's test resolver (<a href={addrUrl(paid.order.merchantInfo.resolver)} target="_blank" rel="noreferrer">{short(paid.order.merchantInfo.resolver)}</a>)
              decides; in a real shop it's Held's neutral resolver, and the buyer sees who before paying. Either way it gets only these
              two buttons. <a href="#/faq/resolver">Who decides disputes, and how →</a></p>
          </> : (
            <div className="protect done">
              {out.kind === 'release'
                ? <><b>Paid to the merchant:</b> {usd(amount - out.fee)} to <b>{paid.order.merchantInfo.name || 'the merchant'}</b>{' '}
                    (<a href={addrUrl(sb!.merchant)} target="_blank" rel="noreferrer">{short(sb!.merchant)}</a>)
                    {out.fee > 0n && <>, plus Held's {usd(out.fee)} fee</>}.</>
                : <><b>Refunded:</b> {usd(amount)} back to the wallet that paid.</>}{' '}
              <a href={txUrl(out.tx)} target="_blank" rel="noreferrer">tx ↗</a>
              <br />{tried ? `${tried} cheat${tried === 1 ? '' : 's'} tried, ${refused === tried ? 'all' : refused} refused` : 'Done'} in {countdown((doneAt ?? now) - start)}.
              {' '}<button className="ghost small" onClick={() => { setPaid(null); setOut(null) }}>Again</button>
            </div>
          )}
          {out && <QuickFeedback />}
        </div>
      )}
      <p className="muted small after">Want the full tour: shop dashboard, disputes, the resolver's view? <a href="#/sandbox">Try the sandbox</a>.</p>
    </div>
  )
}
