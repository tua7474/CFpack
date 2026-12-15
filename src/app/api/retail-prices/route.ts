import { NextRequest, NextResponse } from 'next/server'
import { guard } from '@/lib/auth'
import pool from '@/lib/db'
import seed from '@/data/retail-seed.json'

// ── ราคาขายปลีก (หลายระดับราคา) ─────────────────────────────────────────────
// เก็บแยกจากราคาสาขา (products_catalog.price) ไม่แก้ตารางเดิม
// กระดาษฝอยไม่อยู่ที่นี่ ใช้ราคาขายปลีกในหน้าสต็อคฝอย (paper_stock.retail_price)

const FOY_GROUPS = ['กระดาษฝอย', 'รุ่นสีพิเศษ A', 'รุ่นสีพิเศษ B', 'รุ่นสีอ่อน', 'รุ่นหยัก', 'เบิกฟรี', 'ถุงใส่กระดาษฝอย']
const NEW_STRAP = { group_name: 'สายรัด PP', product_name: '10มิล' }

type Tier = { min_qty: number; unit_price: number }
type SeedPrice = { product_id: number | string; kind: string; unit: string; ship_group: string; brochure_name: string; tiers: number[][] }
type SeedRename = { id: number; group: string; old: string; new: string }

async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS retail_prices (
      id          SERIAL PRIMARY KEY,
      product_id  INT NOT NULL REFERENCES products_catalog(id) ON DELETE CASCADE,
      kind        VARCHAR(10) NOT NULL DEFAULT 'ชิ้น',
      min_qty     NUMERIC(12,2) NOT NULL,
      unit_price  NUMERIC(12,2) NOT NULL,
      updated_at  TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (product_id, kind, min_qty)
    )
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS retail_product_info (
      product_id     INT PRIMARY KEY REFERENCES products_catalog(id) ON DELETE CASCADE,
      unit           VARCHAR(30),
      ship_group     VARCHAR(50),
      brochure_name  VARCHAR(200),
      updated_at     TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `)
  await pool.query(`ALTER TABLE retail_product_info ADD COLUMN IF NOT EXISTS show_on_web BOOLEAN NOT NULL DEFAULT true`)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS retail_set_items (
      set_product_id        INT NOT NULL REFERENCES products_catalog(id) ON DELETE CASCADE,
      component_product_id  INT NOT NULL REFERENCES products_catalog(id) ON DELETE CASCADE,
      qty                   NUMERIC(10,2) NOT NULL DEFAULT 1,
      PRIMARY KEY (set_product_id, component_product_id)
    )
  `)
  await pool.query(`CREATE TABLE IF NOT EXISTS retail_meta (key VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL)`)
}

async function getMeta(key: string) {
  const { rows } = await pool.query('SELECT value FROM retail_meta WHERE key=$1', [key])
  return rows[0]?.value ?? null
}

// ── GET ──────────────────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  // สิทธิ์: แอดมินหรือผู้จัดการ
  const denied = await guard(req as NextRequest, 'staff'); if (denied) return denied
  await ensureTables()
  const [prod, prices, info, sets, seedDone, renamesDone] = await Promise.all([
    pool.query(
      `SELECT id, group_name, product_name, show_in_booking, sort_order
         FROM products_catalog WHERE NOT (group_name = ANY($1))
        ORDER BY group_name, sort_order, id`, [FOY_GROUPS]),
    pool.query(`SELECT product_id, kind, min_qty::float AS min_qty, unit_price::float AS unit_price
                  FROM retail_prices ORDER BY product_id, kind, min_qty`),
    pool.query(`SELECT product_id, unit, ship_group, brochure_name, show_on_web FROM retail_product_info`),
    pool.query(`SELECT set_product_id, component_product_id, qty::float AS qty FROM retail_set_items`),
    getMeta('seed_imported'),
    getMeta('renames_applied'),
  ])
  return NextResponse.json({
    products: prod.rows,
    prices: prices.rows,
    info: info.rows,
    sets: sets.rows,
    webGroupNames: (seed as { web_group_names: Record<string, string> }).web_group_names,
    seed: { version: seed.version, count: seed.prices.length, importedAt: seedDone },
    renames: { count: seed.renames.length, appliedAt: renamesDone },
  })
}

// ── PUT — บันทึกระดับราคาของสินค้า 1 ตัว ─────────────────────────────────────
export async function PUT(req: NextRequest) {
  // สิทธิ์: แอดมินหรือผู้จัดการ
  const denied = await guard(req as NextRequest, 'staff'); if (denied) return denied
  await ensureTables()
  const body = await req.json() as {
    product_id: number; kind?: string; tiers?: Tier[]
    unit?: string; ship_group?: string; show_on_web?: boolean
  }
  const productId = Number(body.product_id)
  if (!productId) return NextResponse.json({ error: 'ไม่มีรหัสสินค้า' }, { status: 400 })
  const kind = body.kind === 'ชุด' ? 'ชุด' : 'ชิ้น'

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (body.tiers) {
      const clean = body.tiers
        .map(t => ({ min_qty: Number(t.min_qty), unit_price: Number(t.unit_price) }))
        .filter(t => t.min_qty > 0 && t.unit_price >= 0 && !isNaN(t.min_qty) && !isNaN(t.unit_price))
      const qtys = new Set(clean.map(t => t.min_qty))
      if (qtys.size !== clean.length) throw new Error('จำนวนขั้นต่ำซ้ำกัน')
      await client.query('DELETE FROM retail_prices WHERE product_id=$1 AND kind=$2', [productId, kind])
      for (const t of clean) {
        await client.query(
          `INSERT INTO retail_prices (product_id, kind, min_qty, unit_price) VALUES ($1,$2,$3,$4)`,
          [productId, kind, t.min_qty, t.unit_price])
      }
    }
    if (body.show_on_web !== undefined) {
      await client.query(
        `INSERT INTO retail_product_info (product_id, show_on_web) VALUES ($1,$2)
         ON CONFLICT (product_id) DO UPDATE SET show_on_web = $2, updated_at = NOW()`,
        [productId, !!body.show_on_web])
    }
    if (body.unit !== undefined || body.ship_group !== undefined) {
      await client.query(
        `INSERT INTO retail_product_info (product_id, unit, ship_group) VALUES ($1,$2,$3)
         ON CONFLICT (product_id) DO UPDATE SET
           unit = COALESCE($2, retail_product_info.unit),
           ship_group = COALESCE($3, retail_product_info.ship_group),
           updated_at = NOW()`,
        [productId, body.unit ?? null, body.ship_group ?? null])
    }
    await client.query('COMMIT')
    return NextResponse.json({ ok: true })
  } catch (e) {
    await client.query('ROLLBACK')
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 400 })
  } finally {
    client.release()
  }
}

// ── POST — งานครั้งเดียว: นำเข้าราคาโบรชัวร์ / ดูและเปลี่ยนชื่อสินค้า ──────────
export async function POST(req: NextRequest) {
  // สิทธิ์: แอดมินหรือผู้จัดการ
  const denied = await guard(req as NextRequest, 'staff'); if (denied) return denied
  await ensureTables()
  const body = await req.json() as {
    action: string
    items?: { id: number; booking_ids: number[] }[]
  }

  if (body.action === 'import-seed') return importSeed()
  if (body.action === 'preview-renames') return previewRenames()
  if (body.action === 'apply-renames') return applyRenames(body.items ?? [])
  return NextResponse.json({ error: 'ไม่รู้จักคำสั่ง' }, { status: 400 })
}

async function importSeed() {
  if (await getMeta('seed_imported')) {
    return NextResponse.json({ error: 'นำเข้าราคาโบรชัวร์ไปแล้ว' }, { status: 400 })
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // เพิ่มสายรัด PP 10มิล (ถ้ายังไม่มี) — ซ่อนจากใบจองไว้ก่อน จนกว่าจะใส่ราคาสาขา
    let strapId: number
    const ex = await client.query(
      'SELECT id FROM products_catalog WHERE group_name=$1 AND product_name=$2 LIMIT 1',
      [NEW_STRAP.group_name, NEW_STRAP.product_name])
    if (ex.rows.length) strapId = ex.rows[0].id
    else {
      const ins = await client.query(
        `INSERT INTO products_catalog (group_name, product_name, price, show_in_booking)
         VALUES ($1,$2,NULL,false) RETURNING id`,
        [NEW_STRAP.group_name, NEW_STRAP.product_name])
      strapId = ins.rows[0].id
    }

    const valid = new Set((await client.query('SELECT id FROM products_catalog')).rows.map(r => r.id as number))
    let added = 0
    const missing: string[] = []
    for (const p of seed.prices as SeedPrice[]) {
      const pid = p.product_id === 'NEW_STRAP_10' ? strapId : Number(p.product_id)
      if (!valid.has(pid)) { missing.push(`${p.brochure_name} (id ${p.product_id})`); continue }
      for (const [q, price] of p.tiers) {
        const r = await client.query(
          `INSERT INTO retail_prices (product_id, kind, min_qty, unit_price) VALUES ($1,$2,$3,$4)
           ON CONFLICT (product_id, kind, min_qty) DO NOTHING`,
          [pid, p.kind, q, price])
        added += r.rowCount ?? 0
      }
      // ชื่อในโบรชัวร์ของตัว "ชุด" สำคัญกว่าตัว "ชิ้น"
      await client.query(
        `INSERT INTO retail_product_info (product_id, unit, ship_group, brochure_name) VALUES ($1,$2,$3,$4)
         ON CONFLICT (product_id) DO UPDATE SET
           brochure_name = CASE WHEN $5::boolean THEN EXCLUDED.brochure_name ELSE COALESCE(retail_product_info.brochure_name, EXCLUDED.brochure_name) END`,
        [pid, p.unit, p.ship_group, p.brochure_name, p.kind === 'ชุด'])
    }
    for (const s of seed.sets) {
      if (!valid.has(s.set_product_id) || !valid.has(s.component_product_id)) continue
      await client.query(
        `INSERT INTO retail_set_items (set_product_id, component_product_id, qty) VALUES ($1,$2,$3)
         ON CONFLICT DO NOTHING`, [s.set_product_id, s.component_product_id, s.qty])
    }
    await client.query(
      `INSERT INTO retail_meta (key, value) VALUES ('seed_imported', $1)
       ON CONFLICT (key) DO UPDATE SET value=$1`, [new Date().toISOString()])
    await client.query('COMMIT')
    return NextResponse.json({ ok: true, added, missing, strapId })
  } catch (e) {
    await client.query('ROLLBACK')
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 })
  } finally {
    client.release()
  }
}

async function previewRenames() {
  const renames = seed.renames as SeedRename[]
  const ids = renames.map(r => r.id)
  const olds = renames.map(r => r.old)
  const [cat, book] = await Promise.all([
    pool.query('SELECT id, group_name, product_name FROM products_catalog WHERE id = ANY($1)', [ids]),
    pool.query(
      `SELECT id, product_name, section_name, subgroup_name FROM booking_products WHERE product_name = ANY($1)`,
      [olds]).catch(() => ({ rows: [] as { id: number; product_name: string; section_name: string; subgroup_name: string }[] })),
  ])
  const catById = new Map(cat.rows.map(r => [r.id as number, r]))
  return NextResponse.json({
    items: renames.map(r => {
      const c = catById.get(r.id)
      const status = !c ? 'missing' : c.product_name === r.new ? 'done' : c.product_name === r.old ? 'pending' : 'changed'
      return {
        ...r,
        current: c?.product_name ?? null,
        status,
        booking: book.rows.filter(b => b.product_name === r.old),
      }
    }),
  })
}

async function applyRenames(items: { id: number; booking_ids: number[] }[]) {
  const byId = new Map((seed.renames as SeedRename[]).map(r => [r.id, r]))
  const client = await pool.connect()
  let catalog = 0, booking = 0
  try {
    await client.query('BEGIN')
    for (const it of items) {
      const r = byId.get(Number(it.id))
      if (!r) continue
      const u = await client.query(
        'UPDATE products_catalog SET product_name=$1 WHERE id=$2 AND product_name=$3',
        [r.new, r.id, r.old])
      catalog += u.rowCount ?? 0
      if (it.booking_ids?.length) {
        const b = await client.query(
          'UPDATE booking_products SET product_name=$1 WHERE id = ANY($2) AND product_name=$3',
          [r.new, it.booking_ids.map(Number), r.old])
        booking += b.rowCount ?? 0
      }
    }
    await client.query(
      `INSERT INTO retail_meta (key, value) VALUES ('renames_applied', $1)
       ON CONFLICT (key) DO UPDATE SET value=$1`, [new Date().toISOString()])
    await client.query('COMMIT')
    return NextResponse.json({ ok: true, catalog, booking })
  } catch (e) {
    await client.query('ROLLBACK')
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 500 })
  } finally {
    client.release()
  }
}
