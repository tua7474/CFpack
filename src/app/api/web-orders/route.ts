import { NextRequest, NextResponse } from 'next/server'
import type { PoolClient } from 'pg'
import pool from '@/lib/db'
import { getAdmin, UNAUTHORIZED } from '@/lib/auth'
import { ensureOrderTables, expireOldOrders } from '@/lib/web-orders-db'

// ── ออเดอร์จากเว็บไซต์ (เฉพาะผู้ดูแลที่ล็อกอินด้วย OTP) ─────────────────────
const GROUPS: Record<string, string[]> = {
  quote: ['awaiting_quote'],
  todo: ['slip_uploaded'],
  work: ['paid', 'packed'],
  waiting: ['awaiting_payment', 'rejected'],
  done: ['shipped'],
  cancelled: ['cancelled'],
}

export async function GET(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  await ensureOrderTables()
  await expireOldOrders()
  const g = req.nextUrl.searchParams.get('group') ?? 'todo'
  const id = Number(req.nextUrl.searchParams.get('id') ?? 0)
  const { rows: orders } = id
    ? await pool.query(`SELECT * FROM web_orders WHERE id=$1`, [id])
    : await pool.query(`SELECT * FROM web_orders WHERE status = ANY($1) ORDER BY created_at DESC LIMIT 200`, [GROUPS[g] ?? GROUPS.todo])
  const ids = orders.map(o => o.id)
  const [{ rows: items }, { rows: slips }, { rows: counts }, { rows: docs }] = await Promise.all([
    pool.query(`SELECT order_id, item_key, title, qty::float, unit, unit_price::float, total::float, ship_group FROM web_order_items WHERE order_id = ANY($1) ORDER BY id`, [ids]),
    pool.query(`SELECT id, order_id, created_at FROM web_order_slips WHERE order_id = ANY($1) ORDER BY id`, [ids]),
    pool.query(`SELECT status, COUNT(*)::int AS n FROM web_orders GROUP BY status`),
    pool.query(`SELECT order_id, kind, filename, created_at FROM web_order_docs WHERE order_id = ANY($1)`, [ids]),
  ])
  const c = Object.fromEntries(counts.map(r => [r.status, r.n]))
  const groupCounts = Object.fromEntries(Object.entries(GROUPS).map(([k, st]) => [k, st.reduce((s, x) => s + (c[x] ?? 0), 0)]))
  return NextResponse.json({
    orders: orders.map(o => ({ ...o, items: items.filter(i => i.order_id === o.id), slips: slips.filter(s => s.order_id === o.id),
      docs: docs.filter(d => d.order_id === o.id).map(d => ({ kind: d.kind, filename: d.filename, created_at: d.created_at })) })),
    counts: groupCounts,
  })
}

// ── ตัด/คืนสต็อกโกดัง ─────────────────────────────────────────────────────────
async function moveStock(client: PoolClient, orderId: number, orderNo: string, dir: -1 | 1) {
  const { rows: items } = await client.query(`SELECT item_key, qty::float AS qty FROM web_order_items WHERE order_id=$1`, [orderId])
  const models = new Set<string>()
  for (const it of items) {
    const [type, idS, kind] = String(it.item_key).split(':')
    const id = Number(idS)
    if (type === 'p') {
      // ชุด (เช่น กระบอก+ฝา) ตัดสต็อกชิ้นส่วนแต่ละชิ้น ถ้าไม่ได้ตั้งชิ้นส่วนไว้ ตัดตัวสินค้าเอง
      const { rows: comps } = kind === 'ชุด'
        ? await client.query(`SELECT component_product_id AS pid, qty::float AS q FROM retail_set_items WHERE set_product_id=$1`, [id])
        : { rows: [] as { pid: number; q: number }[] }
      const targets = comps.length ? comps.map(c => ({ pid: c.pid, qty: c.q * it.qty })) : [{ pid: id, qty: it.qty }]
      for (const t of targets) {
        await client.query(`UPDATE products_catalog SET quantity = COALESCE(quantity,0) + $1, updated_at = NOW() WHERE id=$2`, [dir * t.qty, t.pid])
        await client.query(`INSERT INTO catalog_stock_log (product_id, action, qty) VALUES ($1,$2,$3)`, [t.pid, dir < 0 ? 'book' : 'add', t.qty])
      }
    } else if (type === 'f') {
      const { rows } = await client.query(`UPDATE paper_stock SET stock_qty = stock_qty + $1 WHERE id=$2 RETURNING model_name`, [dir * it.qty, id])
      await client.query(`INSERT INTO paper_stock_log (paper_stock_id, action, qty, branch_name) VALUES ($1,$2,$3,$4)`,
        [id, dir < 0 ? 'book' : 'add', it.qty, `${dir < 0 ? 'เว็บไซต์' : 'คืนจากเว็บไซต์'} ${orderNo}`])
      if (rows[0]) models.add(rows[0].model_name)
    }
  }
  // ยอดรวมฝอยในหน้าสต็อก (เหมือนหน้าสต็อคฝอย)
  for (const m of models) {
    await client.query(`UPDATE products_catalog SET quantity = (SELECT COALESCE(SUM(stock_qty),0) FROM paper_stock WHERE model_name=$1), updated_at = NOW()
                        WHERE group_name='กระดาษฝอย' AND product_name=$1`, [m])
  }
}

// PATCH { id, action: paid|reject|packed|shipped|cancel|note|docno, reason?, courier?, tracking?, note? }
export async function PATCH(req: NextRequest) {
  const admin = await getAdmin(req)
  if (!admin) return UNAUTHORIZED()
  await ensureOrderTables()
  const b = await req.json()
  const id = Number(b.id)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(`SELECT * FROM web_orders WHERE id=$1 FOR UPDATE`, [id])
    const o = rows[0]
    if (!o) { await client.query('ROLLBACK'); return NextResponse.json({ error: 'ไม่พบออเดอร์' }, { status: 404 }) }
    const bad = (msg: string) => { return NextResponse.json({ error: msg }, { status: 400 }) }
    let res: NextResponse | null = null
    switch (b.action) {
      case 'paid':
        if (o.status !== 'slip_uploaded') { res = bad('ยืนยันได้เฉพาะออเดอร์ที่รอตรวจสลิป'); break }
        if (!o.stock_deducted) await moveStock(client, o.id, o.order_no, -1)
        await client.query(`UPDATE web_orders SET status='paid', paid_at=NOW(), stock_deducted=true WHERE id=$1`, [id])
        break
      case 'reject':
        if (o.status !== 'slip_uploaded') { res = bad('ตีกลับได้เฉพาะออเดอร์ที่รอตรวจสลิป'); break }
        await client.query(`UPDATE web_orders SET status='rejected', reject_reason=$2, expires_at=NOW() + INTERVAL '24 hours' WHERE id=$1`,
          [id, String(b.reason ?? '').slice(0, 200) || null])
        break
      case 'packed':
        if (o.status !== 'paid') { res = bad('ต้องยืนยันการชำระเงินก่อน'); break }
        await client.query(`UPDATE web_orders SET status='packed', packed_at=NOW() WHERE id=$1`, [id])
        break
      case 'shipped': {
        if (!['paid', 'packed'].includes(o.status)) { res = bad('ต้องยืนยันการชำระเงินก่อน'); break }
        const courier = String(b.courier ?? '').trim().slice(0, 60), tracking = String(b.tracking ?? '').trim().slice(0, 60)
        if (!courier || !tracking) { res = bad('กรุณาเลือกขนส่งและใส่เลขพัสดุ'); break }
        await client.query(`UPDATE web_orders SET status='shipped', shipped_at=NOW(), courier=$2, tracking=$3 WHERE id=$1`, [id, courier, tracking])
        break
      }
      case 'cancel':
        if (['shipped', 'cancelled'].includes(o.status)) { res = bad('ยกเลิกออเดอร์นี้ไม่ได้'); break }
        if (o.stock_deducted) await moveStock(client, o.id, o.order_no, 1)
        await client.query(`UPDATE web_orders SET status='cancelled', cancelled_at=NOW(), stock_deducted=false,
                              staff_note = CONCAT_WS(' / ', NULLIF(staff_note,''), $2::text) WHERE id=$1`,
          [id, String(b.reason ?? '').slice(0, 200) || `ยกเลิกโดยแอดมิน ${admin}`])
        break
      case 'docno': // เลขใบเสนอราคา / เลขใบกำกับ-ใบเสร็จ จาก FlowAccount
        await client.query(`UPDATE web_orders SET quote_no=$2, invoice_no=$3 WHERE id=$1`,
          [id, String(b.quote_no ?? '').trim().slice(0, 40) || null, String(b.invoice_no ?? '').trim().slice(0, 40) || null])
        break
      case 'note':
        await client.query(`UPDATE web_orders SET staff_note=$2 WHERE id=$1`, [id, String(b.note ?? '').slice(0, 500) || null])
        break
      default:
        res = bad('คำสั่งไม่ถูกต้อง')
    }
    if (res) { await client.query('ROLLBACK'); return res }
    await client.query('COMMIT')
    return NextResponse.json({ ok: true })
  } catch (e) {
    await client.query('ROLLBACK')
    console.error(e)
    return NextResponse.json({ error: 'บันทึกไม่สำเร็จ' }, { status: 500 })
  } finally { client.release() }
}
