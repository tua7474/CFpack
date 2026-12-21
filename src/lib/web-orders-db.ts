import pool from '@/lib/db'

// ตารางออเดอร์จากเว็บไซต์ (ใช้ร่วมกับแอป cf — โครงสร้างต้องตรงกันทั้งสองโปรเจกต์)
// status: awaiting_quote = รอใบเสนอราคา (ยังไม่แสดง QR, ไม่หมดอายุ), awaiting_payment = รอจ่าย, slip_uploaded = รอตรวจสลิป, paid = จ่ายแล้ว (ตัดสต็อกแล้ว),
//         packed = แพ็คแล้ว, shipped = ส่งแล้ว, rejected = สลิปไม่ถูกต้อง (ลูกค้าแนบใหม่ได้), cancelled = ยกเลิก
let ready: Promise<void> | null = null
export function ensureOrderTables() {
  if (!ready) ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS web_orders (
      id SERIAL PRIMARY KEY,
      order_no TEXT UNIQUE NOT NULL,
      token TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_payment',
      name TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, note TEXT,
      want_tax_invoice BOOLEAN NOT NULL DEFAULT false,
      tax_name TEXT, tax_id TEXT, tax_branch TEXT, tax_address TEXT,
      source TEXT,
      subtotal NUMERIC(12,2) NOT NULL, ship_total NUMERIC(12,2) NOT NULL, vat NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL,
      shipping JSONB NOT NULL DEFAULT '[]',
      courier TEXT, tracking TEXT, staff_note TEXT, reject_reason TEXT,
      stock_deducted BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
      slip_at TIMESTAMPTZ, paid_at TIMESTAMPTZ, packed_at TIMESTAMPTZ, shipped_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ
    )`)
    await pool.query(`CREATE TABLE IF NOT EXISTS web_order_items (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL REFERENCES web_orders(id) ON DELETE CASCADE,
      item_key TEXT NOT NULL, title TEXT NOT NULL,
      qty NUMERIC(12,2) NOT NULL, unit TEXT NOT NULL, unit_price NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL,
      ship_group TEXT NOT NULL
    )`)
    await pool.query(`CREATE TABLE IF NOT EXISTS web_order_slips (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL REFERENCES web_orders(id) ON DELETE CASCADE,
      mime TEXT NOT NULL, data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    // ── ขอใบเสนอราคา + เอกสาร PDF จาก FlowAccount (แอดมินอัปโหลดเอง) ──
    await pool.query(`ALTER TABLE web_orders
      ADD COLUMN IF NOT EXISTS want_quote BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS quote_no TEXT,
      ADD COLUMN IF NOT EXISTS invoice_no TEXT,
      ADD COLUMN IF NOT EXISTS quote_at TIMESTAMPTZ`)
    await pool.query(`CREATE TABLE IF NOT EXISTS web_order_docs (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL REFERENCES web_orders(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('quote','invoice')),
      filename TEXT NOT NULL, data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (order_id, kind)
    )`)
    await pool.query(`CREATE INDEX IF NOT EXISTS web_orders_status ON web_orders (status, created_at DESC)`)
    await pool.query(`CREATE INDEX IF NOT EXISTS web_order_items_order ON web_order_items (order_id)`)
    await pool.query(`CREATE INDEX IF NOT EXISTS web_order_slips_order ON web_order_slips (order_id)`)
  })().catch(e => { ready = null; throw e })
  return ready
}

// ออเดอร์ที่ไม่จ่ายภายในเวลา ยกเลิกอัตโนมัติ (ยังไม่ได้ตัดสต็อก จึงไม่ต้องคืน)
export async function expireOldOrders() {
  await pool.query(`UPDATE web_orders SET status='cancelled', cancelled_at=NOW(), staff_note=COALESCE(staff_note,'') || 'หมดเวลาชำระเงิน'
                     WHERE status IN ('awaiting_payment','rejected') AND expires_at < NOW()`)
}
