import pool from '@/lib/db'

// ตารางรีวิวสินค้าบนเว็บไซต์ (ใช้ร่วมกับเว็บ cf-shop — โครงสร้างต้องตรงกันทั้งสองโปรเจกต์)
// status: pending = รอตรวจ, approved = แสดงบนเว็บ, hidden = ซ่อน
let ready: Promise<void> | null = null
export function ensureReviewTables() {
  if (!ready) ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_reviews (
      id SERIAL PRIMARY KEY,
      product TEXT NOT NULL DEFAULT 'foy',
      name TEXT NOT NULL,
      rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
      model TEXT, width TEXT, color TEXT,
      body TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      verified BOOLEAN NOT NULL DEFAULT false,
      reply TEXT, replied_at TIMESTAMPTZ,
      ip_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_review_images (
      id SERIAL PRIMARY KEY,
      review_id INT NOT NULL REFERENCES shop_reviews(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    await pool.query(`CREATE INDEX IF NOT EXISTS shop_reviews_product_status ON shop_reviews (product, status, created_at DESC)`)
    await pool.query(`CREATE INDEX IF NOT EXISTS shop_review_images_review ON shop_review_images (review_id)`)
  })().catch(e => { ready = null; throw e })
  return ready
}
