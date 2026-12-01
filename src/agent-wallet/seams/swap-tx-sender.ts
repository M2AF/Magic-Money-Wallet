/**
 * Agent wallet seam for the `./tx-sender` import of src/main/swap-executor.ts
 * ONLY (scripts/build-agent-wallet.mjs, AGENT_SCOPED_SEAMS). Everything is the
 * core's tx-sender; the two functions the swap executor uses to reach a network
 * first pass the active swap gate (Stop, planned step, exact-approval guard).
 * Sends (adapters/*) import the real tx-sender and are not affected.
 */
import { sendRawEvmTransaction as realSendRaw, submitSignedCardanoTx as realSubmitCardano } from '../../main/tx-sender'
import { gatedCardanoSubmit, gatedEvmSend } from '../swap-gate'

export * from '../../main/tx-sender'
export const sendRawEvmTransaction = gatedEvmSend(realSendRaw)
export const submitSignedCardanoTx = gatedCardanoSubmit(realSubmitCardano)
