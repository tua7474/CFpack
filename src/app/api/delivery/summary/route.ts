import { NextRequest, NextResponse } from 'next/server'
import { guard } from '@/lib/auth'
import { runSummary } from '@/lib/afternoon-jobs'

// สรุปรอบวิ่ง: ?from=YYYY-MM-DD&to=YYYY-MM-DD (สัปดาห์ อา.–ส. หรือทั้งเดือน)
export async function GET(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  const from = req.nextUrl.searchParams.get('from') ?? ''
  const to   = req.nextUrl.searchParams.get('to') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
    return NextResponse.json({ error: 'from/to required' }, { status: 400 })
  return NextResponse.json(await runSummary(from, to))
}
