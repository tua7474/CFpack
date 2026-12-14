import { NextRequest, NextResponse } from 'next/server'
import { getAdmin, clearAdminCookie } from '@/lib/auth'

// GET → { admin: true/false }   DELETE → ออกจากระบบผู้ดูแล
export async function GET(req: NextRequest) {
  return NextResponse.json({ admin: !!(await getAdmin(req)) })
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true })
  clearAdminCookie(res)
  return res
}
