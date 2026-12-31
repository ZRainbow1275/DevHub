// source: 0602/03-spec §5.2 / research/04 §3 — INPUT_RECORD key-record construction (no FFI here).
// Pure logic so it can be unit-tested without koffi or a real console.
//
// Char encoding (matches codex-watchdog _build_key_records):
//   '\r'  -> vk=VK_RETURN(0x0D), scan=MapVirtualKeyW(vk,0), UnicodeChar='\r'
//   ASCII -> vk=VkKeyScanW(ch)&0xFF, scan=MapVirtualKeyW(vk,0), UnicodeChar=ch
//   CJK   -> VkKeyScanW returns -1 -> vk=0, scan=0, UnicodeChar=ch  (the Unicode path)

export const VK_RETURN = 0x0d
export const MAPVK_VK_TO_VSC = 0

export interface KeyRecordSpec {
  // The 16-bit virtual-key code (0 for the pure-Unicode/CJK path).
  vk: number
  // The hardware scan code (0 for the pure-Unicode/CJK path).
  scan: number
  // The UTF-16 code unit carried on the record (drives codex's Unicode input path).
  unicodeChar: number
  // True when this record carries a key-down event, false for key-up.
  keyDown: boolean
}

// Win32 FFI hooks. Real implementation binds these to user32; tests inject pure functions.
export interface KeyCodeResolver {
  // VkKeyScanW(ch): low byte = vk, high byte = shift state; returns -1 when no key maps the char.
  vkKeyScan: (charCode: number) => number
  // MapVirtualKeyW(vk, MAPVK_VK_TO_VSC).
  mapVirtualKey: (vk: number, mapType: number) => number
}

// Build the key-down + key-up record pair for a single UTF-16 code unit.
export function buildCharKeyRecords(charCode: number, resolver: KeyCodeResolver): KeyRecordSpec[] {
  if (charCode === 0x0d || charCode === 0x0a) {
    const scan = resolver.mapVirtualKey(VK_RETURN, MAPVK_VK_TO_VSC)
    return [
      { vk: VK_RETURN, scan, unicodeChar: 0x0d, keyDown: true },
      { vk: VK_RETURN, scan, unicodeChar: 0x0d, keyDown: false }
    ]
  }

  const scanResult = resolver.vkKeyScan(charCode)
  if (scanResult < 0) {
    // CJK / Unicode: no VK maps this char; rely on the UnicodeChar path with vk=0, scan=0.
    return [
      { vk: 0, scan: 0, unicodeChar: charCode, keyDown: true },
      { vk: 0, scan: 0, unicodeChar: charCode, keyDown: false }
    ]
  }

  const vk = scanResult & 0xff
  const scan = resolver.mapVirtualKey(vk, MAPVK_VK_TO_VSC)
  return [
    { vk, scan, unicodeChar: charCode, keyDown: true },
    { vk, scan, unicodeChar: charCode, keyDown: false }
  ]
}

// Build the trailing Enter (VK_RETURN) records used to submit injected text.
export function buildEnterKeyRecords(resolver: KeyCodeResolver): KeyRecordSpec[] {
  const scan = resolver.mapVirtualKey(VK_RETURN, MAPVK_VK_TO_VSC)
  return [
    { vk: VK_RETURN, scan, unicodeChar: 0x0d, keyDown: true },
    { vk: VK_RETURN, scan, unicodeChar: 0x0d, keyDown: false }
  ]
}

// Build the full ordered record stream for a string (per-char down+up), optionally appending Enter.
export function buildTextKeyRecords(text: string, appendEnter: boolean, resolver: KeyCodeResolver): KeyRecordSpec[] {
  const records: KeyRecordSpec[] = []
  for (const unit of utf16CodeUnits(text)) {
    records.push(...buildCharKeyRecords(unit, resolver))
  }
  if (appendEnter) records.push(...buildEnterKeyRecords(resolver))
  return records
}

// Iterate UTF-16 code units (not code points) so each WriteConsoleInputW carries one wchar_t.
export function utf16CodeUnits(text: string): number[] {
  const units: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    units.push(text.charCodeAt(i))
  }
  return units
}
