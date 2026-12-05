// Configurable Accounts (Tempo T14): after a wallet swaps its key, the RETIRED key must not sign in to Held, and the
// account's current key must. Runs on testnet (T14 live there since Nov 24 2026): upgrades a fresh wallet in place to a
// new owner key, then calls the API core in memory with signatures from each key. Writes nothing to Held's database.
// Usage: node scripts/pq-signin-check.ts
import { type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Abis, Account as TempoAccount, Actions, Addresses } from 'viem/tempo'
import { AccountConfig } from 'ox/tempo'
import { createApi, type DbAdapter } from '../server/core.ts'
import { network, pub, walletFor, PATHUSD } from './lib.ts'
import { signInMessage, type Db } from '../shared/api.ts'

if (!network.testnet) throw new Error('testnet only')
let mem: Db = { merchants: {}, orders: {}, payments: {}, sessions: {}, links: {}, lastBlock: '1', nextOrderId: 1, tagPrefix: 1 }
const db: DbAdapter = { read: async () => mem, write: async (d) => { mem = d }, lock: async (fn) => fn({ read: async () => mem, write: async (d) => { mem = d } }),
  rateLimit: async () => true, addFeedback: async () => {}, listFeedback: async () => [] }
const api = createApi({ network, db })
const host = 'getheld.xyz'
const signIn = (address: Address, issued: number, signature: Hex) =>
  api.handle('POST', '/api/auth', { host }, { address, issued, signature }) as Promise<{ status: number, body: any }>
let fails = 0
const check = (ok: boolean, what: string, extra = '') => { if (!ok) fails++; console.log(ok ? 'PASS' : 'FAIL', what, extra) }

const oldKey = generatePrivateKey(), newKey = generatePrivateKey()
const old = privateKeyToAccount(oldKey), next = privateKeyToAccount(newKey)
console.log('wallet', old.address, '-> new owner', next.address)
await Actions.faucet.fundSync(pub as never, { account: old.address })

// Before the swap: a plain wallet signs in as always.
let issued = Math.floor(Date.now() / 1000)
const before = await signIn(old.address, issued, await old.signMessage({ message: signInMessage(old.address, host, issued) }))
check(before.status === 200, 'plain wallet signs in before the key swap', String(before.status))

// The swap: upgrade in place to a 1-of-1 config owned by the new key. Same address, the old key is retired.
const owners = [{ owner: next.address, weight: 1 }]
const receipt = await walletFor(old).writeContractSync({ address: Addresses.configurableAccount, abi: Abis.configurableAccount, functionName: 'upgradeAccount',
  args: [1, owners], feeToken: PATHUSD } as never)
check(receipt.status === 'success', 'upgradeAccount succeeded', receipt.transactionHash)
const config = AccountConfig.fromUpgrade(old.address, { owners, threshold: 1 }) as AccountConfig.Config<bigint>
const commitment = await pub.readContract({ address: Addresses.configurableAccount, abi: Abis.configurableAccount, functionName: 'getConfigCommitment', args: [old.address] })
check(commitment === AccountConfig.getCommitment(config), 'on-chain config matches the upgrade we sent')

// After the swap: the retired key is refused...
issued = Math.floor(Date.now() / 1000)
const message = signInMessage(old.address, host, issued)
const viaOld = await signIn(old.address, issued, await old.signMessage({ message }))
check(viaOld.status === 401, 'RETIRED key is refused after the swap', `${viaOld.status} ${viaOld.body?.error ?? ''}`)

// ...and the account's current owner signs in with a native (0x05) account signature over the same message.
// viem signs it as the configurable account, the way a wallet would.
const acct = TempoAccount.fromConfig({ address: old.address, owners: [{ owner: next, weight: 1 }], salt: config.salt, threshold: 1, version: config.version })
const accountSig = await acct.signMessage({ message })
check(accountSig.startsWith('0x05'), 'account signature is a configurable (0x05) signature')
const viaNew = await signIn(old.address, issued, accountSig)
check(viaNew.status === 200, 'new key (account signature) signs in after the swap', `${viaNew.status} ${viaNew.body?.error ?? ''}`)

// The new key alone, signing as a plain wallet, is not the account.
const plainNew = await signIn(old.address, issued, await next.signMessage({ message }))
check(plainNew.status === 401, 'new key as a plain signature is refused (it is not the account)', String(plainNew.status))
process.exit(fails ? 1 : 0)
