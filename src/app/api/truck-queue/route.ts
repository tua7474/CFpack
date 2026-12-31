import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getQueueView, type QueueType } from '@/lib/truck-queue'

// GET /api/truck-queue?branch_id=1&type=full|pool[&order_no=...]
// ตารางคิวรถรอบเช้า 7 วัน ที่สาขานี้เลือกได้ (ใช้ในหน้าใบจอง)
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const type = (sp.get('type') === 'full' ? 'full' : 'pool') as QueueType
  let branchId = Number(sp.get('branch_id')) || 0
  const branchName = sp.get('branch_name')
  if (!branchId && branchName) {
    const { rows } = await pool.query(`SELECT id FROM branches WHERE name = $1 LIMIT 1`, [branchName])
    branchId = rows[0]?.id ?? 0
  }
  if (!branchId) return NextResponse.json({ error: 'branch_required', message: 'ไม่พบสาขา' }, { status: 400 })
  try {
    const view = await getQueueView(branchId, type, sp.get('order_no'))
    return NextResponse.json({ branch_id: branchId, type, ...view })
  } catch (e) {
    console.error('[truck-queue GET]', e)
    return NextResponse.json({ error: 'failed', message: 'โหลดคิวรถไม่สำเร็จ' }, { status: 500 })
  }
}
