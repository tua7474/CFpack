import pool from '@/lib/db'

// ── ข้อมูลร้านสำหรับบอท LINE กระดาษฝอยไทย CFdesign ─────────────────────────
// ดึงสดจากระบบทุกครั้ง (paper_stock) — แก้ราคาหรือสีในแอป cf แล้วบอทตอบตามทันที
// เงื่อนไขเดียวกับหน้าเว็บ cf-shop: เฉพาะสีที่มีราคาขายปลีก และซ่อนรุ่นที่ไม่ขายบนเว็บ

export const BRAND = 'กระดาษฝอยไทย CFdesign'
export const SLOGAN = 'คุณภาพดี ครบทุกสี มีตลอด'
export const SHOP_URL = (process.env.SHOP_URL || 'https://cf-shop-production.up.railway.app').replace(/\/$/, '')
export const ORDER_URL = `${SHOP_URL}/foy?from=line-foy`

const HIDDEN_MODELS = ['ครีเอท', 'โรมิโอ']
const MODEL_ORDER = ['สีอ่อน', 'ปุยนุ่น', 'พิเศษ B', 'พิเศษ A']
const WIDTH_ORDER = ['2 มิล', '1.5 มิล', '4 มิล', 'ฝอยหยัก']
const order = (list: string[], v: string) => { const i = list.indexOf(v); return i < 0 ? 99 : i }

// ปริมาณหลังตีฟู ต่อ 1 กก. (ข้อมูลจากเจ้าของร้าน)
export const FLUFF: Record<string, string> = {
  '2 มิล': 'ตีฟูได้ประมาณ 6 ลังเบียร์',
  '1.5 มิล': 'ตีฟูได้ประมาณ 8 ลังเบียร์',
  '4 มิล': 'ตีฟูได้ประมาณ 4 ลังเบียร์',
  'ฝอยหยัก': 'ประมาณ 1 ลังเบียร์ แกะห่อใช้ได้เลย ไม่ต้องตีฟู (เส้นหยักย่นเป็นก้อนเล็ก ๆ อยู่แล้ว)',
}

// level: ระดับสต็อกแพ็คโล (บอกลูกค้าแค่ระดับ ไม่บอกตัวเลขจริง) · ห่อเล็ก 30g = null
export type Level = 'ok' | 'low' | 'out'
export type FoyRow = { model: string; width: string; color: string; code: string; price: number; level: Level | null }
export const LEVEL_TEXT: Record<Level, string> = { ok: '🟢 มีของ', low: '🟡 <10 กก.', out: '🔴 รอผลิตประมาณ 2–3 วัน (สั่งได้)' }
const levelOf = (category: string, qty: string | number | null): Level | null =>
  category.includes('30') ? null : Number(qty ?? 0) >= 10 ? 'ok' : Number(qty ?? 0) > 0 ? 'low' : 'out'

export async function loadFoy(): Promise<FoyRow[]> {
  const { rows } = await pool.query<{ model_name: string; category: string; color_code: string; color_name: string; retail_price: string; stock_qty: string }>(
    `SELECT model_name, category, color_code, color_name, retail_price, stock_qty FROM paper_stock WHERE retail_price > 0`)
  return rows
    .filter(r => !HIDDEN_MODELS.includes(r.model_name))
    .map(r => {
      const name = r.color_name.trim(), code = (r.color_code ?? '').trim() || (name.match(/^\d{3}/)?.[0] ?? '')
      return {
        model: r.model_name, width: r.category, code, price: Number(r.retail_price), level: levelOf(r.category, r.stock_qty),
        color: code && !name.startsWith(code) ? `${code} ${name}` : name,
      }
    })
}

// ลูกค้าพิมพ์รหัสสี (เช่น "521 มีไหม") → บอกระดับสต็อกทุกรุ่น/ขนาดเส้นของสีนั้น (แพ็คโล)
export function findCodes(text: string, rows: FoyRow[]) {
  const known = new Set(rows.map(r => r.code).filter(Boolean))
  return [...new Set((text.match(/\d{3}/g) ?? []).filter(c => known.has(c)))].slice(0, 3)
}
export function stockText(codes: string[], rows: FoyRow[]) {
  const blocks = codes.map(code => {
    const list = rows.filter(r => r.code === code && r.level)
      .sort((a, b) => order(MODEL_ORDER, a.model) - order(MODEL_ORDER, b.model) || order(WIDTH_ORDER, a.width) - order(WIDTH_ORDER, b.width))
    if (!list.length) return null
    return `🎨 ${list[0].color}\n${list.map(r => `• ${r.model} ${r.width}: ${LEVEL_TEXT[r.level!]}`).join('\n')}`
  }).filter(Boolean)
  if (!blocks.length) return null
  return `${blocks.join('\n\n')}\n\n🟡 <10 = เหลือไม่ถึง 10 กก. · 🔴 รอผลิต = สั่งได้ ผลิตให้ใหม่ (สั่งเกิน 500 กก. ประมาณ 3–7 วัน)\nกดปุ่มด้านล่างเพื่อสั่งได้เลยค่ะ`
}

const fmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 2 })
const models = (rows: FoyRow[]) => [...new Set(rows.map(r => r.model))].sort((a, b) => order(MODEL_ORDER, a) - order(MODEL_ORDER, b))
const widthsOf = (rows: FoyRow[], m: string) => [...new Set(rows.filter(r => r.model === m).map(r => r.width))].sort((a, b) => order(WIDTH_ORDER, a) - order(WIDTH_ORDER, b))
const unitOf = (w: string) => (w.includes('30') ? 'ห่อ' : 'กก.')

export function priceText(rows: FoyRow[]) {
  const lines = models(rows).map(m => {
    const ws = widthsOf(rows, m).map(w => {
      const p = Math.min(...rows.filter(r => r.model === m && r.width === w).map(r => r.price))
      return `${w} ${fmt(p)}/${unitOf(w)}`
    })
    return `• ${m}: ${ws.join(' · ')}`
  })
  return `💰 ราคากระดาษฝอย CFdesign\n(บาท ยังไม่รวม VAT 7%)\n\n${lines.join('\n')}\n\nดูราคาแต่ละสีและสั่งได้ที่ปุ่มด้านล่างค่ะ`
}

export function colorText(rows: FoyRow[]) {
  const total = new Set(rows.map(r => r.color)).size
  const parts = models(rows).map(m => {
    const cs = [...new Set(rows.filter(r => r.model === m).map(r => r.color))]
    return `🎨 ${m} (${cs.length} สี)\n${cs.join(', ')}`
  })
  return `${SLOGAN} 🌈\nมีทั้งหมด ${total} สีค่ะ\n\n${parts.join('\n\n')}\n\nอยากรู้ว่าสีไหนมีของ พิมพ์รหัสสีมาได้เลย เช่น "521 มีไหม"\nดูตัวอย่างสีจริงและเลือกสั่งได้ที่ปุ่มด้านล่างค่ะ`
}

export function widthText(rows: FoyRow[]) {
  const ws = [...new Set(rows.map(r => r.width))].filter(w => FLUFF[w]).sort((a, b) => order(WIDTH_ORDER, a) - order(WIDTH_ORDER, b))
  return `✂️ ขนาดเส้นและความฟู (ต่อ 1 กก.)\n\n${ws.map(w => `• ${w}: ${FLUFF[w]}`).join('\n')}\n\nผลิตจากกระดาษใหม่ ไม่มีกลิ่นหมึก เส้นเท่ากันทุกเส้น ไม่บาดมือค่ะ`
}

export const SHIPPING_TEXT =
  `🚚 ค่าส่งกระดาษฝอย\n\n• แพ็คโล: ค่าส่ง 100 บาท ครบ 10 กก. ส่งฟรี\n• ห่อเล็ก 30g: ค่าส่ง 50 บาท ครบ 30 ห่อ ส่งฟรี\n\nส่งจากโกดังพุทธมณฑลสาย 4 ด้วยขนส่งเอกชน ทั่วประเทศ\nราคาสินค้าและค่าส่งยังไม่รวม VAT 7% (ระบบคิดรวมที่ตะกร้า)`

export const HOWTO_TEXT =
  `🛒 วิธีสั่งซื้อ 3 ขั้นตอน\n\n1. กดปุ่ม "เลือกสี / สั่งซื้อ" เลือกรุ่น ขนาดเส้น สี และจำนวน\n2. กรอกที่อยู่ แล้วสแกนจ่าย QR พร้อมเพย์ บจก. ซีเอฟ แพ็ค\n3. แนบสลิป ร้านตรวจแล้วแพ็คส่งให้ ติดตามสถานะได้จากลิงก์ในหน้าออเดอร์ค่ะ\n\nต้องการใบกำกับภาษีเต็มรูป ติ๊กเลือกได้ตอนกรอกที่อยู่ค่ะ`

export function welcomeText(rows: FoyRow[]) {
  const total = new Set(rows.map(r => r.color)).size
  const widths = new Set(rows.map(r => r.width).filter(w => FLUFF[w])).size
  return `สวัสดีค่ะ 🎀 ยินดีต้อนรับสู่ ${BRAND}\n"${SLOGAN}"\n\n🤖 CF ผู้ช่วยอัตโนมัติ ตอบได้ 24 ชม.\n🎨 ${total} สี | ✂️ ${widths} ขนาดเส้น | 📦 ครบ 10 กก. ส่งฟรี\n\nกดปุ่มด้านล่าง หรือพิมพ์ถามได้เลยค่ะ\nอยากคุยกับแอดมิน พิมพ์ "คุยกับพนักงาน" ได้ตลอดค่ะ\n\n✅ บัญชีทางการ รับชำระผ่าน QR พร้อมเพย์ บจก. ซีเอฟ แพ็ค (บริษัทผู้ดำเนินการ) เท่านั้น ไม่มีให้โอนเข้าบัญชีบุคคล`
}

// ข้อมูลทั้งหมดสำหรับ AI (ห้ามตอบนอกข้อมูลนี้)
export function knowledge(rows: FoyRow[]) {
  return [
    `แบรนด์: ${BRAND} สโลแกน "${SLOGAN}" ดำเนินการโดย บจก. ซีเอฟ แพ็ค (CF PACK Co., Ltd.)`,
    priceText(rows), colorText(rows), widthText(rows), SHIPPING_TEXT, HOWTO_TEXT,
    `ลิงก์เลือกสีและสั่งซื้อ: ${ORDER_URL}`,
    'ชำระเงินผ่าน QR พร้อมเพย์ บจก. ซีเอฟ แพ็ค เท่านั้น ไม่มีให้โอนเข้าบัญชีบุคคล',
  ].join('\n\n')
}
