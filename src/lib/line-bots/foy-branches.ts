import { listStorefronts, type Storefront } from '@/lib/storefronts'
import { SHOP_URL } from './foy-data'

// ── สาขา/หน้าร้าน สำหรับบอทกระดาษฝอยไทย ─────────────────────────────────────
// ข้อมูลมาจากตาราง "หน้าร้าน" ในหน้า สาขาและตัวแทน (แอดมินแก้ได้)

export const CATALOG_IMG = `${SHOP_URL}/img/foy-catalog/catalog.jpg`
export const BROCHURE_IMG = `${SHOP_URL}/img/foy-catalog/brochure.jpg`

// สาขาที่ปิดหน้าร้านแล้ว (เคยอยู่ในโบรชัวร์เก่า) → แนะนำให้สั่งกับโกดังสาย 4
export const CLOSED_NAMES = ['หนองแขม', 'อ้อมน้อย', 'นครชัยศรี', 'เอกชัย75', 'เอกชัย 75', 'สาย3', 'สาย 3', 'ไทรม้า', 'DEZPAX', 'ท่าดินแดง1', 'เชียงใหม่']

export const CLOSED_TEXT = 'สาขานั้นปิดหน้าร้านแล้วค่ะ เปลี่ยนเป็นขายออนไลน์แทน 🙏\nสั่งตรงกับโกดังสาย 4 ได้เลยค่ะ กดปุ่ม "เลือกสี / สั่งซื้อ" ด้านล่าง ส่งทั่วประเทศค่ะ'

const squash = (s: string) => s.toLowerCase().replace(/[\s.\-_/]+/g, '')

export async function loadStores(): Promise<Storefront[]> {
  try { return await listStorefronts(true) } catch (e) { console.error('[foy stores]', e); return [] }
}

function keysOf(s: Storefront) {
  return [s.name, ...s.keywords.split(/[,\n]/)].map(k => squash(k.trim())).filter(k => k.length >= 2)
}

// หาร้านที่ลูกค้าพิมพ์ชื่อมา (เลือกคำที่ยาวที่สุดที่ตรง เพื่อแยก "สาย2" กับ "สาย4")
export function findStores(text: string, stores: Storefront[]): Storefront[] {
  const t = squash(text)
  const hits: { s: Storefront; len: number }[] = []
  for (const s of stores) {
    const best = Math.max(0, ...keysOf(s).filter(k => t.includes(k)).map(k => k.length))
    if (best) hits.push({ s, len: best })
  }
  // ตัดคำสั้นที่เป็นส่วนหนึ่งของคำที่ยาวกว่า เช่น "สาย4" ใน "พุทธมณฑลสาย4"
  return hits.sort((a, b) => b.len - a.len).map(h => h.s).slice(0, 3)
}

export const mentionsClosed = (text: string) => CLOSED_NAMES.some(n => squash(text).includes(squash(n)))

const BRANCH_WORDS = ['สาขา', 'หน้าร้าน', 'ร้านอยู่', 'อยู่ที่ไหน', 'อยู่ไหน', 'ที่ตั้ง', 'พิกัด', 'แผนที่', 'เบอร์', 'เปิดกี่โมง', 'ปิดกี่โมง', 'เวลาเปิด', 'เวลาทำการ', 'ที่จอด', 'ไปรับเอง', 'รับเองได้']
export const asksBranch = (text: string) => BRANCH_WORDS.some(w => text.includes(w))

export const asksList = (text: string) => {
  const t = text.trim()
  if (['สาขา', 'หน้าร้าน', 'ร้าน', 'สาขาร้าน'].includes(t)) return true
  return /สาขา|หน้าร้าน|ร้านอยู่|ร้านไหน/.test(t) && /บ้าง|ทั้งหมด|กี่|รายชื่อ|ที่ไหน|ตรงไหน|ใกล้|แถว/.test(t)
}

export function storeCard(s: Storefront) {
  const online = /ออนไลน์/.test(s.hours_weekday)
  const lines = [`📍 CFpack ${s.name}`]
  const contact = [s.phone && `☎️ ${s.phone}`, s.line_id && `LINE: ${s.line_id}`].filter(Boolean).join(' · ')
  if (contact) lines.push(contact)
  if (online) lines.push(`🕘 ${s.hours_weekday}`)
  else if (s.hours_weekday || s.hours_sat || s.hours_sun)
    lines.push(`🕘 จ–ศ ${s.hours_weekday || '-'} · ส ${s.hours_sat || '-'} · อา ${s.hours_sun || '-'}`)
  if (s.parking) lines.push(`🚗 จอดได้: ${s.parking}`)
  if (s.directions) lines.push(`🧭 ${s.directions}`)
  if (s.map_url) lines.push(`🗺️ แผนที่: ${s.map_url}`)
  lines.push(online ? 'มีกระดาษฝอย CFdesign ราคาเดียวกันค่ะ' : 'มีกระดาษฝอย CFdesign ราคาเดียวกันทุกสาขาค่ะ')
  return lines.join('\n')
}

export function listText(stores: Storefront[]) {
  return `📍 CFpack ${stores.length} สาขา ราคาเดียวกันทุกสาขา\n\n${stores.map((s, i) => `${i + 1}. ${s.name}`).join('\n')}\n\nพิมพ์ชื่อสาขาที่สนใจ เช่น "${stores[0]?.name ?? 'สาย4'}" ดูเบอร์ เวลาเปิด–ปิด และแผนที่ได้เลยค่ะ\nหรือสั่งออนไลน์ ส่งทั่วประเทศ กดปุ่ม "เลือกสี / สั่งซื้อ" ค่ะ`
}

// ข้อมูลสาขาแบบย่อ ให้ AI ใช้ตอบคำถามที่ไม่ตรงคำสั่ง (เช่น "ใกล้บางแคมีสาขาไหม")
export function storesKnowledge(stores: Storefront[]) {
  return `หน้าร้าน CFpack (ตัวแทนจำหน่ายกระดาษฝอย CFdesign ราคาเดียวกันทุกสาขา) มี ${stores.length} สาขา:\n` +
    stores.map(s => `- ${s.name}: โทร ${s.phone || '-'} LINE ${s.line_id || '-'} | จ–ศ ${s.hours_weekday || '-'} ส ${s.hours_sat || '-'} อา ${s.hours_sun || '-'} | ${s.directions}${s.map_url ? ` | แผนที่ ${s.map_url}` : ''}`).join('\n') +
    `\nสาขาที่ไม่อยู่ในรายชื่อนี้ (เช่น ${CLOSED_NAMES.slice(0, 3).join(', ')}) ปิดหน้าร้านแล้ว เปลี่ยนเป็นขายออนไลน์ ให้แนะนำสั่งตรงกับโกดังสาย 4 ผ่านปุ่มสั่งซื้อ`
}
