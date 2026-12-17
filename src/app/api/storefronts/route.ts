import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { guard } from '@/lib/auth'
import { ensureStorefronts, listStorefronts, STOREFRONT_FIELDS } from '@/lib/storefronts'

// ข้อมูลหน้าร้านสำหรับลูกค้า — แอดมินเท่านั้น (ดู/เพิ่ม/แก้/ลบ)

const clean = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max)

export async function GET(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    return NextResponse.json(await listStorefronts())
  } catch (e) {
    console.error('[storefronts GET]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    await ensureStorefronts()
    const b = await req.json().catch(() => ({}))
    const name = clean(b.name, 100)
    if (!name) return NextResponse.json({ error: 'ต้องใส่ชื่อร้าน' }, { status: 400 })
    const { rows } = await pool.query(
      `INSERT INTO storefronts (name, sort_order) VALUES ($1, COALESCE((SELECT MAX(sort_order) FROM storefronts), 0) + 10) RETURNING id`, [name])
    return NextResponse.json({ id: rows[0].id })
  } catch (e) {
    console.error('[storefronts POST]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    await ensureStorefronts()
    const b = await req.json().catch(() => ({}))
    const id = Number(b.id)
    if (!Number.isInteger(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 })
    const sets: string[] = []
    const vals: unknown[] = []
    for (const f of STOREFRONT_FIELDS) {
      if (f in b) { vals.push(clean(b[f], f === 'map_url' || f === 'directions' ? 1000 : 300)); sets.push(`${f}=$${vals.length}`) }
    }
    if ('active' in b) { vals.push(!!b.active); sets.push(`active=$${vals.length}`) }
    if ('sort_order' in b && Number.isFinite(Number(b.sort_order))) { vals.push(Math.round(Number(b.sort_order))); sets.push(`sort_order=$${vals.length}`) }
    if ('name' in b && !clean(b.name)) return NextResponse.json({ error: 'ชื่อร้านห้ามว่าง' }, { status: 400 })
    if (!sets.length) return NextResponse.json({ ok: true })
    vals.push(id)
    await pool.query(`UPDATE storefronts SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${vals.length}`, vals)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[storefronts PATCH]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  try {
    await ensureStorefronts()
    const id = Number(new URL(req.url).searchParams.get('id'))
    if (!Number.isInteger(id)) return NextResponse.json({ error: 'bad id' }, { status: 400 })
    await pool.query(`DELETE FROM storefronts WHERE id=$1`, [id])
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[storefronts DELETE]', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
