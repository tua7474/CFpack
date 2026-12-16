import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { ensureTables } from '../route'
import { setManagerCookie, clearManagerCookie } from '@/lib/auth'

// POST { code } → { branch_id, branch_name, phone, is_admin } | 404
export async function POST(req: NextRequest) {
  try {
    await ensureTables()
    const body = await req.json()
    const raw = body.code ?? body.phone
    if (!raw) return NextResponse.json({ error: 'code required' }, { status: 400 })

    const code = String(raw).trim()

    // กันเดารหัส: เครื่อง/เครือข่ายเดียวกัน ใส่รหัสผิดได้ 10 ครั้งใน 10 นาที เกินนั้นล็อกชั่วคราว (ใส่ถูกไม่นับ)
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
    const failKey = 'login:' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16)
    await pool.query(`CREATE TABLE IF NOT EXISTS branch_otp_fails (id SERIAL PRIMARY KEY, phone TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`)
    const { rows: fails } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM branch_otp_fails WHERE phone=$1 AND created_at > NOW() - INTERVAL '10 minutes'`, [failKey])
    if (fails[0].n >= 10) {
      return NextResponse.json({ error: 'ใส่รหัสผิดหลายครั้ง กรุณารอ 10 นาทีแล้วลองใหม่' }, { status: 429 })
    }
    const { rows } = await pool.query(
      `SELECT bp.id, bp.branch_id, bp.phone, bp.is_admin, bp.is_manager, bp.allowed_pages, bp.line_user_id,
              b.name AS branch_name
       FROM branch_phones bp
       JOIN branches b ON b.id = bp.branch_id
       WHERE LOWER(bp.phone) = LOWER($1)`,
      [code]
    )
    if (!rows[0]) {
      await pool.query(`INSERT INTO branch_otp_fails (phone) VALUES ($1)`, [failKey])
      return NextResponse.json({ error: 'not_found' }, { status: 404 })
    }
    // แอดมินเข้าด้วยรหัสอย่างเดียวไม่ได้แล้ว ต้องใช้ OTP ทาง LINE ที่หน้า /admin-login
    if (rows[0].is_admin) {
      return NextResponse.json({ error: 'แอดมินกรุณาเข้าสู่ระบบด้วย OTP ที่หน้า /admin-login', admin_login: true }, { status: 403 })
    }

    const res = NextResponse.json({
      branch_id:    rows[0].branch_id,
      branch_name:  rows[0].branch_name,
      phone:        rows[0].phone,
      is_admin:     rows[0].is_admin,
      is_manager:   rows[0].is_manager,
      allowed_pages: rows[0].allowed_pages ?? [],
      line_user_id: rows[0].line_user_id,
    })
    // ผู้จัดการได้บัตรผ่าน (ใช้เปิดหน้า ใบPO / PO / ราคาขายปลีก / ซัพพลายเออร์) — สาขาไม่ได้
    if (rows[0].is_manager) setManagerCookie(res, rows[0].id)
    else clearManagerCookie(res)
    return res
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
