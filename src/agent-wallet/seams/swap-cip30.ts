/**
 * Agent wallet seam for the `./cardano-cip30` import of src/main/swap-executor.ts
 * ONLY. Cardano swap orders are submitted through `cip30SubmitTx`; it first
 * passes the active swap gate (Stop).
 */
import { cip30SubmitTx as realSubmit } from '../../main/cardano-cip30'
import { gatedCardanoSubmit } from '../swap-gate'

export * from '../../main/cardano-cip30'
export const cip30SubmitTx = gatedCardanoSubmit(realSubmit)
