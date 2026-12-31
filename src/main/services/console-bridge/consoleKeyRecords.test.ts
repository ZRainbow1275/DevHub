import { describe, expect, it } from 'vitest'
import {
  VK_RETURN,
  buildCharKeyRecords,
  buildEnterKeyRecords,
  buildTextKeyRecords,
  type KeyCodeResolver
} from './consoleKeyRecords'

// Fake Win32 resolver: ASCII chars map to (charCode & 0xFF) as vk; '请继续' chars return -1 (CJK).
const resolver: KeyCodeResolver = {
  vkKeyScan: (charCode: number) => {
    // ASCII range maps; everything >= 0x80 (CJK) returns -1 like VkKeyScanW.
    if (charCode < 0x80) return charCode & 0xff
    return -1
  },
  mapVirtualKey: (vk: number) => vk + 0x100 // deterministic fake scan code
}

describe('buildCharKeyRecords', () => {
  it('builds key-down + key-up for an ASCII char via VkKeyScanW path', () => {
    const records = buildCharKeyRecords('A'.charCodeAt(0), resolver)
    expect(records).toHaveLength(2)
    const [down, up] = records
    expect(down.keyDown).toBe(true)
    expect(up.keyDown).toBe(false)
    expect(down.vk).toBe(0x41)
    expect(down.scan).toBe(0x41 + 0x100)
    expect(down.unicodeChar).toBe(0x41)
  })

  it('builds CJK chars via the Unicode path with vk=0, scan=0', () => {
    // 请 = U+8BF7, 继 = U+7EE7, 续 = U+7EED
    for (const ch of '请继续') {
      const records = buildCharKeyRecords(ch.charCodeAt(0), resolver)
      expect(records).toHaveLength(2)
      const [down, up] = records
      expect(down.vk).toBe(0)
      expect(down.scan).toBe(0)
      expect(down.unicodeChar).toBe(ch.charCodeAt(0))
      expect(up.vk).toBe(0)
      expect(up.unicodeChar).toBe(ch.charCodeAt(0))
    }
  })

  it('maps \\r and \\n to VK_RETURN with UnicodeChar=\\r', () => {
    for (const code of [0x0d, 0x0a]) {
      const records = buildCharKeyRecords(code, resolver)
      expect(records[0].vk).toBe(VK_RETURN)
      expect(records[0].unicodeChar).toBe(0x0d)
      expect(records[0].scan).toBe(VK_RETURN + 0x100)
    }
  })
})

describe('buildEnterKeyRecords', () => {
  it('produces a VK_RETURN down+up pair', () => {
    const records = buildEnterKeyRecords(resolver)
    expect(records).toHaveLength(2)
    expect(records[0].vk).toBe(VK_RETURN)
    expect(records[0].keyDown).toBe(true)
    expect(records[1].keyDown).toBe(false)
  })
})

describe('buildTextKeyRecords for 请继续 with trailing Enter', () => {
  it('emits 2 records per char plus a trailing Enter pair', () => {
    const text = '请继续'
    const records = buildTextKeyRecords(text, true, resolver)
    // 3 chars * 2 (down/up) + 2 (enter down/up) = 8
    expect(records).toHaveLength(8)
    // first six are the CJK chars on the Unicode path
    for (let i = 0; i < 6; i += 1) {
      expect(records[i].vk).toBe(0)
    }
    // last two are the Enter pair
    expect(records[6].vk).toBe(VK_RETURN)
    expect(records[7].vk).toBe(VK_RETURN)
    expect(records[7].keyDown).toBe(false)
  })

  it('omits the trailing Enter when appendEnter is false', () => {
    const records = buildTextKeyRecords('请继续', false, resolver)
    expect(records).toHaveLength(6)
  })

  it('encodes a mixed ASCII + CJK string in order', () => {
    const records = buildTextKeyRecords('Hi请', false, resolver)
    expect(records).toHaveLength(6)
    expect(records[0].vk).toBe('H'.charCodeAt(0))
    expect(records[2].vk).toBe('i'.charCodeAt(0))
    expect(records[4].vk).toBe(0) // 请 CJK
    expect(records[4].unicodeChar).toBe('请'.charCodeAt(0))
  })
})
