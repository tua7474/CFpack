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

export type FoyRow = { model: string; width: string; color: string; price: number }

export async function loadFoy(): Promise<FoyRow[]> {
  const { rows } = await pool.query<{ model_name: string; category: string; color_code: string; color_name: string; retail_price: string }>(
    `SELECT model_name, category, color_code, color_name, retail_price FROM paper_stock WHERE retail_price > 0`)
  return rows
    .filter(r => !HIDDEN_MODELS.includes(r.model_name))
    .map(r => {
      const name = r.color_name.trim(), code = (r.color_code ?? '').trim()
      return { model: r.model_name, width: r.category, color: code && !name.startsWith(code) ? `${code} ${name}` : name, price: Number(r.retail_price) }
    })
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
  return `${SLOGAN} 🌈\nมีทั้งหมด ${total} สีค่ะ\n\n${parts.join('\n\n')}\n\nดูตัวอย่างสีจริงและเลือกสั่งได้ที่ปุ่มด้านล่างค่ะ`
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
  return `สวัสดีค่ะ 🎀 ยินดีต้อนรับสู่ ${BRAND}\n"${SLOGAN}"\n\n🤖 ผู้ช่วยอัตโนมัติ ตอบได้ 24 ชม.\n🎨 ${total} สี | ✂️ ${widths} ขนาดเส้น | 📦 ครบ 10 กก. ส่งฟรี\n\nกดปุ่มด้านล่าง หรือพิมพ์ถามได้เลยค่ะ\nอยากคุยกับแอดมิน พิมพ์ "คุยกับพนักงาน" ได้ตลอดค่ะ\n\n✅ บัญชีทางการ รับชำระผ่าน QR พร้อมเพย์ บจก. ซีเอฟ แพ็ค (บริษัทผู้ดำเนินการ) เท่านั้น ไม่มีให้โอนเข้าบัญชีบุคคล`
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
