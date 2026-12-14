import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'

// ── ระบบล็อกอินผู้ดูแลฝั่งเซิร์ฟเวอร์ ─────────────────────────────────────────
// ได้คุกกี้นี้หลังยืนยันรหัส OTP ที่ส่งทาง LINE เท่านั้น (เบอร์ต้องเป็นแอดมิน)
// คุกกี้ลงลายเซ็น (HMAC) จึงปลอมไม่ได้ และ JavaScript ในหน้าเว็บอ่านไม่ได้ (httpOnly)
const COOKIE = 'cf_admin'
const MAX_AGE = 60 * 60 * 24 * 30 // 30 วัน

function secret() {
  // ตั้ง SESSION_SECRET ใน Railway ได้ ถ้าไม่ตั้ง จะสร้างจาก DATABASE_URL (เป็นความลับอยู่แล้ว)
  return process.env.SESSION_SECRET || crypto.createHash('sha256').update('cf-admin:' + (process.env.DATABASE_URL ?? '')).digest('hex')
}

function sign(payload: string) {
  return crypto.createHmac('sha256', secret()).update(payload).digest('base64url')
}

export function setAdminCookie(res: NextResponse, phone: string) {
  const payload = Buffer.from(JSON.stringify({ p: phone, e: Date.now() + MAX_AGE * 1000 })).toString('base64url')
  res.cookies.set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: MAX_AGE,
  })
}

export function clearAdminCookie(res: NextResponse) {
  res.cookies.set(COOKIE, '', { httpOnly: true, path: '/', maxAge: 0 })
}

function readCookie(req: NextRequest): string | null {
  const v = req.cookies.get(COOKIE)?.value
  if (!v) return null
  const [payload, sig] = v.split('.')
  if (!payload || !sig) return null
  const a = Buffer.from(sig), b = Buffer.from(sign(payload))
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (typeof d.e !== 'number' || d.e < Date.now()) return null
    return String(d.p)
  } catch { return null }
}

// คืนเบอร์แอดมิน ถ้าคุกกี้ถูกต้องและเบอร์นั้นยังเป็นแอดมินอยู่ (ถอดสิทธิ์ในระบบแล้วจะใช้ไม่ได้ทันที)
export async function getAdmin(req: NextRequest): Promise<string | null> {
  const phone = readCookie(req)
  if (!phone) return null
  const { rows } = await pool.query(`SELECT 1 FROM branch_phones WHERE phone=$1 AND is_admin=true LIMIT 1`, [phone])
  return rows[0] ? phone : null
}

export const UNAUTHORIZED = () => NextResponse.json({ error: 'admin_login_required' }, { status: 401 })
