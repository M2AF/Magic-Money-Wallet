/**
 * Agent wallet seam for the privacy-chain modules (src/main/midnight, monero,
 * zcash). The agent wallet excludes Monero, Zcash and Midnight (revision 4), so
 * the add-on build points those imports here and their code, WASM and loaders
 * never reach the bundle. Every function fails closed.
 */
const excluded = async (): Promise<never> => { throw new Error('Privacy chains are not part of the agent wallet.') }

export const fetchMidnightBalance = excluded
export const fetchDustStatus = excluded
export const deriveMidnightAddresses = excluded
export const fetchMoneroBalance = excluded
export const sendMoneroTransaction = excluded
export const estimateMoneroFee = excluded
export const fetchZcashBalance = excluded
export const sendZcashTransaction = excluded
export const estimateZcashFee = excluded
/** Zcash is not an agent chain, so no Zcash address is a valid agent destination. */
export const validateZcashTransparent = (_address: string): boolean => false
/** Monero is not an agent chain, so no Monero address is a valid agent destination. */
export const validateMoneroAddress = (_address: string): boolean => false
