import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

// ── ด่านหน้าแอป: ล็อกหน้าแอดมินและหน้าผู้จัดการ ─────────────────────────────
// ไม่มีบัตรผ่าน → พาไปหน้า /admin-login แล้วกลับมาหน้าเดิมหลังเข้าสู่ระบบ
// หน้าของสาขา (ใบจอง ใบจองฝอย ประวัติใบจอง นับสต็อก) ไม่ผ่านด่านนี้ ใช้ลิงก์จากกลุ่ม LINE ได้เหมือนเดิม
// (ข้อมูลเบื้องหลังเช็กสิทธิ์ซ้ำอีกชั้นใน API ที่ src/lib/auth.ts)

// หน้าที่แอดมินหรือผู้จัดการเข้าได้ (ผู้จัดการใช้ได้ทุกปุ่มเหมือนแอดมิน)
const STAFF_PAGES = ['/restock', '/po', '/retail-prices', '/suppliers']
// หน้าที่แอดมินเท่านั้น
const ADMIN_PAGES = ['/stock', '/history', '/stock-history', '/delivery', '/withdrawal', '/branch-stock', '/branch-foy-stock',
  '/finance', '/foy-line', '/ocha-import', '/branches', '/reviews', '/web-orders', '/foy-bot']

const match = (path: string, list: string[]) => list.some(p => path === p || path.startsWith(p + '/'))

function secret() {
  return process.env.SESSION_SECRET || crypto.createHash('sha256').update('cf-admin:' + (process.env.DATABASE_URL ?? '')).digest('hex')
}
function valid(value: string | undefined, prefix: string): boolean {
  if (!value) return false
  const [payload, sig] = value.split('.')
  if (!payload || !sig) return false
  const expect = crypto.createHmac('sha256', secret()).update(prefix + payload).digest('base64url')
  const a = Buffer.from(sig), b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString())
    return typeof d.e === 'number' && d.e > Date.now()
  } catch { return false }
}

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname
  // ลิงก์ที่บอทส่งเข้ากลุ่ม CFสั่งเข้าโกดัง: เปิดได้เหมือนเดิม (ออก PO ฝั่งโกดัง และดู PO ใบที่ระบุ)
  const q = req.nextUrl.searchParams
  if ((path === '/po' && q.get('wh') === '1') || (path === '/po/detail' && q.get('no'))) return NextResponse.next()

  const needAdmin = path === '/' || match(path, ADMIN_PAGES)
  const needStaff = match(path, STAFF_PAGES)
  if (!needAdmin && !needStaff) return NextResponse.next()

  const isAdmin = valid(req.cookies.get('cf_admin')?.value, '')
  if (isAdmin) return NextResponse.next()
  if (needStaff && valid(req.cookies.get('cf_mgr')?.value, 'mgr:')) return NextResponse.next()

  const url = req.nextUrl.clone()
  url.pathname = '/admin-login'
  url.search = '?next=' + encodeURIComponent(path + req.nextUrl.search)
  return NextResponse.redirect(url)
}

export const config = {
  // ตรวจเฉพาะหน้าเว็บ ไม่ตรวจ API ไฟล์ระบบ และรูป
  matcher: ['/((?!api/|_next/|favicon|.*\\.[a-zA-Z0-9]+$).*)'],
}
