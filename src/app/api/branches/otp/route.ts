import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import pool from '@/lib/db'
import { setAdminCookie } from '@/lib/auth'

const LINE_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN!

async function pushLine(lineUserId: string, text: string) {
  await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LINE_TOKEN}` },
    body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text }] }),
  })
}

// POST { action: 'send', phone } → send OTP via LINE
// POST { action: 'verify', phone, code } → verify OTP (ถ้าถูกต้อง จะได้คุกกี้ผู้ดูแลด้วย)
// purpose: 'admin_login' = ใช้ข้อความ OTP สำหรับเข้าสู่ระบบผู้ดูแล
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()

    // ── SEND OTP ──────────────────────────────────────────────────────────────
    if (body.action === 'send') {
      const clean = String(body.phone ?? '').replace(/\D/g, '')
      if (!clean) return NextResponse.json({ error: 'phone required' }, { status: 400 })

      // Check phone is registered as admin
      const { rows: ph } = await pool.query(
        `SELECT bp.line_user_id FROM branch_phones bp
         WHERE bp.phone=$1 AND bp.is_admin=true`, [clean]
      )
      if (!ph[0]) return NextResponse.json({ error: 'not_admin' }, { status: 403 })

      // Invalidate old OTPs
      await pool.query(`UPDATE branch_otps SET used=true WHERE phone=$1 AND used=false`, [clean])

      // Generate 6-digit OTP
      const code = String(crypto.randomInt(100000, 1000000))
      const expires = new Date(Date.now() + 5 * 60 * 1000) // 5 minutes
      await pool.query(
        `INSERT INTO branch_otps (phone, code, expires_at) VALUES ($1,$2,$3)`,
        [clean, code, expires]
      )

      const lineUserId = ph[0].line_user_id
      if (lineUserId) {
        const what = body.purpose === 'admin_login' ? 'เข้าสู่ระบบผู้ดูแล' : 'ยืนยันชำระเงิน'
        await pushLine(lineUserId, `🔐 รหัส OTP สำหรับ${what}:\n\n${code}\n\nรหัสนี้ใช้ได้ 5 นาที อย่าแจ้งรหัสนี้แก่ผู้อื่น`)
        return NextResponse.json({ ok: true, sent_via: 'line' })
      } else {
        // LINE not linked yet — tell admin to register
        return NextResponse.json({ ok: false, error: 'line_not_linked' })
      }
    }

    // ── VERIFY OTP ────────────────────────────────────────────────────────────
    if (body.action === 'verify') {
      const clean = String(body.phone ?? '').replace(/\D/g, '')
      const code  = String(body.code ?? '').trim()
      if (!clean || !code) return NextResponse.json({ error: 'phone and code required' }, { status: 400 })

      await pool.query(`CREATE TABLE IF NOT EXISTS branch_otp_fails (id SERIAL PRIMARY KEY, phone TEXT, created_at TIMESTAMPTZ DEFAULT NOW())`)
      const { rows: fails } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM branch_otp_fails WHERE phone=$1 AND created_at > NOW() - INTERVAL '5 minutes'`, [clean])
      if (fails[0].n >= 5) return NextResponse.json({ valid: false, error: 'too_many_attempts' }, { status: 429 })

      const { rows } = await pool.query(
        `SELECT id FROM branch_otps
         WHERE phone=$1 AND code=$2 AND used=false AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1`,
        [clean, code]
      )
      if (!rows[0]) {
        await pool.query(`INSERT INTO branch_otp_fails (phone) VALUES ($1)`, [clean])
        return NextResponse.json({ valid: false })
      }

      await pool.query(`UPDATE branch_otps SET used=true WHERE id=$1`, [rows[0].id])
      const res = NextResponse.json({ valid: true })
      // OTP ส่งได้เฉพาะเบอร์แอดมิน จึงให้คุกกี้ผู้ดูแลได้ (เช็กซ้ำว่ายังเป็นแอดมิน)
      const { rows: adm } = await pool.query(`SELECT 1 FROM branch_phones WHERE phone=$1 AND is_admin=true`, [clean])
      if (adm[0]) setAdminCookie(res, clean)
      return res
    }

    return NextResponse.json({ error: 'unknown action' }, { status: 400 })
  } catch (err) {
    console.error(err)
    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
