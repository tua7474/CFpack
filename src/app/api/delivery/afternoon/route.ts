import { NextRequest, NextResponse } from 'next/server'
import { guard } from '@/lib/auth'
import { listJobs, listPlaces, updatePlace, getPmManagers, setPmManagers } from '@/lib/afternoon-jobs'

// GET ?from&to → งานรอบบ่าย + สถานที่ + ผู้จัดการรถ
export async function GET(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  const from = req.nextUrl.searchParams.get('from') ?? ''
  const to   = req.nextUrl.searchParams.get('to') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
    return NextResponse.json({ error: 'from/to required' }, { status: 400 })
  const [jobs, places, managers] = await Promise.all([listJobs(from, to), listPlaces(), getPmManagers()])
  return NextResponse.json({ jobs, places, managers: managers.map(m => ({ id: m.id, name: m.name })) })
}

// PATCH { action: 'place', id, name, lat, lng } | { action: 'remove_manager', id }
export async function PATCH(req: NextRequest) {
  const deny = await guard(req, 'admin'); if (deny) return deny
  const b = await req.json().catch(() => ({}))
  if (b.action === 'place') {
    const num = (v: unknown) => v === '' || v == null ? null : Number(v)
    const r = await updatePlace(Number(b.id), String(b.name ?? ''), num(b.lat), num(b.lng))
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  if (b.action === 'remove_manager') {
    const list = await getPmManagers()
    await setPmManagers(list.filter(m => m.id !== b.id))
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'unknown action' }, { status: 400 })
}
