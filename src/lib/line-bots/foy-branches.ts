import pool from '@/lib/db'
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

// ขอรายชื่อสาขาทั้งหมดจริง ๆ (ไม่ใช่ถามหาสาขาใกล้ ๆ)
const LIST_EXACT = ['สาขา', 'หน้าร้าน', 'สาขาทั้งหมด', 'รายชื่อสาขา', 'สาขาร้าน', 'ดูสาขา']
const LIST_PHRASES = ['กี่สาขา', 'สาขาทั้งหมด', 'รายชื่อสาขา', 'สาขาอะไรบ้าง', 'สาขาไหนบ้าง', 'สาขาที่ไหนบ้าง', 'หน้าร้านที่ไหนบ้าง', 'มีสาขาที่ไหน']
export const isListRequest = (text: string) => {
  const t = text.trim()
  if (LIST_EXACT.some(w => squash(t) === squash(w))) return true
  return LIST_PHRASES.some(w => t.includes(w)) && !isNearQuestion(t)
}

// ถามหาสาขาใกล้ที่ตัวเองอยู่ เช่น "อยู่แถวลาดพร้าว 71 มีสาขาใกล้ไหม"
export const isNearQuestion = (text: string) => {
  if (/ค่าส่ง|จัดส่ง|ส่งไป|ส่งถึง|ส่งได้/.test(text)) return false // ถามเรื่องส่งของ ไม่ใช่หาสาขา
  if (/ใกล้|แถว|ย่าน|ละแวก|โซน/.test(text)) return true
  return /^(ผม|หนู|ฉัน|เรา|ดิฉัน|เค้า|เขา)?\s*(อยู่|บ้านอยู่|ทำงานอยู่)/.test(text.trim())
}

const QUESTION_RE = /อะไร|กี่|ไหน|ไหม|มั้ย|ยังไง|อย่างไร|เมื่อไร|หรือเปล่า|รึเปล่า|\?/
// พิมพ์แค่ชื่อสาขา (อาจมีคำว่า สาขา/ค่ะ/ครับ) → ส่งข้อมูลครบ
export function isJustName(text: string) {
  if (QUESTION_RE.test(text)) return false
  const rest = squash(text.replace(/สาขา|หน้าร้าน|ร้าน|cfpack|ค่ะ|คะ|ครับ|คับ|นะ|จ้า|หน่อย|ขอ|ดู|ข้อมูล/gi, ''))
  return rest.length <= 14
}

// ── พิกัด: อ่านจากคอลัมน์ ละติจูด/ลองจิจูด ในตารางสาขาเดิม (อ่านอย่างเดียว ไม่แก้) ──
export type Located = { store: Storefront; km: number }
export async function storeCoords(stores: Storefront[]): Promise<Map<number, { lat: number; lng: number }>> {
  const out = new Map<number, { lat: number; lng: number }>()
  try {
    const { rows } = await pool.query(`SELECT name, lat::float AS lat, lng::float AS lng FROM branches WHERE lat IS NOT NULL AND lng IS NOT NULL`)
    for (const b of rows as { name: string; lat: number; lng: number }[]) {
      const bn = squash(b.name)
      const s = stores.find(st => squash(st.name) === bn || keysOf(st).some(k => k === bn || (k.length >= 3 && bn.includes(k))))
      if (s && !out.has(s.id)) out.set(s.id, { lat: b.lat, lng: b.lng })
    }
  } catch (e) { console.error('[foy coords]', e) }
  return out
}

function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export async function nearestStores(lat: number, lng: number, stores: Storefront[], n = 2): Promise<Located[]> {
  const coords = await storeCoords(stores)
  return stores
    .filter(s => coords.has(s.id) && !/ออนไลน์/.test(s.hours_weekday))
    .map(s => ({ store: s, km: km({ lat, lng }, coords.get(s.id)!) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, n)
}

// ข้อมูลร้านแบบบรรทัดเดียว ให้ AI ใช้ตอบ
export function storeFacts(s: Storefront, dist?: number) {
  return `สาขา ${s.name}${dist !== undefined ? ` (ห่างจากลูกค้าประมาณ ${dist < 1 ? '1' : Math.round(dist)} กม. เส้นตรง)` : ''}: โทร ${s.phone || '-'} | LINE ${s.line_id || '-'} | เปิด จ–ศ ${s.hours_weekday || '-'}, เสาร์ ${s.hours_sat || '-'}, อาทิตย์ ${s.hours_sun || '-'} | ที่จอดรถ ${s.parking || '-'} | ${s.directions || '-'}${s.map_url ? ` | แผนที่ ${s.map_url}` : ''}`
}

// ตอบสาขาใกล้แบบไม่ใช้ AI (ตอนลูกค้าแชร์ตำแหน่ง หรือ AI ล่ม)
export function nearText(list: Located[]) {
  if (!list.length) return 'ขออภัยค่ะ ยังหาสาขาใกล้ไม่ได้ พิมพ์ "สาขา" ดูรายชื่อทั้งหมด หรือสั่งออนไลน์ส่งถึงบ้านได้เลยค่ะ'
  const [a, b] = list
  const d = (x: number) => (x < 1 ? 'ไม่ถึง 1' : String(Math.round(x)))
  let msg = `ใกล้คุณที่สุดคือ ${a.store.name} ประมาณ ${d(a.km)} กม. ค่ะ 📍\n\n${storeCard(a.store)}`
  if (b) msg += `\n\nหรือ ${b.store.name} ประมาณ ${d(b.km)} กม. (พิมพ์ "${b.store.name}" ดูรายละเอียดได้ค่ะ)`
  if (a.km > 15) msg += '\n\nถ้าไกลไป สั่งออนไลน์ส่งถึงบ้านได้เลยค่ะ ครบ 10 กก. ส่งฟรี'
  return msg + '\n(ระยะทางเป็นเส้นตรงโดยประมาณค่ะ)'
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
