import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAdmin, getStaffRole, setAdminCookie, clearAdminCookie, clearManagerCookie } from '@/lib/auth'

// GET    → { admin, role }   สิทธิ์ของเครื่องนี้
// POST   { code }           → ยืนยันรหัส OTP 6 หลัก (ได้จากการพิมพ์ "รหัส" ในแชท 1:1 กับบอท) → ได้คุกกี้แอดมิน 30 วัน
// DELETE                    → ออกจากระบบ (ลบบัตรผ่านทั้งแอดมินและผู้จัดการ)
export async function GET(req: NextRequest) {
  const role = await getStaffRole(req)
  // แอดมิน: ส่งข้อมูลผู้ใช้กลับไปด้วย ให้หน้าเดิมของแอปคืนสิทธิ์แอดมินในเบราว์เซอร์ได้ (กรณีถูกลิงก์สาขาเขียนทับ)
  let session = null
  if (role === 'admin') {
    const phone = await getAdmin(req)
    const { rows } = await pool.query(
      `SELECT bp.branch_id, b.name AS branch_name, bp.phone FROM branch_phones bp JOIN branches b ON b.id = bp.branch_id
        WHERE bp.phone=$1 AND bp.is_admin=true LIMIT 1`, [phone])
    if (rows[0]) session = { ...rows[0], is_admin: true, is_manager: false, allowed_pages: [] }
  }
  return NextResponse.json({ admin: role === 'admin', role, session })
}

export async function POST(req: NextRequest) {
  try {
    const { code } = await req.json().catch(() => ({ code: '' }))
    const c = String(code ?? '').replace(/\D/g, '')
    // จำกัดการเดารหัส: เครื่อง/เครือข่ายเดียวกัน ผิดได้ 5 ครั้งใน 5 นาที
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
    const key = 'ip:' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16)
    await pool.query(`CREATE TABLE IF NOT EXISTS branch_otp_fails (id SERIAL PRIMARY KEY, phone TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`)
    const { rows: f } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM branch_otp_fails WHERE phone=$1 AND created_at > NOW() - INTERVAL '5 minutes'`, [key])
    if (f[0].n >= 5) return NextResponse.json({ ok: false, error: 'ใส่รหัสผิดหลายครั้ง รอ 5 นาทีแล้วลองใหม่' }, { status: 429 })
    if (c.length !== 6) return NextResponse.json({ ok: false, error: 'กรุณาใส่รหัส 6 หลัก' }, { status: 400 })

    const { rows } = await pool.query(
      `SELECT o.id, bp.id AS pid, bp.phone, bp.branch_id, b.name AS branch_name
         FROM branch_otps o
         JOIN branch_phones bp ON o.phone = 'pid:' || bp.id
         JOIN branches b ON b.id = bp.branch_id
        WHERE o.code=$1 AND o.used=false AND o.expires_at > NOW() AND bp.is_admin=true AND bp.line_user_id IS NOT NULL
        ORDER BY o.created_at DESC LIMIT 1`, [c])
    if (!rows[0]) {
      await pool.query(`INSERT INTO branch_otp_fails (phone) VALUES ($1)`, [key])
      return NextResponse.json({ ok: false, error: 'รหัสไม่ถูกต้องหรือหมดอายุ (รหัสใช้ได้ 5 นาที)' }, { status: 400 })
    }
    await pool.query(`UPDATE branch_otps SET used=true WHERE id=$1`, [rows[0].id])
    const r = rows[0]
    // ข้อมูลสำหรับหน้าเดิมของแอป (หน้าเหล่านี้อ่านสิทธิ์จาก branch_session ในเครื่อง)
    const res = NextResponse.json({ ok: true, session: {
      branch_id: r.branch_id, branch_name: r.branch_name, phone: r.phone, is_admin: true, is_manager: false, allowed_pages: [],
    } })
    setAdminCookie(res, r.phone)
    clearManagerCookie(res)
    return res
  } catch (e) {
    console.error(e)
    return NextResponse.json({ ok: false, error: 'เข้าสู่ระบบไม่สำเร็จ ลองใหม่อีกครั้ง' }, { status: 500 })
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true })
  clearAdminCookie(res)
  clearManagerCookie(res)
  return res
}

