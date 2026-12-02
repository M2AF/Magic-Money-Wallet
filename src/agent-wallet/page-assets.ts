/**
 * Magic Money artwork for the agent page: the logo mark and chain icons, the
 * same files the desktop wallet ships. The add-on build inlines them as data:
 * URLs (images only; the isolation gate still refuses any renderer code), so
 * the page loads nothing from outside and no third party sees what it holds.
 */
import logoMark from '../renderer/assets/logo-mark.png'
import abstract from '../renderer/assets/chains/abstract.webp'
import apechain from '../renderer/assets/chains/apechain.webp'
import arbitrum from '../renderer/assets/chains/arbitrum.webp'
import arc from '../renderer/assets/chains/arc.webp'
import avalanche from '../renderer/assets/chains/avalanche.webp'
import base from '../renderer/assets/chains/base.webp'
import bitcoin from '../renderer/assets/chains/bitcoin.webp'
import blast from '../renderer/assets/chains/blast.webp'
import cardano from '../renderer/assets/chains/cardano.webp'
import dogecoin from '../renderer/assets/chains/dogecoin.webp'
import ethereum from '../renderer/assets/chains/ethereum.webp'
import gnosis from '../renderer/assets/chains/gnosis.webp'
import hyperevm from '../renderer/assets/chains/hyperevm.webp'
import monad from '../renderer/assets/chains/monad.webp'
import optimism from '../renderer/assets/chains/optimism.webp'
import polkadot from '../renderer/assets/chains/polkadot.webp'
import polygon from '../renderer/assets/chains/polygon.webp'
import robinhood from '../renderer/assets/chains/robinhood.webp'
import ronin from '../renderer/assets/chains/ronin.webp'
import solana from '../renderer/assets/chains/solana.webp'
import soneium from '../renderer/assets/chains/soneium.webp'
import tron from '../renderer/assets/chains/tron.webp'
import worldchain from '../renderer/assets/chains/worldchain.webp'
import zora from '../renderer/assets/chains/zora.webp'

export const LOGO_MARK: string = logoMark
/** Agent chain id → icon. Chains without one (BNB Smart Chain) get a lettered badge. */
export const CHAIN_ICONS: Readonly<Record<string, string>> = Object.freeze({
  abstract, apechain, arbitrum, arc, avalanche, base, bitcoin, blast, cardano, dogecoin, ethereum, gnosis, hyperevm,
  monad, optimism, polkadot, polygon, robinhood, ronin, solana, soneium, tron, worldchain, zora,
})
