import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchZecUtxos } from './zcash'

const ADDRESS = 't1VTjv7XF3hYqxQkxKmHHErvus3bDrbbkGg'
const blockchair = (utxo: unknown[]) => Response.json({ data: { [ADDRESS]: { utxo } } })
const zecblock = (utxos: unknown[]) => Response.json({ data: { utxos } })

afterEach(() => vi.unstubAllGlobals())

describe('fetchZecUtxos', () => {
  it('uses Blockchair alone when it answers', async () => {
    const request = vi.fn().mockResolvedValueOnce(
      blockchair([{ transaction_hash: 'aa', index: 1, value: 5000, block_id: 100 }, { transaction_hash: 'bb', index: 0, value: 7, block_id: -1 }])
    )
    vi.stubGlobal('fetch', request)
    expect(await fetchZecUtxos(ADDRESS)).toEqual([{ txid: 'aa', vout: 1, value: 5000n }])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('asks ZecBlock when Blockchair fails, and leaves coinbase outputs out', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(zecblock([
        { txid: 'cc', vout: 0, valueZat: '9007199254740993', coinbase: false },
        { txid: 'dd', vout: 0, valueZat: '1', coinbase: true }
      ]))
    vi.stubGlobal('fetch', request)
    expect(await fetchZecUtxos(ADDRESS)).toEqual([{ txid: 'cc', vout: 0, value: 9007199254740993n }])
    expect(request.mock.calls[1][0]).toBe(`https://api.zecblock.com/v1/addresses/${ADDRESS}/utxos?limit=1000`)
  })

  it('reports the Blockchair error when both fail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    await expect(fetchZecUtxos(ADDRESS)).rejects.toThrow('Blockchair 503')
  })
})
