import { NextRequest, NextResponse } from 'next/server'
import { setUserBot, verifyBotLink } from '@/lib/line-bots/foy-state'

// ลิงก์ปิด/เปิดบอทจากแจ้งเตือน LINE แอดมิน — ตรวจลายเซ็น (ไม่ต้องล็อกอิน) ทำงานเมื่อกดปุ่มยืนยันเท่านั้น (POST)
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const u = String(b.u ?? ''), a = String(b.a ?? ''), e = Number(b.e), s = String(b.s ?? '')
  if (!verifyBotLink(u, a, e, s)) return NextResponse.json({ error: 'ลิงก์ไม่ถูกต้องหรือหมดอายุ (อายุ 7 วัน)' }, { status: 403 })
  try {
    await setUserBot(u, a === 'off')
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[foy-bot link]', err)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
