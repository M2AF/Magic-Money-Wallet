import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import type { AppPage, WalletAddresses, AllBalances, AllHistory, ChainHistory, TokensResult, CollectiblesResult, WalletToken, WalletCollectible, NftFloorPrice, CustomChain, ImportChain, SendAsset, SwapToken } from '../types/wallet'
import { SappySeal } from '../components/SappySeal'
import { NftImage } from '../components/NftImage'
import { NftMosaic } from '../components/NftMosaic'
import { mergeCollectiblesUpdate } from '../lib/collectibles-updates'
import { clearProfileCollectibles, loadProfileCollectibles, rememberProfileCollectibles, profileCollectionOwner } from '../lib/profile-collectibles'
import { useNftFavorites } from '../lib/use-nft-favorites'
import { sortNftFavorites } from '../lib/nft-favorites'
import { ChainCard, getChainName } from '../components/ChainCard'
import { SendModal } from '../components/SendModal'
import { AddChainModal } from '../components/AddChainModal'
import { ImportTokenModal } from '../components/ImportTokenModal'
import { ImportNftModal } from '../components/ImportNftModal'
import { AgwPanel } from '../components/AgwPanel'
import { HeaderToolbar, type HeaderToolbarProps } from '../components/HeaderToolbar'
import {
  canSendToken, canSendNft, nftSendBlockedReason,
  nftToSendAsset, tokenToSendAsset, formatUnits, getChainType,
} from '../lib/asset-send'
import { TokenDetailsPanel } from '../components/TokenDetailsPanel'
import { ProgrammableBadge } from '../components/ProgrammableTokenSection'
import { tokenDetailsKey, type TokenDetailsContext } from '../../shared/token-details'
import { useAssetFilters } from '../lib/asset-filters'
import { swapTokenFromHolding } from '../lib/swap-from-holding'
import { useDisplayCurrency } from '../lib/currency'
import { canonicalTokenKey, canonicalNftKey } from '../../shared/asset-filter-key'
import { BodyPortal } from '../components/BodyPortal'
import './DashboardPage.css'

type PortfolioTab = 'networks' | 'tokens' | 'collectibles'

// Small "Smart Wallet" chip shown on AGW-held tokens/NFTs so the user can tell
// which assets physically live in the Abstract Global Wallet (smart account).
function AgwBadge() {
  return (
    <span
      title="Held in your Abstract Global Wallet (smart account)"
      style={{ fontSize: 9, padding: '1px 5px', borderRadius: 99, background: 'rgba(31, 206, 146, 0.14)', color: '#1FCE92', fontWeight: 700, display: 'inline-block', letterSpacing: '0.02em' }}
    >
      ◆ Smart Wallet
    </span>
  )
}

// ─── Spam filter helpers ──────────────────────────────────────────────────────

// Canonical keys, NOT the display ids: the same asset has a different display id
// in MagicMoney and on the ChainLens website, so keying the hidden list on one
// would mean neither product could read the other's. See asset-filter-key.ts.
function tokenKey(t: WalletToken) { return canonicalTokenKey(t.chain, t.contractAddress) }
function nftKey(n: WalletCollectible) { return canonicalNftKey(n.chain, n.contractAddress, n.tokenId) }

// ─── Spam manager modal ───────────────────────────────────────────────────────

interface SpamEntry { id: string; label: string; type: 'hidden' | 'spam' | 'flagged' }

function SpamManagerModal({
  hiddenItems, spamItems, allTokens, allNfts,
  onRestore, onClose
}: {
  hiddenItems: Set<string>
  spamItems: Set<string>
  allTokens: WalletToken[]
  allNfts: WalletCollectible[]
  onRestore: (id: string) => void
  onClose: () => void
}) {
  const allIds = new Set([...hiddenItems, ...spamItems])
  const entries: SpamEntry[] = []

  for (const id of allIds) {
    const tok = allTokens.find(t => tokenKey(t) === id)
    const nft = allNfts.find(n => nftKey(n) === id)
    const label = tok ? `${tok.name} (${tok.chainLabel})` : nft ? `${nft.name} (${nft.chainLabel})` : id
    // Auto-flagged phishing airdrops (H-1) get their own badge so the user can
    // tell wallet-detected scams from things they hid themselves.
    const type: SpamEntry['type'] = tok?.suspectedSpam ? 'flagged' : spamItems.has(id) ? 'spam' : 'hidden'
    entries.push({ id, label, type })
  }

  return (
    <BodyPortal>
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 14, width: 320, maxHeight: 480, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Spam ({entries.length})</span>
          <button type="button" onClick={onClose} aria-label="Close spam manager" style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: 0 }}>×</button>
        </div>

        <div style={{ overflowY: 'auto', flex: 1, padding: '8px 0' }}>
          {entries.length === 0 ? (
            <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
              Nothing marked as spam. Use the ban icon on a token or collectible to mark it.
            </div>
          ) : entries.map(e => (
            <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px' }}>
              <span style={{ fontSize: 9, padding: '2px 6px', borderRadius: 99, fontWeight: 700, letterSpacing: '0.04em',
                background: e.type === 'spam' ? 'rgba(239,68,68,0.15)' : e.type === 'flagged' ? 'rgba(245,158,11,0.15)' : 'rgba(100,116,139,0.15)',
                color: e.type === 'spam' ? '#ef4444' : e.type === 'flagged' ? '#f59e0b' : 'var(--text-muted)'
              }}>{e.type === 'spam' ? 'SPAM' : e.type === 'flagged' ? 'SUSPECTED SCAM' : 'HIDDEN'}</span>
              <span style={{ flex: 1, fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.label}</span>
              <button type="button" onClick={() => onRestore(e.id)}
                style={{ fontSize: 10, padding: '3px 8px', borderRadius: 6, background: 'var(--accent-dim)', border: '1px solid var(--border-active)', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600, flexShrink: 0 }}>
                Restore
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
    </BodyPortal>
  )
}

// ─── Hover action buttons ─────────────────────────────────────────────────────

function AssetActionButtons({ onSpam, onSend, onSwap }: {
  onSpam: () => void
  /** Omitted when the asset can't be sent — see canSendToken in lib/asset-send. */
  onSend?: () => void
  /** Omitted when the swap can't spend it — see lib/swap-from-holding. */
  onSwap?: () => void
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexShrink: 0 }}>
      {onSend && (
        <button type="button" onClick={e => { e.stopPropagation(); onSend() }}
          title="Send" aria-label="Send this token"
          style={{ width: 22, height: 22, borderRadius: 5, background: 'var(--accent-dim)', border: '1px solid var(--border-active)', color: 'var(--accent)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
          <svg width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/>
          </svg>
        </button>
      )}
      {onSwap && (
        <button type="button" onClick={e => { e.stopPropagation(); onSwap() }}
          title="Swap" aria-label="Swap this token"
          style={{ width: 22, height: 22, borderRadius: 5, background: 'var(--accent-dim)', border: '1px solid var(--border-active)', color: 'var(--accent)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
          {/* Same glyph as the bottom-nav Swap tab it opens. */}
          <svg width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
            <polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
            <polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
          </svg>
        </button>
      )}
      <button type="button" onClick={e => { e.stopPropagation(); onSpam() }}
        title="Mark as spam" aria-label="Mark this item as spam"
        style={{ width: 22, height: 22, borderRadius: 5, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', color: '#ef4444', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
        <svg width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10"/>
          <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
        </svg>
      </button>
    </div>
  )
}

// ─── Token row ────────────────────────────────────────────────────────────────

// Session-scoped negative cache of dead logo URLs. Without it every refresh
// re-fetched the same broken URLs (≈190 console 404s per session) — remember
// failures so a URL is only ever tried once per app run.
const failedLogoUrls = new Set<string>()

// Scam airdrops abuse the symbol field for phishing copy ("$ CLAiM : …com").
// Long symbols also blow up row layout, so cap what we render anywhere a
// symbol appears inline.
function clipSymbol(symbol: string, max = 12): string {
  return symbol.length > max ? `${symbol.slice(0, max)}…` : symbol
}

function TokenLogo({ token }: { token: WalletToken }) {
  const [imgFailed, setImgFailed] = useState(
    () => !!token.logoUri && failedLogoUrls.has(token.logoUri)
  )
  if (token.logoUri && !imgFailed) {
    return (
      <img
        src={token.logoUri} alt={token.symbol} width={34} height={34}
        style={{ borderRadius: '50%', flexShrink: 0, objectFit: 'cover' }}
        onError={() => { failedLogoUrls.add(token.logoUri!); setImgFailed(true) }}
      />
    )
  }
  return (
    <div style={{ width: 34, height: 34, borderRadius: '50%', background: `${token.chainColor}33`, border: `1px solid ${token.chainColor}55`, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span style={{ fontSize: 10, fontWeight: 700, color: token.chainColor }}>{token.symbol.slice(0, 2).toUpperCase()}</span>
    </div>
  )
}

// Touch screens have no hover — keep the Send/Swap/Spam affordances always visible
// there (Android); desktop keeps the hover-reveal behavior.
const COARSE_POINTER = typeof matchMedia !== 'undefined' && matchMedia('(hover: none)').matches

interface TokenRowProps {
  token: WalletToken
  isHovered: boolean
  onMouseEnter: () => void
  onMouseLeave: () => void
  onSpam: () => void
  onSend: (token: WalletToken) => void
  onSwap?: (token: WalletToken) => void
  /** Open the details panel. The Send/Swap/Spam buttons are SIBLINGS of the card, never children. */
  onOpen: (token: WalletToken) => void
}

function TokenRow({ token, isHovered, onMouseEnter, onMouseLeave, onSpam, onSend, onSwap, onOpen }: TokenRowProps) {
  const { fmt } = useDisplayCurrency()
  return (
    <div
      style={{ display: 'flex', alignItems: 'center', gap: 0 }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Card — opens token details. Not a <button> (it holds block content);
          role=button + Enter/Space gives the same keyboard behaviour. */}
      <div
        role="button" tabIndex={0}
        aria-label={`${token.name}, ${token.chainLabel}: open token details`}
        onClick={() => onOpen(token)}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(token) }
        }}
        style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--bg-card)', border: `1px solid ${isHovered ? 'var(--border-active)' : 'var(--border)'}`, borderRadius: 10, transition: 'border-color var(--transition)', minWidth: 0, cursor: 'pointer' }}>
        <TokenLogo token={token} />

        {/* Name · Ticker · Chain — three stacked rows */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {token.name}
          </div>
          <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {clipSymbol(token.symbol, 28)}
          </div>
          <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 99, background: `${token.chainColor}22`, color: token.chainColor, fontWeight: 600, display: 'inline-block' }}>
              {token.chainLabel}
            </span>
            {token.source === 'agw' && <AgwBadge />}
            {token.source === 'cip113' && <ProgrammableBadge />}
          </div>
        </div>

        {/* Balance · Native equiv · USD — three stacked rows aligned to right */}
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
            {token.balance} <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--text-secondary)' }}>{clipSymbol(token.symbol)}</span>
          </div>
          <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginTop: 2, minHeight: 14 }}>
            {token.nativeEquivalent ?? ''}
          </div>
          <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', marginTop: 2, minHeight: 14 }}>
            {fmt(token.usdValue) ?? ''}
          </div>
        </div>
      </div>

      {/* Action buttons — only mounted on hover so they take zero layout space
          otherwise (always mounted on touch screens, which can't hover) */}
      {(isHovered || COARSE_POINTER) && (
        <div style={{ marginLeft: 3 }}>
          <AssetActionButtons
            onSpam={onSpam}
            onSend={canSendToken(token) ? () => onSend(token) : undefined}
            onSwap={onSwap && swapTokenFromHolding(token) ? () => onSwap(token) : undefined}
          />
        </div>
      )}
    </div>
  )
}

// ─── Tokens sub-tab ───────────────────────────────────────────────────────────

interface TokensViewProps {
  result: TokensResult | null
  loading: boolean
  hiddenItems: Set<string>
  spamItems: Set<string>
  search: string
  onSpam: (id: string) => void
  onSend: (token: WalletToken) => void
  onSwap?: (token: WalletToken) => void
  onOpen: (token: WalletToken) => void
}

function TokensView({ result, loading, hiddenItems, spamItems, search, onSpam, onSend, onSwap, onOpen }: TokensViewProps) {
  const [hovered, setHovered] = useState<string | null>(null)

  const q = search.trim().toLowerCase()
  const baseVisible = result ? result.tokens.filter(t => !hiddenItems.has(tokenKey(t)) && !spamItems.has(tokenKey(t))) : []
  const visible = q
    ? baseVisible.filter(t => t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.chainLabel.toLowerCase().includes(q))
    : baseVisible
  const chainErrors = Object.entries(result?.chainErrors ?? {})

  if (loading) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10 }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--border)', animation: 'pulse 1.4s ease infinite', flexShrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div style={{ width: 80, height: 10, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease infinite', marginBottom: 6 }} />
            <div style={{ width: 50, height: 8, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease infinite' }} />
          </div>
          <div style={{ width: 60, height: 10, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease infinite' }} />
        </div>
      ))}
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {visible.length === 0 && (
        <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
          {q
            ? 'No tokens match your search.'
            : result?.tokens.length ? 'All tokens are hidden.'
            : chainErrors.length ? 'No tokens could be loaded.'
            : 'No tokens found across all chains.'}
        </div>
      )}

      {/* A provider outage must not masquerade as an empty wallet: name the
          chains that failed, the same way the Collectibles tab already does. */}
      {!q && chainErrors.length > 0 && (
        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 4 }}>
            Networks unavailable — balances may be incomplete
          </div>
          {chainErrors.map(([chain, err]) => (
            <div key={chain} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
              <span style={{ color: 'var(--text-secondary)', minWidth: 80 }}>{chain}</span>
              <span style={{ color: '#ef4444', fontFamily: 'var(--font-mono)', fontSize: 10, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{err}</span>
            </div>
          ))}
        </div>
      )}

      {visible.map(token => {
        const id = tokenKey(token)
        const isHovered = hovered === id
        return (
          <TokenRow
            key={id}
            token={token}
            isHovered={isHovered}
            onMouseEnter={() => setHovered(id)}
            onMouseLeave={() => setHovered(null)}
            onSpam={() => onSpam(id)}
            onSend={onSend}
            onSwap={onSwap}
            onOpen={onOpen}
          />
        )
      })}
    </div>
  )
}

// ─── NFT Detail Modal ─────────────────────────────────────────────────────────

// Native unit per chain, for showing a collection floor (e.g. "14500 MON").
const NFT_NATIVE_SYMBOL: Record<string, string> = {
  ethereum: 'ETH', arbitrum: 'ETH', optimism: 'ETH', base: 'ETH', blast: 'ETH',
  abstract: 'ETH', soneium: 'ETH', worldchain: 'ETH', zora: 'ETH', robinhood: 'ETH',
  arc: 'USDC',
  polygon: 'POL', avalanche: 'AVAX', gnosis: 'xDAI', apechain: 'APE', ronin: 'RON',
  monad: 'MON', solana: 'SOL', cardano: 'ADA', tron: 'TRX', dogecoin: 'DOGE',
}
const formatFloor = (n: number) => Number(n.toFixed(4)).toLocaleString('en-US')

function NftDetailModal({ nft, onClose, onSend, canUseAvatar }: {
  nft: WalletCollectible
  onClose: () => void
  onSend: (nft: WalletCollectible) => void
  canUseAvatar: boolean
}) {
  const { fmt } = useDisplayCurrency()
  const [floor, setFloor]     = useState<NftFloorPrice | null>(null)
  const [copying, setCopying] = useState<string | null>(null)
  const [download, setDownload] = useState<{ state: 'idle' | 'saving' | 'saved' | 'error'; message?: string }>({ state: 'idle' })
  const artwork=useRef<HTMLDivElement>(null)
  const [avatarSaving,setAvatarSaving]=useState(false)
  const [avatarNotice,setAvatarNotice]=useState('')
  const useAvatar=async()=>{
    setAvatarSaving(true);setAvatarNotice('')
    try {
      const profile=await window.wallet.chainlensGetProfile()
      if(!profile)throw new Error('Sync your ChainLens profile first.')
      const image=artwork.current?.querySelector('img')?.currentSrc || nft.image
      if(!image)throw new Error('This NFT has no image.')
      const result=await window.wallet.chainlensUpdateProfile({avatar_url:image,avatar_nft_key:canonicalNftKey(nft.chain,nft.contractAddress,nft.tokenId)})
      if(!result.success)throw new Error(result.error || 'Could not save profile picture')
      setAvatarNotice('Profile picture updated')
    }catch(e){setAvatarNotice(e instanceof Error ? e.message : 'Could not save profile picture')}
    finally{setAvatarSaving(false)}
  }

  useEffect(() => {
    // The collectible already carries a precomputed floor (nft.floorPrice / nft.usdValue)
    // from the eager floor valuation, which covers every chain (incl. Monad/Solana). Only
    // hit the per-NFT IPC as a fallback when the object has no floor at all.
    if (nft.floorPrice == null && nft.contractAddress) {
      window.wallet.getNftFloor(nft.chain, nft.contractAddress).then(setFloor).catch(() => {})
    }
    // Prevent body scroll
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [nft])

  function copy(text: string, key: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopying(key)
      setTimeout(() => setCopying(null), 1200)
    })
  }

  /**
   * Save the artwork to the OS Downloads folder.
   *
   * Electron/Android hand this to the platform (main process / Android
   * MediaStore) because an <a download> pointing at a cross-origin image is
   * ignored by the browser engine: it degraded into a navigation, which the
   * wallet's window-open handler then sent to the SYSTEM default browser — so
   * clicking "Download Image" popped open Brave instead of saving anything.
   * The extension keeps the anchor: extension pages download it normally.
   */
  async function downloadImage() {
    if (!nft.image || download.state === 'saving') return
    const decoded=artwork.current?.querySelector('.nft-media[data-state="loaded"] img') as HTMLImageElement | null
    const imageUrl=decoded?.currentSrc || nft.image
    const base = nft.name.replace(/[^a-z0-9]/gi, '_') || 'nft'

    if (typeof window.wallet.downloadFile !== 'function') {
      const a = document.createElement('a')
      a.href = imageUrl
      a.download = `${base}.jpg`
      a.rel = 'noopener noreferrer'
      a.click()
      return
    }

    setDownload({ state: 'saving' })
    try {
      const result = await window.wallet.downloadFile(imageUrl, base)
      setDownload(result.ok
        ? { state: 'saved', message: result.fileName ? `Saved ${result.fileName} to Downloads` : 'Saved to Downloads' }
        : { state: 'error', message: result.error ?? 'Could not save the image.' })
    } catch (e) {
      setDownload({ state: 'error', message: e instanceof Error ? e.message : 'Could not save the image.' })
    }
    setTimeout(() => setDownload({ state: 'idle' }), 4000)
  }

  const short = (s: string, n = 10) => s.length <= n * 2 + 3 ? s : `${s.slice(0, n)}…${s.slice(-n)}`

  return (
    <BodyPortal>
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        background: 'rgba(0,0,0,0.82)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 20
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: 'var(--bg-dark)', border: '1px solid var(--border)',
          borderRadius: 16, width: '100%', maxWidth: 480,
          maxHeight: '90vh', overflow: 'hidden',
          display: 'flex', flexDirection: 'column',
          boxShadow: '0 24px 80px rgba(0,0,0,0.7)'
        }}
        role="dialog" aria-modal="true" aria-label={nft.name}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px 0' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{nft.name}</div>
            {nft.collectionName && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>{nft.collectionName}</div>
            )}
          </div>
          <button
            type="button" onClick={onClose} aria-label="Close NFT details"
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: 20, cursor: 'pointer', lineHeight: 1, padding: 4 }}
          >✕</button>
        </div>

        {/* Scrollable body */}
        <div style={{ overflowY: 'auto', flex: 1, padding: '12px 16px 16px' }}>

          {/* Image */}
          <div ref={artwork} style={{ width: '100%', paddingTop: '100%', position: 'relative', background: 'rgba(0,0,0,0.4)', borderRadius: 12, overflow: 'hidden', marginBottom: 14 }}>
            <NftImage src={nft.image} imageSources={nft.imageSources} artworkStatus={nft.artworkStatus} alt={nft.name} eager />
          </div>

          {/* Chain + floor row */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 10, padding: '2px 8px', borderRadius: 99, background: `${nft.chainColor}22`, color: nft.chainColor, fontWeight: 700 }}>{nft.chainLabel}</span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600 }}>{nft.contractType}</span>
            {/* Precomputed floor on the object — covers every chain incl. Monad/Solana. */}
            {nft.floorPrice != null && (
              <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                Floor: {formatFloor(nft.floorPrice)} {NFT_NATIVE_SYMBOL[nft.chain] ?? ''}{nft.usdValue ? ` · ${fmt(nft.usdValue)}` : ''}
              </span>
            )}
            {/* Fallback: per-NFT IPC lookup, only when the object had no floor. */}
            {nft.floorPrice == null && floor?.floor != null && (
              <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                Floor: {floor.floor} {floor.currency}{floor.floorUsd ? ` · ${fmt(floor.floorUsd)}` : ''}
              </span>
            )}
          </div>

          {/* Description */}
          {nft.description && (
            <p style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5, marginBottom: 12 }}>{nft.description}</p>
          )}

          {/* Meta fields */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
            {[
              { label: 'Token ID', value: nft.tokenId, key: 'tokenId' },
              { label: 'Contract', value: nft.contractAddress, key: 'contract' },
            ].map(({ label, value, key }) => (
              <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg-surface)', borderRadius: 8, padding: '6px 10px' }}>
                <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600, minWidth: 60 }}>{label}</span>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {short(value, 12)}
                </span>
                <button
                  type="button"
                  onClick={() => copy(value, key)}
                  style={{ background: 'none', border: 'none', color: copying === key ? 'var(--success)' : 'var(--text-muted)', cursor: 'pointer', fontSize: 12, padding: 2, flexShrink: 0 }}
                  title="Copy"
                >
                  {copying === key ? '✓' : '⎘'}
                </button>
              </div>
            ))}
          </div>

          {/* Traits */}
          {nft.traits && nft.traits.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 7 }}>Traits</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 6 }}>
                {nft.traits.map((t, i) => (
                  <div key={i} style={{ background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px' }}>
                    <div style={{ fontSize: 9, color: 'var(--accent-text)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>{t.trait_type}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-primary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.value}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Send — primary action, above the secondary row. Absent entirely for
              asset types the wallet can't move yet, replaced by the reason why:
              a disabled button here would just prompt "why?" with no answer. */}
          {canSendNft(nft) ? (
            <button
              type="button"
              onClick={() => onSend(nft)}
              className="btn btn-primary"
              style={{ width: '100%', marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/>
              </svg>
              Send
            </button>
          ) : (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5, marginBottom: 8, padding: '8px 10px', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 8 }}>
              {nftSendBlockedReason(nft)}
            </div>
          )}

          {/* Action buttons */}
          {canUseAvatar && nft.image && <button type="button" disabled={avatarSaving} onClick={useAvatar} style={{width:'100%',padding:10,marginBottom:10,borderRadius:8,border:'1px solid var(--border-active)',background:'var(--accent-dim)',color:'var(--accent-text)',cursor:'pointer'}}> {avatarSaving?'Saving…':'Use as profile picture'}</button>}
          {avatarNotice && <p role="status" style={{fontSize:12,marginBottom:10}}>{avatarNotice}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            {nft.image && (
              <button
                type="button" onClick={downloadImage} disabled={download.state === 'saving'}
                style={{
                  flex: 1, padding: '8px 0', borderRadius: 8,
                  background: 'var(--accent-dim)', border: '1px solid var(--border-active)',
                  color: 'var(--accent-text)', fontSize: 12, fontWeight: 700,
                  fontFamily: 'var(--font-body)',
                  cursor: download.state === 'saving' ? 'default' : 'pointer',
                  opacity: download.state === 'saving' ? 0.7 : 1,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6
                }}
              >
                <svg width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                {download.state === 'saving' ? 'Saving…' : download.state === 'saved' ? 'Saved' : 'Download Image'}
              </button>
            )}
            {nft.animationUrl && (
              <button
                type="button"
                onClick={() => { window.wallet.openBrowser(); setTimeout(() => window.wallet.browserNavigate(nft.animationUrl!), 400) }}
                style={{
                  flex: 1, padding: '8px 0', borderRadius: 8,
                  background: 'var(--bg-surface)', border: '1px solid var(--border)',
                  color: 'var(--text-secondary)', fontSize: 12, fontWeight: 700,
                  fontFamily: 'var(--font-body)', cursor: 'pointer'
                }}
              >
                View Animation
              </button>
            )}
          </div>
          {download.message && (
            <div style={{
              marginTop: 8, fontSize: 11, textAlign: 'center',
              color: download.state === 'error' ? 'var(--error)' : 'var(--text-muted)',
              wordBreak: 'break-word'
            }}>
              {download.message}
            </div>
          )}
        </div>
      </div>
    </div>
    </BodyPortal>
  )
}

// ─── Collectibles sub-tab ─────────────────────────────────────────────────────

interface CollectiblesViewProps {
  mosaic: boolean
  result: CollectiblesResult | null
  loading: boolean
  hiddenItems: Set<string>
  spamItems: Set<string>
  search: string
  onSpam: (id: string) => void
  onSelectNft: (nft: WalletCollectible) => void
  favorites: ReadonlySet<string>
  onToggleFavorite: (id: string) => void
}

function CollectiblesView({ result, loading, hiddenItems, spamItems, search, onSpam, onSelectNft, favorites, onToggleFavorite, mosaic }: CollectiblesViewProps) {
  const { fmt } = useDisplayCurrency()
  const [hovered, setHovered] = useState<string | null>(null)

  const q = search.trim().toLowerCase()
  const baseVisible = useMemo(() => sortNftFavorites(
    result ? result.items.filter(n => !hiddenItems.has(nftKey(n)) && !spamItems.has(nftKey(n))) : [], favorites
  ), [result, hiddenItems, spamItems, favorites])
  const visible = q
    ? baseVisible.filter(n => n.name.toLowerCase().includes(q) || (n.collectionName ?? '').toLowerCase().includes(q) || n.chainLabel.toLowerCase().includes(q))
    : baseVisible

  if (loading && !result?.items.length) return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
          <div style={{ width: '100%', paddingTop: '100%', background: 'var(--border)', animation: 'pulse 1.4s ease infinite' }} />
          <div style={{ padding: '8px 10px' }}>
            <div style={{ width: '70%', height: 9, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease infinite', marginBottom: 5 }} />
            <div style={{ width: '50%', height: 8, background: 'var(--border)', borderRadius: 4, animation: 'pulse 1.4s ease infinite' }} />
          </div>
        </div>
      ))}
    </div>
  )

  return (
    <div className="mmw-collectibles" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {result?.partial && <div role="status" style={{ color: 'var(--text-muted)', fontSize: 11, padding: '4px 0' }}>Loading more collectibles…</div>}
      {visible.length === 0 && (
        <div style={{ padding: '24px 0', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
            {q
              ? 'No collectibles match your search.'
              : result?.items.length ? 'All collectibles are hidden.' : 'No collectibles found.'}
          </div>
          {!q && result && Object.keys(result.chainResults ?? {}).length > 0 && (
            <div style={{ width: '100%', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 4 }}>Chain Diagnostics</div>
              {Object.entries(result.chainResults).map(([chain, info]) => (
                <div key={chain} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
                  <span style={{ color: 'var(--text-secondary)', minWidth: 80 }}>{chain}</span>
                  {info.error ? (
                    <span style={{ color: '#ef4444', fontFamily: 'var(--font-mono)', fontSize: 10, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{info.error}</span>
                  ) : (
                    <span style={{ color: info.count > 0 ? '#22c55e' : 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 10 }}>{info.count} NFTs</span>
                  )}
                </div>
              ))}
              {result.error && (
                <div style={{ marginTop: 4, fontSize: 10, color: '#ef4444', fontFamily: 'var(--font-mono)' }}>{result.error}</div>
              )}
            </div>
          )}
        </div>
      )}

      {mosaic ? <NftMosaic items={visible} favorites={favorites} onToggleFavorite={onToggleFavorite} onSpam={onSpam} onSelect={onSelectNft}/> : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {visible.map(nft => {
          const id = nftKey(nft)
          const isHovered = hovered === id
          return (
            <div key={id} data-nft-key={id}
              style={{ background: 'var(--bg-card)', border: `1px solid ${isHovered ? 'var(--border-active)' : 'var(--border)'}`, borderRadius: 10, overflow: 'hidden', transition: 'border-color var(--transition)', position: 'relative', cursor: 'pointer' }}
              onMouseEnter={() => setHovered(id)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelectNft(nft)}
            >
              <div style={{ width: '100%', paddingTop: '100%', position: 'relative', background: 'rgba(0,0,0,0.3)' }}>
                <NftImage src={nft.thumbnailUrl || nft.image} fallbackSrc={nft.image} imageSources={nft.imageSources} artworkStatus={nft.artworkStatus} alt={nft.name} />
                <button type="button"
                  aria-label={`${favorites.has(id) ? 'Unfavorite' : 'Favorite'} ${nft.name}`}
                  aria-pressed={favorites.has(id)}
                  title={favorites.has(id) ? 'Remove from favorites' : 'Add to favorites'}
                  onClick={e => { e.stopPropagation(); onToggleFavorite(id) }}
                  style={{ position: 'absolute', top: 6, left: 6, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(8,14,28,0.78)', color: favorites.has(id) ? '#fbbf24' : '#e2e8f0', cursor: 'pointer', zIndex: 1 }}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill={favorites.has(id) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                    <path d="m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91L12 3Z" />
                  </svg>
                </button>
                {(isHovered || COARSE_POINTER) && (
                  <div style={{ position: 'absolute', top: 6, right: 6 }} onClick={e => e.stopPropagation()}>
                    <AssetActionButtons onSpam={() => onSpam(id)} />
                  </div>
                )}
              </div>
              <div style={{ padding: '8px 10px' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nft.name}</div>
                  {nft.usdValue != null && (
                    <div style={{ fontSize: 10, fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', flexShrink: 0 }}>{fmt(nft.usdValue)}</div>
                  )}
                </div>
                {/* Collection name shares the last line with the chain tag, which
                    is pinned to the card's bottom-right corner. */}
                <div style={{ marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                    {nft.collectionName ?? ''}
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0, marginLeft: 'auto' }}>
                    <span style={{ fontSize: 9, padding: '1px 5px', borderRadius: 99, background: `${nft.chainColor}22`, color: nft.chainColor, fontWeight: 600 }}>{nft.chainLabel}</span>
                    {nft.source === 'agw' && <AgwBadge />}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </div>}
    </div>
  )
}

// Eye toggle beside the portfolio total — hides/shows the balance from view.
function EyeToggle({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={hidden ? 'Show balance' : 'Hide balance'}
      aria-label={hidden ? 'Show balance' : 'Hide balance'}
      style={{ background: 'none', border: 'none', padding: 4, cursor: 'pointer', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 0 }}
    >
      {hidden ? (
        <svg width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
          <line x1="1" y1="1" x2="23" y2="23"/>
        </svg>
      ) : (
        <svg width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
          <circle cx="12" cy="12" r="3"/>
        </svg>
      )}
    </button>
  )
}

// 7d PnL chip — beside the chart, below the balance and toolbar.
function PortfolioPnl({ data }: { data: number[] }) {
  if (data.length < 2) return null
  const isUp = data[data.length - 1] >= data[0]
  const changePct = data[0] > 0 ? ((data[data.length - 1] - data[0]) / data[0]) * 100 : 0
  return (
    <span style={{ fontSize: 12, fontWeight: 600, fontFamily: 'var(--font-mono)', color: isUp ? '#22c55e' : '#ef4444', whiteSpace: 'nowrap' }}>
      {isUp ? '▲' : '▼'} {Math.abs(changePct).toFixed(2)}%
    </span>
  )
}

// Compact 7d sparkline — sits top-right, under the toolbar buttons.
function PortfolioSparkline({ data }: { data: number[] }) {
  if (data.length < 2) return null
  const W = 150, H = 36
  const min = Math.min(...data)
  const max = Math.max(...data)
  const range = max - min || 1
  const pts = data
    .map((v, i) => `${(i / (data.length - 1)) * W},${H - ((v - min) / range) * (H - 4) - 2}`)
    .join(' ')
  const isUp = data[data.length - 1] >= data[0]
  const color = isUp ? '#22c55e' : '#ef4444'
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block' }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5"
        strokeLinejoin="round" strokeLinecap="round" opacity={0.9} />
    </svg>
  )
}

// The shared toolbar actions are carried as one bag (see HeaderToolbarProps)
// and spread below, so a new one reaches this page without an edit here.
interface Props extends HeaderToolbarProps {
  addresses: WalletAddresses
  onNavigate: (page: AppPage) => void
  onWalletDeleted: () => void
  hidden?: boolean
  /** Portfolio → Tokens "Swap": open the Swap tab with this coin selected. */
  onSwapToken?: (token: SwapToken) => void
  /**
   * The active account's addresses changed here (account switch, AGW link). The
   * app hands them to the other tabs: only this page's local copy used to be
   * updated, so the Swap tab kept quoting for the PREVIOUS account.
   */
  onAddressesChange?: (addresses: WalletAddresses) => void
}

const ALL_CHAINS = [
  'cardano', 'solana', 'bitcoin', 'polkadot', 'tron', 'dogecoin',
  'ethereum', 'arbitrum', 'optimism', 'base', 'polygon', 'avalanche',
  'blast', 'gnosis', 'monad', 'abstract', 'apechain', 'robinhood', 'arc', 'ronin',
  'soneium', 'worldchain', 'zora', 'hyperevm', 'bittorrent'
]

// EVM chains a token/NFT can be imported on by contract address — derived from
// ALL_CHAINS so it can't drift as chains are added. The rest are omitted because
// the import path is eth_call-based and has nothing to read on them. Main
// re-validates the id, so a mistake here can't write a bad import; it would only
// hide a chain from the picker.
const NON_EVM_CHAIN_IDS = ['cardano', 'solana', 'bitcoin', 'polkadot', 'tron', 'dogecoin']
const EVM_IMPORT_CHAINS = ALL_CHAINS.filter(id => !NON_EVM_CHAIN_IDS.includes(id))

// Testnet Mode: Polkadot + Dogecoin have no testnet data provider (hidden), and
// Bitcoin appears twice — Testnet3 + Testnet4 share the same tb1 addresses.
// Midnight (Preprod) rides this toggle too — its own network selector was
// removed; Testnet Mode -> preprod, Privacy Mode -> mainnet (see chain-config).
const TESTNET_CHAINS = [
  'cardano', 'solana', 'bitcoin', 'bitcoin-testnet4', 'tron', 'midnight',
  'ethereum', 'arbitrum', 'optimism', 'base', 'polygon', 'avalanche',
  'blast', 'gnosis', 'monad', 'abstract', 'apechain', 'robinhood', 'ronin',
  'soneium', 'worldchain', 'zora', 'hyperevm', 'bittorrent'
]

// Privacy Mode: ONLY the privacy-focused chains (mirrors PRIVACY_CHAINS in
// chain-config).
const PRIVACY_CHAINS = ['monero', 'zcash', 'midnight']

function sortedChains(balances: AllBalances | null, chains: string[]): string[] {
  if (!balances) return chains
  return [...chains].sort((a, b) => {
    const usdA = balances.chains[a]?.usdValue ?? 0
    const usdB = balances.chains[b]?.usdValue ?? 0
    if (usdB !== usdA) return usdB - usdA
    const natA = parseFloat(balances.chains[a]?.native ?? '0') || 0
    const natB = parseFloat(balances.chains[b]?.native ?? '0') || 0
    return natB - natA
  })
}

function getAddress(chainId: string, addresses: WalletAddresses, testnet = false): string | null {
  if (chainId === 'solana')   return addresses.solana   || null
  if (chainId === 'cardano')  return addresses.cardano  || null
  if (chainId === 'bitcoin')  return addresses.bitcoin  || null
  if (chainId === 'bitcoin-testnet4') return addresses.bitcoin || null  // same tb1 address as Testnet3
  if (chainId === 'polkadot') return addresses.polkadot || null
  if (chainId === 'tron')     return addresses.tron     || null
  if (chainId === 'dogecoin') return addresses.dogecoin || null
  if (chainId === 'monero')   return addresses.privacy?.monero || null
  if (chainId === 'zcash')    return addresses.privacy?.zcashTransparent || null
  // Midnight rides both modes: Preprod under Testnet Mode, Mainnet under
  // Privacy Mode — same account, different bech32 HRP (see wallet-core.ts).
  if (chainId === 'midnight') return (testnet ? addresses.testnet?.midnight : addresses.privacy?.midnight) || null
  return addresses.evm
}

export function DashboardPage({ addresses, onNavigate, onWalletDeleted, hidden = false, onSwapToken, onAddressesChange, ...toolbar }: Props) {
  const { fmt } = useDisplayCurrency()
  const [localAddresses, setLocalAddresses] = useState(addresses)
  const [balances, setBalances]             = useState<AllBalances | null>(null)
  const [loading, setLoading]               = useState(true)
  const [refreshing, setRefreshing]         = useState(false)
  const [history, setHistory]               = useState<AllHistory | null>(null)
  const [accountSwitching, setAccountSwitching] = useState(false)
  const [portfolioTab, setPortfolioTab]     = useState<PortfolioTab>('networks')
  // Portfolio search — filters whichever sub-tab is active; cleared on tab switch
  // so leftover text from "tokens" doesn't silently hide everything on "networks".
  const [portfolioSearch, setPortfolioSearch] = useState('')
  const [nftMosaic,setNftMosaic] = useState(()=>localStorage.getItem('mmw_nft_mosaic')==='true')
  const changePortfolioTab = useCallback((tab: PortfolioTab) => {
    setPortfolioTab(tab)
    setPortfolioSearch('')
  }, [])
  const [sendChain, setSendChain]           = useState<string | null>(null)
  /**
   * Non-native send in flight, opened from the Tokens or Collectibles tab.
   * Kept separate from `sendChain` (the Networks-tab native send) so the two
   * entry points can't interfere: opening one clears the other.
   */
  const [sendAsset, setSendAsset] = useState<{
    chainId: string
    source: 'eoa' | 'agw'
    asset: SendAsset
    balance: string | null
    rawBalance?: string
    symbol: string
    label?: string
    chainLabel?: string
  } | null>(null)
  // Testnet Mode — flipped from Settings (which reloads the renderer), so this
  // only needs to be read once on mount.
  const [testnet, setTestnet] = useState(false)
  useEffect(() => { window.wallet.getTestnetMode().then(setTestnet).catch(() => {}) }, [])
  // Privacy Mode — same reload-on-toggle doctrine as Testnet Mode.
  const [privacyMode, setPrivacyMode] = useState(false)
  useEffect(() => { window.wallet.getPrivacyMode?.().then(setPrivacyMode).catch(() => {}) }, [])

  // Custom (user-added) EVM networks — Electron-only bridge for now; the "+"
  // button and the extra network cards only appear when the bridge exists.
  const canCustomChains = typeof window.wallet.getCustomChains === 'function'
  const [customChains, setCustomChains] = useState<CustomChain[]>([])
  const [showAddChain, setShowAddChain] = useState(false)
  const [showImportToken, setShowImportToken] = useState(false)
  const [showImportNft, setShowImportNft] = useState(false)
  useEffect(() => { window.wallet.getCustomChains?.().then(setCustomChains).catch(() => {}) }, [])
  // Networks the import modals offer. The user's OWN networks come first, and
  // the modals default to the first entry: a built-in chain auto-detects its
  // assets, so anyone opening this dialog is usually on a chain where detection
  // does not run at all — which is exactly the user-added ones. With built-ins
  // first the dialog opened on Ethereum and looked up the pasted contract
  // against the wrong RPC. Built-ins carry no RPC here; main resolves that from
  // the id (see importableChains in token-fetcher).
  const importChains = useMemo<ImportChain[]>(() => [
    ...customChains.map(c => ({ id: c.id, name: c.name })),
    ...EVM_IMPORT_CHAINS.map(id => ({ id, name: getChainName(id) })),
  ], [customChains])

  // Spam filter state — per account, and carried on the ChainLens profile so the
  // same list applies on every device and on the ChainLens website.
  const { favorites: nftFavorites, toggleFavorite: toggleNftFavorite } = useNftFavorites(localAddresses.evm, testnet)
  const acctIdx = addresses.accountIndex ?? 0
  const {
    hidden: hiddenItems, spam: spamItems, allowed: allowedItems,
    markSpam, restore: restoreItem,
  } = useAssetFilters(acctIdx)
  const [showManager, setShowManager] = useState(false)
  const [tokensResult, setTokensResult] = useState<TokensResult | null>(null)
  // H-1: auto-flagged phishing airdrops (main's spam-filter.ts) are bucketed
  // with user-marked spam unless the user restored them. Every downstream
  // consumer (token list, manager, portfolio total, floor-valuation exclusions)
  // reads this effective set, so flagged tokens behave exactly like spam.
  const effectiveSpamItems = useMemo(() => {
    const flagged = (tokensResult?.tokens ?? []).filter(
      t => t.suspectedSpam && !allowedItems.has(tokenKey(t))
    )
    if (flagged.length === 0) return spamItems
    const merged = new Set(spamItems)
    for (const t of flagged) merged.add(tokenKey(t))
    return merged
  }, [tokensResult, spamItems, allowedItems])
  const [tokensLoading, setTokensLoading] = useState(true)
  const [collectibles, setCollectibles] = useState<CollectiblesResult | null>(null)
  const [collectiblesLoading, setCollectiblesLoading] = useState(true)
  // Ids the floor-valuation should skip (hidden/spam) — kept fresh for fetches.
  // Canonical keys: main matches them with the same canonicalNftKey().
  const excludeRef = useRef<string[]>([])
  useEffect(() => { excludeRef.current = [...hiddenItems, ...effectiveSpamItems] }, [hiddenItems, effectiveSpamItems])
  // True once balances + tokens + collectibles have ALL finished their first load.
  // Gates the portfolio total so it shows one complete figure (not a "growing"
  // partial) on startup — and, once true, stays true so the silent 3-min refresh
  // updates the number in place instead of flashing "Calculating…" again.
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  const [selectedNft, setSelectedNft] = useState<WalletCollectible | null>(null)
  const allNfts = collectibles?.items ?? []

  // Privacy toggle — hide the portfolio total from view. Persisted globally
  // (not per-account) so it stays hidden across account switches and restarts.
  const [balanceHidden, setBalanceHidden] = useState<boolean>(() => localStorage.getItem('mmw_balance_hidden') === '1')
  const toggleBalanceHidden = useCallback(() => {
    setBalanceHidden(prev => { const next = !prev; localStorage.setItem('mmw_balance_hidden', next ? '1' : '0'); return next })
  }, [])

  // Request sequence per fetcher. A portfolio fetch fans out over ~20 chains, so
  // one triggered by a user action (importing a token/NFT, adding a network)
  // routinely resolves BEFORE the slower load already in flight — and without
  // this guard that older response overwrites the newer one, making the
  // just-added asset vanish until the next 5-minute refresh.
  const balancesReq    = useRef(0)
  const tokensReq      = useRef(0)
  const collectiblesReq = useRef(0)
  const collectiblesOwner = useRef(addresses.evm)
  const profileNftOwner = profileCollectionOwner(localAddresses.evm, localAddresses.accountIndex ?? 0, testnet)
  const profileNftOwnerRef=useRef(profileNftOwner);profileNftOwnerRef.current=profileNftOwner
  useEffect(()=>()=>clearProfileCollectibles(),[profileNftOwner])

  const fetchCollectibles = useCallback(async (quiet = false) => {
    const seq = ++collectiblesReq.current
    if (!quiet) setCollectiblesLoading(true)
    try {
      const result = await loadProfileCollectibles(profileNftOwner, excludeRef.current, true)
      if (seq !== collectiblesReq.current) return   // superseded
      setCollectibles(previous => mergeCollectiblesUpdate(previous, result))
    } catch (err) {
      console.error('Collectibles fetch failed', err)
    } finally {
      // Leave the flag to whichever request is still current, so a superseded
      // one can't clear it while the newer fetch is still running.
      if (seq === collectiblesReq.current) setCollectiblesLoading(false)
    }
  }, [profileNftOwner])

  const fetchBalances = useCallback(async (quiet = false) => {
    const seq = ++balancesReq.current
    if (!quiet) setLoading(true)
    else setRefreshing(true)
    try {
      const result = await window.wallet.getBalances()
      if (seq !== balancesReq.current) return
      setBalances(result)
    } catch (err) {
      console.error('Balance fetch failed', err)
    } finally {
      if (seq === balancesReq.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  const fetchHistory = useCallback(async () => {
    try {
      const result = await window.wallet.getHistory()
      setHistory(result)
    } catch (err) {
      console.error('History fetch failed', err)
    }
  }, [])

  const fetchTokens = useCallback(async (quiet = false) => {
    const seq = ++tokensReq.current
    if (!quiet) setTokensLoading(true)
    try {
      const result = await window.wallet.getTokens()
      if (seq !== tokensReq.current) return
      setTokensResult(result)
    } catch (err) {
      console.error('Token fetch failed', err)
    } finally {
      if (seq === tokensReq.current) setTokensLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchBalances()
    fetchHistory()
    fetchTokens()
    fetchCollectibles()
  }, [fetchBalances, fetchHistory, fetchTokens, fetchCollectibles])

  // Mark the first complete load (all three resolved — flags clear even on error)
  // so the total can switch from "Calculating…" to the final figure, and stay there.
  useEffect(() => {
    if (!loading && !tokensLoading && !collectiblesLoading) setHasLoadedOnce(true)
  }, [loading, tokensLoading, collectiblesLoading])

  // getCollectibles returns before floor valuation finishes (the tab renders
  // immediately); when the background pass completes, main pushes the re-valued
  // list here — swap it in place so USD values fill in without a refetch.
  useEffect(() => {
    const onUpdated = (r: CollectiblesResult) => {
      if (r.ownerAddress && r.ownerAddress.toLowerCase() !== collectiblesOwner.current.toLowerCase()) return
      rememberProfileCollectibles(profileNftOwnerRef.current,r)
      setCollectibles(previous => mergeCollectiblesUpdate(previous, r))
    }
    window.wallet.onCollectiblesUpdated(onUpdated)
    return () => window.wallet.offCollectiblesUpdated(onUpdated)
  }, [])

  // Gentle background refresh every 5 minutes (immediate first load already ran on
  // mount, so there's no startup wait). Quiet — all fetchers run without setting their
  // loading flags, so tokens/NFTs/networks stay on screen (no skeleton flash, scroll
  // preserved) and the total doesn't revert to "Calculating…" (hasLoadedOnce stays true);
  // new data swaps in place when it resolves.
  useEffect(() => {
    const id = setInterval(() => {
      fetchBalances(true)
      fetchHistory()
      fetchTokens(true)
      fetchCollectibles(true)
    }, 300_000)
    return () => clearInterval(id)
  }, [fetchBalances, fetchHistory, fetchTokens, fetchCollectibles])

  // Privacy-chain sync can take a few passes, especially Monero's view-wallet
  // scanner on extension/Android. While any visible chain reports "Syncing...",
  // poll balances quietly so the card can flip to the real value as soon as the
  // worker catches up instead of waiting for the normal 5-minute refresh.
  useEffect(() => {
    if (!balances || !Object.values(balances.chains).some(b => b.error?.startsWith('Syncing'))) return
    const id = setInterval(() => fetchBalances(true), 10_000)
    return () => clearInterval(id)
  }, [balances, fetchBalances])

  const switchAccount = async (newIndex: number) => {
    if (newIndex < 0 || newIndex > 9 || accountSwitching) return
    setAccountSwitching(true)
    ++collectiblesReq.current
    collectiblesOwner.current = '' // Reject old-account pushes while setAccount is in flight.
    setHasLoadedOnce(false)
    setBalances(null)
    setHistory(null)
    setTokensResult(null)
    setCollectibles(null)
    try {
      const newAddresses = await window.wallet.setAccount(newIndex)
      collectiblesOwner.current = newAddresses.evm
      setLocalAddresses(newAddresses)
      onAddressesChange?.(newAddresses)
      fetchBalances()
      fetchHistory()
      fetchTokens()
      fetchCollectibles()
    } catch (err) {
      collectiblesOwner.current = localAddresses.evm
      console.error('Account switch failed', err)
    } finally {
      setAccountSwitching(false)
    }
  }

  // Memoized so it recomputes only when the underlying data changes — not on every
  // render (hover, tab switch). Iterating balances + all tokens + all NFTs (hundreds)
  // on each render was the source of the "calculating" lag. Deliberately a raw USD
  // NUMBER, not display text: switching display currency then costs one reformat
  // instead of re-summing the whole portfolio.
  const totalUsd = useMemo(() => {
    if (!balances) return null

    const chainTotal = Object.values(balances.chains)
      .map(b => b?.usdValue ?? 0)
      .reduce((a, b) => a + b, 0)

    const tokenTotal = (tokensResult?.tokens ?? [])
      .filter(t => {
        const k = tokenKey(t)
        return !hiddenItems.has(k) && !effectiveSpamItems.has(k)
      })
      .map(t => t.usdValue ?? 0)
      .reduce((a, b) => a + b, 0)

    // NFTs valued at collection floor (hidden/spam excluded).
    const nftTotal = (collectibles?.items ?? [])
      .filter(n => { const k = nftKey(n); return !hiddenItems.has(k) && !spamItems.has(k) })
      .map(n => n.usdValue ?? 0)
      .reduce((a, b) => a + b, 0)

    const total = chainTotal + tokenTotal + nftTotal
    return total > 0 ? total : null
  }, [balances, tokensResult, collectibles, hiddenItems, effectiveSpamItems])

  const totalDisplay = fmt(totalUsd)

  const lastUpdated = balances
    ? new Date(balances.fetchedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    : null

  const historyFor = (chainId: string): ChainHistory | null | undefined => {
    if (!history) return null                            // loading spinner
    return history[chainId]                               // only render when the fetcher has a chain entry
  }

  // Find active send chain balance & symbol for the modal
  const activeSendBalance = sendChain ? balances?.chains[sendChain]?.native ?? null : null
  const activeSendSymbol  = sendChain ? balances?.chains[sendChain]?.symbol ?? sendChain.toUpperCase() : ''

  // A send moves balances, token holdings and NFT ownership all at once, so all
  // three refetch. Indexers lag a few seconds behind the chain, so the 5-minute
  // interval that follows is what actually settles the numbers — this just
  // shortens the window where the tab still shows the pre-send state.
  const refreshAfterSend = useCallback(() => {
    fetchBalances(true); fetchTokens(true); fetchCollectibles(true)
  }, [fetchBalances, fetchTokens, fetchCollectibles])

  const openTokenSend = useCallback((token: WalletToken) => {
    if (!canSendToken(token)) return
    // AGW-held assets must move through the smart account, not the EOA — the
    // EOA doesn't own them and the transfer would revert.
    const isAgw = token.source === 'agw'
    setSendChain(null)
    setSendAsset({
      chainId: token.chain,
      source: isAgw ? 'agw' : 'eoa',
      asset: tokenToSendAsset(token),
      // Exact, unrounded — what the Available line and MAX are computed from.
      balance: token.rawBalance ? formatUnits(token.rawBalance, token.decimals) : token.balance,
      rawBalance: token.rawBalance,
      symbol: token.symbol,
      chainLabel: token.chainLabel,
    })
  }, [])

  // ── Token details panel ────────────────────────────────────────────────────
  // Selection is a KEY (account + mode + chain + exact identifier + source), never
  // a saved token object or array index: the token is re-derived from the latest
  // fetch, so a refresh updates it in place and an account/mode change makes the
  // key stop matching, which closes the panel. `tokenKey` stays the spam/filter key.
  const [detailsKey, setDetailsKey] = useState<string | null>(null)
  const detailsContextFor = useCallback((t: WalletToken): TokenDetailsContext => ({
    accountIndex: localAddresses.accountIndex ?? 0,
    accountAddress: localAddresses.evm,
    mode: testnet ? 'testnet' : privacyMode ? 'privacy' : 'mainnet',
    chainId: t.chain,
    chainType: getChainType(t.chain),
    addresses: localAddresses,
  }), [localAddresses, testnet, privacyMode])
  const detailsToken = useMemo(
    () => (detailsKey && tokensResult
      ? tokensResult.tokens.find(t => tokenDetailsKey(t, detailsContextFor(t)) === detailsKey) ?? null
      : null),
    [detailsKey, tokensResult, detailsContextFor],
  )
  useEffect(() => {
    if (detailsKey && (!detailsToken || portfolioTab !== 'tokens')) setDetailsKey(null)
  }, [detailsKey, detailsToken, portfolioTab])
  const openTokenDetails = useCallback((t: WalletToken) => {
    setDetailsKey(tokenDetailsKey(t, detailsContextFor(t)))
  }, [detailsContextFor])

  const openNftSend = useCallback((nft: WalletCollectible) => {
    if (!canSendNft(nft)) return
    const asset = nftToSendAsset(nft)
    if (!asset) return   // canSendNft gates the button; this is belt-and-braces
    const isAgw = nft.source === 'agw'
    setSelectedNft(null)
    setSendChain(null)
    setSendAsset({
      chainId: nft.chain,
      source: isAgw ? 'agw' : 'eoa',
      asset,
      balance: nft.quantity ?? null,
      rawBalance: nft.quantity ?? '1',
      symbol: NFT_NATIVE_SYMBOL[nft.chain] ?? '',
      label: nft.name || `#${nft.tokenId}`,
      chainLabel: nft.chainLabel,
    })
  }, [])

  // "Hidden (n)" count for whichever sub-tab is active — lives in the fixed
  // tab bar/search row now, so it needs computing up here instead of inside
  // TokensView/CollectiblesView.
  const portfolioHiddenCount =
    portfolioTab === 'tokens'
      ? (tokensResult ? tokensResult.tokens.filter(t => hiddenItems.has(tokenKey(t)) || effectiveSpamItems.has(tokenKey(t))).length : 0)
      : portfolioTab === 'collectibles'
      ? (collectibles ? collectibles.items.filter(n => hiddenItems.has(nftKey(n)) || spamItems.has(nftKey(n))).length : 0)
      : 0

  return (
    <div className="page fade-in" style={{ gap: 0, padding: 0, overflow: 'hidden', position: 'relative', display: hidden ? 'none' : 'flex' }}>
      {/* Fixed header — keeps the titlebar logo clear of scrolling content. The
          divider sits below the tab bar/search row (see next block) so those
          stay pinned above the scrolling list too. */}
      <div className="portfolio-heading-region" style={{ padding: '24px 20px 12px', flexShrink: 0 }}>
      {/* Header */}
      <div className="portfolio-header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <div className="portfolio-summary" style={{ minWidth: 0, flex: 1 }}>
          <h1 className="page-title" style={{ fontSize: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
            Portfolio
            {testnet && (
              <span style={{
                fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', padding: '2px 7px',
                borderRadius: 6, color: '#f59e0b', background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
              }}>
                TESTNET
              </span>
            )}
            {privacyMode && (
              <span style={{
                fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', padding: '2px 7px',
                borderRadius: 6, color: '#a78bfa', background: 'rgba(124, 58, 237, 0.14)',
                border: '1px solid rgba(124, 58, 237, 0.4)',
              }}>
                PRIVACY
              </span>
            )}
          </h1>
          {!hasLoadedOnce ? (
            <div className="portfolio-total" style={{ fontWeight: 700, fontFamily: 'var(--font-display)', color: 'var(--text-muted)', marginTop: 4 }}>
              Calculating…
            </div>
          ) : totalDisplay ? (
            <div className="portfolio-balance-row" style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
              <div className="portfolio-total" title={balanceHidden ? undefined : totalDisplay} style={{ fontWeight: 700, fontFamily: 'var(--font-display)', color: 'var(--text-primary)', letterSpacing: balanceHidden ? '0.08em' : undefined }}>
                {balanceHidden ? '••••••' : totalDisplay}
              </div>
              <div style={{ flexShrink: 0 }}>
                <EyeToggle hidden={balanceHidden} onToggle={toggleBalanceHidden} />
              </div>
            </div>
          ) : null}
          {(lastUpdated || (balances?.portfolioSparkline?.length ?? 0) > 1) && (
            <div className="portfolio-update-row" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
              {lastUpdated && <span>Updated {lastUpdated}</span>}
              {balances?.portfolioSparkline && balances.portfolioSparkline.length > 1 && <PortfolioPnl data={balances.portfolioSparkline} />}
            </div>
          )}

          {/* Account switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 8 }}>
            <button
              type="button"
              onClick={() => switchAccount(localAddresses.accountIndex - 1)}
              disabled={localAddresses.accountIndex === 0 || accountSwitching}
              style={{ background: 'none', border: 'none', padding: '2px 6px', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, lineHeight: 1, opacity: localAddresses.accountIndex === 0 ? 0.3 : 1 }}
            >‹</button>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', minWidth: 64, textAlign: 'center' }}>
              {accountSwitching ? 'Switching…' : `Account ${localAddresses.accountIndex}`}
            </span>
            <button
              type="button"
              onClick={() => switchAccount(localAddresses.accountIndex + 1)}
              disabled={localAddresses.accountIndex >= 9 || accountSwitching}
              style={{ background: 'none', border: 'none', padding: '2px 6px', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16, lineHeight: 1, opacity: localAddresses.accountIndex >= 9 ? 0.3 : 1 }}
            >›</button>
            {/* Add a custom network — mainnet portfolio only (Testnet Mode swaps
                the whole set; Privacy Mode is a filter), Electron bridge only. */}
            {canCustomChains && !testnet && !privacyMode && (
              <button
                type="button"
                onClick={() => setShowAddChain(true)}
                title="Add a custom network"
                aria-label="Add a custom network"
                style={{
                  marginLeft: 6, width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: 'var(--accent-dim)', border: '1px solid var(--border)', borderRadius: 6,
                  color: 'var(--accent)', fontSize: 14, lineHeight: 1, cursor: 'pointer', padding: 0,
                  transition: 'all var(--transition)'
                }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--border-active)' }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)' }}
              >+</button>
            )}
          </div>
        </div>

        <div className="portfolio-tools" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 10, flexShrink: 0 }}>
          <HeaderToolbar
            {...toolbar}
            onRefresh={() => { fetchBalances(true); fetchHistory() }}
            refreshing={refreshing}
          />
          {balances?.portfolioSparkline && balances.portfolioSparkline.length > 1 && (
            <div className="portfolio-chart-row">
              <PortfolioSparkline data={balances.portfolioSparkline} />
            </div>
          )}
        </div>
      </div>
      </div>{/* end fixed header */}

      {/* Fixed tab bar + search row — the divider that used to sit above these
          now sits below them, so Networks/Tokens/Collectibles (and the search
          box) stay pinned while the list underneath scrolls. */}
      <div className="portfolio-controls-region" style={{ padding: '0 20px 12px', flexShrink: 0, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {/* Portfolio sub-tab bar */}
        {/* --input-bg, not a hardcoded black wash: on a dark theme the token IS
            rgba(0,0,0,0.3), so this looks unchanged, but a light custom theme
            tints it from the text colour instead of laying grey over paper.
            Same fill as the address chip, which is what it has to match. */}
        <SappySeal/>
        <div className="portfolio-tabs" style={{ display: 'flex', gap: 4, background: 'var(--input-bg)', borderRadius: 'var(--radius-sm)', padding: 3, flexShrink: 0 }}>
          {(['networks', 'tokens', 'collectibles'] as PortfolioTab[]).map(tab => (
            <button
              key={tab}
              className={`portfolio-tab-${tab}`}
              type="button"
              onClick={() => changePortfolioTab(tab)}
              style={{
                flex: 1, padding: '6px 0', borderRadius: 6,
                border: `1px solid ${portfolioTab === tab ? 'var(--border-active)' : 'transparent'}`,
                background: portfolioTab === tab ? 'var(--accent-dim)' : 'transparent',
                color: portfolioTab === tab ? 'var(--accent)' : 'var(--text-muted)',
                fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'var(--font-body)',
                letterSpacing: '0.04em', transition: 'all var(--transition)',
                textTransform: 'capitalize'
              }}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* Search — stretches to just before the Hidden button (tokens/collectibles only) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {portfolioTab==='collectibles' && <button type="button" className="mmw-mosaic-toggle" aria-label="Collection mosaic" title="Toggle collection mosaic" aria-pressed={nftMosaic} onClick={()=>setNftMosaic(value=>{localStorage.setItem('mmw_nft_mosaic',String(!value)); return !value})}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="1" y="1" width="6" height="9" rx="1"/><rect x="9" y="1" width="6" height="5" rx="1"/><rect x="9" y="8" width="6" height="7" rx="1"/><rect x="1" y="12" width="6" height="3" rx="1"/></svg>Mosaic
          </button>}
          <input
            value={portfolioSearch}
            onChange={e => setPortfolioSearch(e.target.value)}
            placeholder={
              portfolioTab === 'networks' ? 'Search networks…' :
              portfolioTab === 'tokens' ? 'Search tokens…' : 'Search collectibles…'
            }
            style={{
              flex: 1, minWidth: 0, background: 'var(--input-bg)', border: '1px solid var(--border)',
              borderRadius: 'var(--radius-sm)', color: 'var(--text-primary)',
              fontFamily: 'var(--font-body)', fontSize: 12, padding: '7px 10px', outline: 'none'
            }}
            onFocus={e => (e.target.style.borderColor = 'var(--border-active)')}
            onBlur={e => (e.target.style.borderColor = 'var(--border)')}
          />
          {/* Import a token / NFT by contract address, on any EVM network. Hidden in
              Testnet Mode (testnet chain ids are the SAME as mainnet's, so a stored
              import would resurface as a mainnet holding — main rejects it too) and
              in Privacy Mode (the portfolio is filtered to XMR/ZEC/NIGHT there). */}
          {(portfolioTab === 'tokens' || portfolioTab === 'collectibles') && canCustomChains && !testnet && !privacyMode && (
            <button type="button"
              onClick={() => portfolioTab === 'tokens' ? setShowImportToken(true) : setShowImportNft(true)}
              title={`Import ${portfolioTab === 'tokens' ? 'a token' : 'an NFT'} by contract address`}
              style={{ flexShrink: 0, fontSize: 10, padding: '3px 10px', borderRadius: 99, background: 'var(--accent-dim)', border: '1px solid var(--border)', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }}>
              + Import
            </button>
          )}
          {portfolioHiddenCount > 0 && (
            <button type="button" onClick={() => setShowManager(true)}
              style={{ flexShrink: 0, fontSize: 10, padding: '3px 10px', borderRadius: 99, background: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text-muted)', cursor: 'pointer', fontWeight: 600 }}>
              Spam ({portfolioHiddenCount})
            </button>
          )}
        </div>
      </div>

      {/* Scrollable content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '14px 20px 16px', display: 'flex', flexDirection: 'column', gap: 16, position: 'relative' }}>

      {/* Tab content */}
      {portfolioTab === 'networks' && (() => {
        // The AGW smart-wallet card is interleaved with the regular chain cards
        // and sorted by USD value (then native) exactly like any other chain —
        // its value comes from the synthetic 'abstract-agw' balance entry.
        const usdOf = (id: string) => balances?.chains[id]?.usdValue ?? 0
        const natOf = (id: string) => parseFloat(balances?.chains[id]?.native ?? '0') || 0
        // User-added networks join the mainnet set only — white placeholder
        // accent until the chain is supported natively with its brand color.
        const chainIds = privacyMode ? PRIVACY_CHAINS
          : testnet ? TESTNET_CHAINS
          : [...ALL_CHAINS, ...customChains.map(c => c.id)]
        const customById = new Map(customChains.map(c => [c.id, c]))
        const rows = sortedChains(balances, chainIds).map(chainId => ({
          label: customById.get(chainId)?.name ?? getChainName(chainId),
          usd: usdOf(chainId),
          nat: natOf(chainId),
          node: (
            <ChainCard
              key={chainId}
              chainId={chainId}
              meta={(() => {
                const c = customById.get(chainId)
                if (!c) return undefined
                // No bundled logomark for a network we've never seen — fall back
                // to its explorer's favicon (the same host we already query for
                // tokens), and to the colour dot if that 404s.
                let iconUrl: string | undefined
                try { if (c.explorerUrl) iconUrl = new URL('/favicon.ico', c.explorerUrl).href } catch { /* bad URL — dot it is */ }
                return { name: c.name, networks: 'Custom Network', color: '#FFFFFF', colorRgb: '255, 255, 255', iconUrl }
              })()}
              testnet={testnet}
              balance={balances?.chains[chainId] ?? null}
              address={getAddress(chainId, localAddresses, testnet)}
              altAddresses={(() => {
                if ((chainId === 'bitcoin' || chainId === 'bitcoin-testnet4') && localAddresses) {
                  return [
                    { label: 'Native SegWit · Payment', address: localAddresses.bitcoin },
                    { label: 'Nested SegWit', address: localAddresses.bitcoinNested },
                    { label: 'Taproot · Ordinals', address: localAddresses.bitcoinTaproot },
                  ]
                }
                if (chainId === 'midnight') {
                  // Preprod under Testnet Mode, Mainnet under Privacy Mode — same
                  // account, different bech32 HRP (see wallet-core.ts).
                  const mn = testnet ? localAddresses.testnet : localAddresses.privacy
                  if (!mn?.midnight) return undefined
                  return [
                    { label: 'Unshielded · NIGHT', address: mn.midnight },
                    ...(mn.midnightShielded ? [{ label: 'Shielded', address: mn.midnightShielded }] : []),
                    ...(mn.midnightDust ? [{ label: 'DUST · fees', address: mn.midnightDust }] : []),
                  ]
                }
                return undefined
              })()}
              loading={loading}
              // No Send button when: Testnet4 (display-only, sends go via
              // Testnet3), Midnight without the Electron-only send bridge
              // (extension/Capacitor — see midnight-send.ts's doctrine), or a
              // receive-only Monero card (browser targets — send needs the
              // desktop/native backend).
              onSend={
                chainId === 'bitcoin-testnet4' ||
                (chainId === 'midnight' && typeof window.wallet.sendMidnight !== 'function') ||
                (chainId === 'monero' && balances?.chains['monero']?.error === 'receive-only')
                  ? undefined
                  : () => setSendChain(chainId)
              }
              history={historyFor(chainId)}
            />
          )
        }))
        // AGW is a mainnet Abstract smart account — hidden in Testnet Mode, and
        // in Privacy Mode (Abstract is not a privacy chain).
        if (!testnet && !privacyMode) {
          rows.push({
            label: 'Abstract Smart Wallet',
            usd: usdOf('abstract-agw'),
            nat: natOf('abstract-agw'),
            node: (
              <AgwPanel
                key="abstract-agw"
                addresses={localAddresses}
                balance={balances?.chains['abstract-agw'] ?? null}
                onSend={() => setSendChain('abstract-agw')}
                onAgwChanged={(updated) => { setLocalAddresses(updated); onAddressesChange?.(updated); fetchBalances(true); fetchTokens(); fetchCollectibles(); fetchHistory() }}
                history={historyFor('abstract-agw')}
              />
            )
          })
        }
        rows.sort((a, b) => (b.usd - a.usd) || (b.nat - a.nat))
        const q = portfolioSearch.trim().toLowerCase()
        const filtered = q ? rows.filter(r => r.label.toLowerCase().includes(q)) : rows
        if (filtered.length === 0) {
          return (
            <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              No networks match your search.
            </div>
          )
        }
        // Wrapped, not spread into the scroll column: the cards tile into as many
        // columns as the window is wide (see .network-grid) instead of each one
        // stretching to the full width of a maximised desktop window.
        return <div className="network-grid">{filtered.map(r => r.node)}</div>
      })()}
      {portfolioTab === 'tokens' && (
        <TokensView
          result={tokensResult}
          loading={tokensLoading}
          hiddenItems={hiddenItems}
          spamItems={effectiveSpamItems}
          search={portfolioSearch}
          onSpam={markSpam}
          onSend={openTokenSend}
          onSwap={onSwapToken ? (t) => { const s = swapTokenFromHolding(t); if (s) onSwapToken(s) } : undefined}
          onOpen={openTokenDetails}
        />
      )}
      {portfolioTab === 'collectibles' && (
        <CollectiblesView
          mosaic={nftMosaic}
          favorites={nftFavorites}
          onToggleFavorite={toggleNftFavorite}
          result={collectibles}
          loading={collectiblesLoading}
          hiddenItems={hiddenItems}
          spamItems={spamItems}
          search={portfolioSearch}
          onSpam={markSpam}
          onSelectNft={setSelectedNft}
        />
      )}

      </div>{/* end scrollable content */}

      {portfolioTab === 'tokens' && detailsToken && (
        <TokenDetailsPanel
          key={detailsKey ?? undefined}
          token={detailsToken}
          context={detailsContextFor(detailsToken)}
          networkLabel={detailsToken.chainLabel}
          logo={<TokenLogo token={detailsToken} />}
          badges={detailsToken.source === 'agw' ? <AgwBadge /> : detailsToken.source === 'cip113' ? <ProgrammableBadge /> : undefined}
          sendSupported={canSendToken(detailsToken)}
          swapSupported={!!onSwapToken && !!swapTokenFromHolding(detailsToken)}
          history={historyFor(detailsToken.source === 'agw' ? 'abstract-agw' : detailsToken.chain)}
          onClose={() => setDetailsKey(null)}
          // Hand the live holding (exact rawBalance, source) to the ORIGINAL handlers.
          onSend={() => { const t = detailsToken; setDetailsKey(null); openTokenSend(t) }}
          onSwap={() => { const s = swapTokenFromHolding(detailsToken); setDetailsKey(null); if (s && onSwapToken) onSwapToken(s) }}
        />
      )}

      {selectedNft && (
        <NftDetailModal nft={selectedNft} onClose={() => setSelectedNft(null)} onSend={openNftSend} canUseAvatar={!hiddenItems.has(nftKey(selectedNft)) && !spamItems.has(nftKey(selectedNft))} />
      )}

      {/* Send modal — native asset, opened from a network card or the AGW panel */}
      {sendChain && (
        <SendModal
          contextKey={JSON.stringify([localAddresses.evm, localAddresses.accountIndex, localAddresses.agw, localAddresses.agwOwned, accountSwitching, testnet, privacyMode])}
          chainId={sendChain === 'abstract-agw' ? 'abstract' : sendChain}
          source={sendChain === 'abstract-agw' ? 'agw' : 'eoa'}
          balance={activeSendBalance}
          symbol={activeSendSymbol}
          onClose={() => setSendChain(null)}
          onSent={refreshAfterSend}
        />
      )}

      {/* Send modal — token or NFT, opened from the Tokens/Collectibles tabs */}
      {sendAsset && (
        <SendModal
          contextKey={JSON.stringify([localAddresses.evm, localAddresses.accountIndex, localAddresses.agw, localAddresses.agwOwned, accountSwitching, testnet, privacyMode])}
          chainId={sendAsset.chainId}
          source={sendAsset.source}
          asset={sendAsset.asset}
          balance={sendAsset.balance}
          rawBalance={sendAsset.rawBalance}
          symbol={sendAsset.symbol}
          assetLabel={sendAsset.label}
          chainLabel={sendAsset.chainLabel}
          onClose={() => setSendAsset(null)}
          onSent={refreshAfterSend}
        />
      )}

      {/* Add custom network modal */}
      {showAddChain && (
        <AddChainModal
          onClose={() => setShowAddChain(false)}
          onChanged={(chains) => {
            setCustomChains(chains)
            // A new network can carry balances, tokens and NFTs — refresh all
            // three quietly so its assets appear without a manual refresh.
            fetchBalances(true); fetchTokens(true); fetchCollectibles(true)
          }}
        />
      )}

      {/* Import token modal (any EVM network) */}
      {showImportToken && (
        <ImportTokenModal
          chains={importChains}
          onClose={() => setShowImportToken(false)}
          onChanged={() => fetchTokens(true)}
        />
      )}

      {/* Import NFT modal (any EVM network) */}
      {showImportNft && (
        <ImportNftModal
          chains={importChains}
          onClose={() => setShowImportNft(false)}
          onChanged={() => fetchCollectibles(true)}
        />
      )}

      {/* Spam manager modal */}
      {showManager && (
        <SpamManagerModal
          hiddenItems={hiddenItems}
          spamItems={effectiveSpamItems}
          allTokens={tokensResult?.tokens ?? []}
          allNfts={allNfts}
          onRestore={restoreItem}
          onClose={() => setShowManager(false)}
        />
      )}
    </div>
  )
}
