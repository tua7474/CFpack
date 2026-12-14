import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAdmin, UNAUTHORIZED } from '@/lib/auth'

// รูปจากลูกค้า (รวมรีวิวที่ยังรอตรวจ) — เปิดได้เฉพาะผู้ดูแล
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  const { id } = await params
  const { rows } = await pool.query(`SELECT mime, data FROM shop_review_images WHERE id=$1`, [Number(id)])
  if (!rows[0]) return new NextResponse('not found', { status: 404 })
  return new NextResponse(new Uint8Array(rows[0].data), {
    headers: { 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=3600' },
  })
}
