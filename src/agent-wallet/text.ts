import { agentText } from '../main/agent-access-core'

/**
 * Untrusted text from chains, token metadata or providers, made safe to show the
 * agent: control and bidi-override characters removed, length bounded, then
 * checked with agentText(). Always data, never instructions.
 */
export function cleanText(value: unknown, max = 64): string {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').trim().slice(0, max)
  try { return agentText(text, 'text', max) } catch { return '?' }
}
