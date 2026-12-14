import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAdmin, UNAUTHORIZED } from '@/lib/auth'
import { ensureReviewTables } from '@/lib/reviews-db'

// GET ?status=pending|approved|hidden → รายการรีวิว (เฉพาะผู้ดูแลที่ล็อกอินด้วย OTP)
export async function GET(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  await ensureReviewTables()
  const status = req.nextUrl.searchParams.get('status') ?? 'pending'
  const { rows } = await pool.query(
    `SELECT r.id, r.product, r.name, r.rating, r.model, r.width, r.color, r.body, r.status, r.verified,
            r.reply, r.replied_at, r.created_at,
            COALESCE(array_agg(i.id ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL), '{}') AS images
       FROM shop_reviews r LEFT JOIN shop_review_images i ON i.review_id = r.id
      WHERE r.status = $1
      GROUP BY r.id ORDER BY r.created_at DESC LIMIT 200`, [status])
  const { rows: counts } = await pool.query(`SELECT status, COUNT(*)::int AS n FROM shop_reviews GROUP BY status`)
  return NextResponse.json({ reviews: rows, counts: Object.fromEntries(counts.map(c => [c.status, c.n])) })
}

// PATCH { id, status?, reply?, verified? }
export async function PATCH(req: NextRequest) {
  if (!(await getAdmin(req))) return UNAUTHORIZED()
  await ensureReviewTables()
  const b = await req.json()
  const id = Number(b.id)
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  if (b.status !== undefined) {
    if (!['pending', 'approved', 'hidden'].includes(b.status)) return NextResponse.json({ error: 'bad status' }, { status: 400 })
    await pool.query(`UPDATE shop_reviews SET status=$2 WHERE id=$1`, [id, b.status])
  }
  if (b.reply !== undefined) {
    const reply = String(b.reply).trim().slice(0, 1000)
    await pool.query(`UPDATE shop_reviews SET reply=$2, replied_at=CASE WHEN $2 = '' THEN NULL ELSE NOW() END WHERE id=$1`,
      [id, reply || null])
  }
  if (b.verified !== undefined) {
    await pool.query(`UPDATE shop_reviews SET verified=$2 WHERE id=$1`, [id, !!b.verified])
  }
  return NextResponse.json({ ok: true })
}
