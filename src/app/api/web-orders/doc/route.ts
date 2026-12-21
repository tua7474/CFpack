import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAdmin, UNAUTHORIZED } from '@/lib/auth'
import { ensureOrderTables } from '@/lib/web-orders-db'

// ── เอกสาร PDF ของออเดอร์เว็บ (แอดมินออกใน FlowAccount แล้วอัปโหลดเอง) ──────
// kind: quote = ใบเสนอราคา, invoice = ใบกำกับภาษี/ใบเสร็จ
// อัปโหลดใบเสนอราคาของออเดอร์ที่ "รอใบเสนอราคา" → ลูกค้าเห็น QR และมีเวลาจ่าย 7 วัน
const KINDS = ['quote', 'invoice']
const MAX = 5 * 1024 * 1024

export async function GET(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  const id = Number(req.nextUrl.searchParams.get('id')), kind = req.nextUrl.searchParams.get('kind') ?? ''
  if (!KINDS.includes(kind)) return new NextResponse('not found', { status: 404 })
  await ensureOrderTables()
  const { rows } = await pool.query(`SELECT data FROM web_order_docs WHERE order_id=$1 AND kind=$2`, [id, kind])
  if (!rows[0]) return new NextResponse('not found', { status: 404 })
  return new NextResponse(new Uint8Array(rows[0].data), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  })
}

export async function POST(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  try {
    await ensureOrderTables()
    const form = await req.formData()
    const id = Number(form.get('id')), kind = String(form.get('kind') ?? '')
    const number = String(form.get('number') ?? '').trim().slice(0, 40)
    const f = form.get('file')
    if (!Number.isInteger(id) || !KINDS.includes(kind)) return NextResponse.json({ error: 'ข้อมูลไม่ถูกต้อง' }, { status: 400 })
    if (!(f instanceof File) || !f.size) return NextResponse.json({ error: 'กรุณาเลือกไฟล์ PDF' }, { status: 400 })
    if (f.size > MAX) return NextResponse.json({ error: 'ไฟล์ใหญ่เกิน 5 MB' }, { status: 400 })
    const buf = Buffer.from(await f.arrayBuffer())
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return NextResponse.json({ error: 'รับเฉพาะไฟล์ PDF' }, { status: 400 })

    const { rows } = await pool.query(`SELECT id, status, want_quote FROM web_orders WHERE id=$1`, [id])
    const o = rows[0]
    if (!o) return NextResponse.json({ error: 'ไม่พบออเดอร์' }, { status: 404 })
    if (o.status === 'cancelled') return NextResponse.json({ error: 'ออเดอร์นี้ยกเลิกแล้ว' }, { status: 400 })

    const filename = (f.name || `${kind}.pdf`).slice(0, 120)
    await pool.query(
      `INSERT INTO web_order_docs (order_id, kind, filename, data) VALUES ($1,$2,$3,$4)
       ON CONFLICT (order_id, kind) DO UPDATE SET filename=EXCLUDED.filename, data=EXCLUDED.data, created_at=NOW()`,
      [id, kind, filename, buf])
    if (kind === 'quote') {
      await pool.query(`UPDATE web_orders SET quote_no = COALESCE(NULLIF($2,''), quote_no), quote_at = NOW() WHERE id=$1`, [id, number])
      // ส่งใบเสนอราคาแล้ว → ลูกค้าชำระได้ ภายใน 7 วัน
      if (o.status === 'awaiting_quote' || (o.want_quote && o.status === 'awaiting_payment'))
        await pool.query(`UPDATE web_orders SET status='awaiting_payment', expires_at = NOW() + INTERVAL '7 days' WHERE id=$1`, [id])
    } else {
      await pool.query(`UPDATE web_orders SET invoice_no = COALESCE(NULLIF($2,''), invoice_no) WHERE id=$1`, [id, number])
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[web-orders doc]', e)
    return NextResponse.json({ error: 'อัปโหลดไม่สำเร็จ' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  try {
    await ensureOrderTables()
    const id = Number(req.nextUrl.searchParams.get('id')), kind = req.nextUrl.searchParams.get('kind') ?? ''
    if (!KINDS.includes(kind)) return NextResponse.json({ error: 'ข้อมูลไม่ถูกต้อง' }, { status: 400 })
    await pool.query(`DELETE FROM web_order_docs WHERE order_id=$1 AND kind=$2`, [id, kind])
    // ลบใบเสนอราคาก่อนลูกค้าจ่าย → กลับไปสถานะ "รอใบเสนอราคา" (ซ่อน QR)
    if (kind === 'quote')
      await pool.query(`UPDATE web_orders SET status='awaiting_quote', expires_at = NOW() + INTERVAL '30 days'
                         WHERE id=$1 AND want_quote AND status='awaiting_payment'`, [id])
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[web-orders doc delete]', e)
    return NextResponse.json({ error: 'ลบไม่สำเร็จ' }, { status: 500 })
  }
}
