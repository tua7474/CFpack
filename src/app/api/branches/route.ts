import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAdmin, guard } from '@/lib/auth'

// ── Ensure tables ─────────────────────────────────────────────────────────────

export async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS branches (
      id         SERIAL PRIMARY KEY,
      name       VARCHAR(100) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `)
  await pool.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS color_group VARCHAR(20)`)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS branch_phones (
      id           SERIAL PRIMARY KEY,
      branch_id    INT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      phone        VARCHAR(20) NOT NULL,
      is_admin     BOOLEAN NOT NULL DEFAULT FALSE,
      line_user_id VARCHAR(100),
      UNIQUE(phone)
    )
  `)
  await pool.query(`ALTER TABLE branch_phones ADD COLUMN IF NOT EXISTS is_manager BOOLEAN NOT NULL DEFAULT FALSE`)
  await pool.query(`ALTER TABLE branch_phones ADD COLUMN IF NOT EXISTS allowed_pages TEXT[] NOT NULL DEFAULT '{}'`)
  await pool.query(`ALTER TABLE branch_phones ADD COLUMN IF NOT EXISTS line_user_id VARCHAR(100)`)
  await pool.query(`ALTER TABLE branch_phones ALTER COLUMN phone TYPE VARCHAR(50)`).catch(() => {})
  await pool.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS line_group_id VARCHAR(100)`)
  await pool.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS map_url TEXT`)
  await pool.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS lat DECIMAL(9,6)`)
  await pool.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS lng DECIMAL(9,6)`)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS branch_otps (
      id         SERIAL PRIMARY KEY,
      phone      VARCHAR(20) NOT NULL,
      code       VARCHAR(6)  NOT NULL,
      expires_at TIMESTAMP   NOT NULL,
      used       BOOLEAN     NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP   NOT NULL DEFAULT NOW()
    )
  `)
  await pool.query(`
    ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS branch_id INT REFERENCES branches(id)
  `)
  // (seed removed)
}

// ── GET — list all branches with phone numbers + pending count ────────────────

export async function GET(req: NextRequest) {
  try {
    await ensureTables()
    // รหัสล็อกอินและ LINE ID ส่งให้เฉพาะแอดมินที่ล็อกอิน OTP แล้ว (หน้าใบจองใช้แค่ชื่อ สี และแผนที่)
    const isAdmin = !!(await getAdmin(req))
    const { rows: branches } = await pool.query(`SELECT id, name, color_group, map_url, lat::float, lng::float, created_at FROM branches ORDER BY name`)
    const { rows: phones }   = await pool.query(`SELECT id, branch_id, phone, is_admin, is_manager, allowed_pages, line_user_id FROM branch_phones ORDER BY branch_id, id`)
    const { rows: counts }   = await pool.query(`
      SELECT branch_id, COUNT(*)::int AS pending_count
      FROM booking_orders
      WHERE branch_id IS NOT NULL AND payment_status != 'paid'
      GROUP BY branch_id
    `)
    const countMap = Object.fromEntries(counts.map(r => [r.branch_id, r.pending_count]))

    const result = branches.map(b => ({
      ...b,
      phones: isAdmin ? phones.filter(p => p.branch_id === b.id) : [],
      pending_count: countMap[b.id] ?? 0,
    }))
    return NextResponse.json(result)
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

// ── POST — create branch ──────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  // แก้ข้อมูลสาขาและรหัสล็อกอิน: แอดมินเท่านั้น
  const denied = await guard(req, 'admin'); if (denied) return denied
  try {
    await ensureTables()
    const { name, color_group } = await req.json()
    if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 })
    const { rows } = await pool.query(
      `INSERT INTO branches (name, color_group) VALUES ($1, $2) RETURNING *`,
      [name, color_group ?? null]
    )
    return NextResponse.json(rows[0], { status: 201 })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

// ── PATCH — update branch name / add phone / remove phone ─────────────────────

export async function PATCH(req: NextRequest) {
  // แก้ข้อมูลสาขาและรหัสล็อกอิน: แอดมินเท่านั้น
  const denied = await guard(req, 'admin'); if (denied) return denied
  try {
    const body = await req.json()

    // Add code to branch
    if (body.action === 'add_phone') {
      const { branch_id, is_admin, is_manager, allowed_pages } = body
      const code = String(body.code ?? body.phone ?? '').trim()
      if (!code) return NextResponse.json({ error: 'code required' }, { status: 400 })
      const { rows } = await pool.query(
        `INSERT INTO branch_phones (branch_id, phone, is_admin, is_manager, allowed_pages)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (phone) DO UPDATE SET branch_id=$1, is_admin=$3, is_manager=$4, allowed_pages=$5
         RETURNING *`,
        [branch_id, code, is_admin ?? false, is_manager ?? false, allowed_pages ?? []]
      )
      return NextResponse.json(rows[0])
    }

    // Remove code
    if (body.action === 'remove_phone') {
      await pool.query(`DELETE FROM branch_phones WHERE id=$1`, [body.phone_id])
      return NextResponse.json({ ok: true })
    }

    // Update LINE user ID
    if (body.action === 'update_line_id') {
      const lineId = body.line_user_id ? String(body.line_user_id).trim() : null
      await pool.query(`UPDATE branch_phones SET line_user_id=$1 WHERE id=$2`, [lineId || null, body.phone_id])
      return NextResponse.json({ ok: true })
    }

    // Update map URL
    if (body.action === 'update_map_url') {
      await pool.query(`UPDATE branches SET map_url=$1 WHERE id=$2`, [body.map_url ?? null, body.id])
      return NextResponse.json({ ok: true })
    }

    // Update lat/lng
    if (body.action === 'update_coords') {
      const lat = body.lat != null ? parseFloat(body.lat) : null
      const lng = body.lng != null ? parseFloat(body.lng) : null
      await pool.query(`UPDATE branches SET lat=$1, lng=$2 WHERE id=$3`, [
        lat != null && !isNaN(lat) ? lat : null,
        lng != null && !isNaN(lng) ? lng : null,
        body.id,
      ])
      return NextResponse.json({ ok: true })
    }

    // Update branch name
    const { id, name } = body
    await pool.query(`UPDATE branches SET name=$1 WHERE id=$2`, [name, id])
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}

// ── DELETE — delete branch ────────────────────────────────────────────────────

export async function DELETE(req: NextRequest) {
  // แก้ข้อมูลสาขาและรหัสล็อกอิน: แอดมินเท่านั้น
  const denied = await guard(req, 'admin'); if (denied) return denied
  try {
    const { id } = await req.json()
    await pool.query(`DELETE FROM booking_orders WHERE branch_id=$1`, [id])
    await pool.query(`DELETE FROM branches WHERE id=$1`, [id])
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
