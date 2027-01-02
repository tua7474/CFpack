import { NextRequest, NextResponse } from 'next/server'
import * as crypto from 'crypto'
import pool from '@/lib/db'
import { buildDriverCardFlex, fetchTripFull, notifyBranchArrived } from '@/lib/driver-card'
import { haversineKm, bestInsertionRoute, calcRouteKm, type Coord, type Depot } from '@/lib/route-optimizer'
import { truckName, TRUCK_ALIASES } from '@/lib/trucks'
import { getQueueView, takeQueueNotes, onStopDelivered, onStopFailed, FULL_MIN, POOL_MIN, type QueueType } from '@/lib/truck-queue'
import { parsePmText, createJob, refreshJob, getJob, assignJob, setJobDate, cancelJob, canDispatch, lineAdmin, dayKm,
  buildJobCard, buildPmOverviewCard, askCoordsMessage, parseCoordsInput, savePlace, addPmManager, ensurePmSchema } from '@/lib/afternoon-jobs'

const TOKEN  = process.env.LINE_CHANNEL_ACCESS_TOKEN!
const SECRET = process.env.LINE_CHANNEL_SECRET!
const BASE_URL = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : 'https://cf-production-6234.up.railway.app'

// ── LINE API ──────────────────────────────────────────────────────────────────

async function reply(replyToken: string, messages: object[]) {
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ replyToken, messages }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    console.error('[LINE reply] HTTP', res.status, body, '| messages:', JSON.stringify(messages).slice(0, 300))
    throw new Error(`LINE reply ${res.status}: ${body.slice(0, 200)}`)
  }
}

export async function push(to: string, messages: object[]) {
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ to, messages }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    console.error('[LINE push] HTTP', res.status, body)
  }
  return res
}

function verifySignature(body: string, sig: string) {
  const hash = crypto.createHmac('sha256', SECRET).update(body).digest('base64')
  return hash === sig
}

// ── Session (DB) ──────────────────────────────────────────────────────────────

type InputState =
  | { type?: 'product_qty'; id: number; name: string; price: number; sec: number; sg: number; page: number }
  | { type: 'slip_edit'; slip_id: number; field: 'date' | 'account_name' | 'amount' }
  | { type: 'slip_purpose'; slip_id: number; purpose: 'PAY' | 'STORE'; matched_order_id?: number; matched_order_no?: string }
  | { type: 'stock_image_wait'; snap_no: string; page: 1 | 2 }
  | { type: 'pm_coords'; job_id: number; at: number }

async function ensureTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS line_sessions (
      user_id     VARCHAR(100) PRIMARY KEY,
      order_data  JSONB        NOT NULL DEFAULT '{}',
      input_state JSONB,
      updated_at  TIMESTAMP    NOT NULL DEFAULT NOW()
    )`)
  // slips table (shared with /api/slips)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS slips (
      id            SERIAL PRIMARY KEY,
      branch_id     INT REFERENCES branches(id) ON DELETE SET NULL,
      category      VARCHAR(20) NOT NULL,
      amount        DECIMAL(12,2) NOT NULL,
      account_name  VARCHAR(200),
      slip_date     DATE NOT NULL,
      status        VARCHAR(20) NOT NULL DEFAULT 'pending',
      line_image_id TEXT,
      created_at    TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `)
  // Add input_state column if upgrading from older schema
  await pool.query(`
    ALTER TABLE line_sessions ADD COLUMN IF NOT EXISTS input_state JSONB
  `).catch(() => {})
  // Ensure slips status column is wide enough for 'pending_confirm'
  await pool.query(`ALTER TABLE slips ALTER COLUMN status TYPE VARCHAR(30)`).catch(() => {})
  // Payment selection per user
  await pool.query(`ALTER TABLE line_sessions ADD COLUMN IF NOT EXISTS pay_selection JSONB DEFAULT '[]'`).catch(() => {})
  // Partial payment tracking
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0`).catch((e: unknown) => console.error('[ensureTable] paid_amount migration:', e))
  // System settings (key-value)
  await pool.query(`CREATE TABLE IF NOT EXISTS system_settings (key VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL)`).catch(() => {})
  // stock_snapshots table
  await pool.query(`
    CREATE TABLE IF NOT EXISTS stock_snapshots (
      id              SERIAL PRIMARY KEY,
      snapshot_no     VARCHAR(20) UNIQUE NOT NULL,
      branch_id       INT REFERENCES branches(id) ON DELETE SET NULL,
      branch_name     VARCHAR(200),
      line_user_id    VARCHAR(100),
      status          VARCHAR(20) NOT NULL DEFAULT 'draft',
      quantities      JSONB NOT NULL DEFAULT '{}',
      foy_quantities  JSONB NOT NULL DEFAULT '{}',
      ocr_warnings    JSONB NOT NULL DEFAULT '[]',
      source_image_id TEXT,
      confirmed_at    TIMESTAMP,
      created_at      TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `).catch(() => {})
  await pool.query(`ALTER TABLE catalog_stock_log ADD COLUMN IF NOT EXISTS snapshot_no VARCHAR(20)`).catch(() => {})
  await pool.query(`ALTER TABLE paper_stock_log   ADD COLUMN IF NOT EXISTS snapshot_no VARCHAR(20)`).catch(() => {})
  // po_orders migration — received_at may not exist if table was created before this column was added
  await pool.query(`ALTER TABLE po_orders ADD COLUMN IF NOT EXISTS received_at TIMESTAMP`).catch(() => {})
}

// ── System settings helpers ───────────────────────────────────────────────────

export async function getSetting(key: string): Promise<string | null> {
  try {
    const { rows } = await pool.query(`SELECT value FROM system_settings WHERE key=$1`, [key])
    return rows[0]?.value ?? null
  } catch { return null }
}

async function setSetting(key: string, value: string) {
  await pool.query(
    `INSERT INTO system_settings (key, value) VALUES ($1,$2)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
    [key, value]
  )
}

// ── คิวรถ — plan builder ──────────────────────────────────────────────────────

type TruckPlan = {
  truckNo: number
  truckName: string
  morning: { route: Coord[]; km: number }
  afternoon: { route: Coord[]; km: number }
}

async function buildTripPlan(targetDate: string): Promise<TruckPlan[] | null> {
  // warehouse coordinates
  const wLat = await getSetting('warehouse_lat')
  const wLng = await getSetting('warehouse_lng')
  if (!wLat || !wLng) return null
  const depot: Depot = { lat: parseFloat(wLat), lng: parseFloat(wLng) }

  // find week_start (Monday) for targetDate
  const dt = new Date(targetDate + 'T00:00:00+07:00')
  const dow = dt.getDay() // 0=Sun
  const dbDow = dow === 0 ? 7 : dow // 1=Mon…7=Sun
  const diffToMon = dow === 0 ? -6 : 1 - dow
  const mon = new Date(dt)
  mon.setDate(dt.getDate() + diffToMon)
  const weekStart = mon.toISOString().slice(0, 10)

  // fetch schedule branches with lat/lng
  const { rows: sched } = await pool.query(`
    SELECT ds.truck_no, ds.round, ds.branch_id, b.name, b.lat, b.lng
    FROM delivery_schedule ds
    JOIN branches b ON b.id = ds.branch_id
    WHERE ds.week_start = $1 AND ds.day_of_week = $2
      AND b.lat IS NOT NULL AND b.lng IS NOT NULL
    ORDER BY ds.truck_no, ds.round, ds.sort_order, ds.id
  `, [weekStart, dbDow])

  if (!sched.length) return []

  const TRUCKS_META = [
    { no: 1, name: truckName(1) },
    { no: 2, name: truckName(2) },
  ]

  return TRUCKS_META.map(truck => {
    const toCoords = (round: string): Coord[] =>
      sched
        .filter(r => r.truck_no === truck.no && r.round === round)
        .map(r => ({ id: r.branch_id, name: r.name, lat: parseFloat(r.lat), lng: parseFloat(r.lng), deliveryType: 'รอพ่วง' }))

    const mStops = bestInsertionRoute(depot, toCoords('เช้า'))
    const aStops = bestInsertionRoute(depot, toCoords('บ่าย'))

    return {
      truckNo:   truck.no,
      truckName: truck.name,
      morning:   { route: mStops, km: calcRouteKm(depot, mStops) },
      afternoon: { route: aStops, km: calcRouteKm(depot, aStops) },
    }
  })
}

function buildTripPlanFlex(plans: TruckPlan[], targetDate: string): object {
  const dateLabel = new Date(targetDate + 'T00:00:00+07:00')
    .toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })

  const TRUCK_COLORS = ['#1d4ed8', '#7c3aed']  // blue, violet

  const bubbles = plans.map((plan, ti) => {
    const color = TRUCK_COLORS[ti] ?? '#374151'
    const noStops = !plan.morning.route.length && !plan.afternoon.route.length

    const renderRound = (label: string, r: { route: Coord[]; km: number }, maxKm: number) => {
      const over = r.km > maxKm
      const kmText = r.route.length ? `${r.km.toFixed(1)} กม.${over ? ' ⚠️' : ''}` : '—'
      const rows: object[] = [
        {
          type: 'box', layout: 'horizontal', spacing: 'none', marginBottom: '2px',
          contents: [
            { type: 'text', text: `รอบ${label}`, size: 'xxs', weight: 'bold', color: '#374151', flex: 0 },
            { type: 'text', text: kmText, size: 'xxs', color: over ? '#dc2626' : '#6b7280', align: 'end', flex: 1 },
          ],
        },
      ]
      if (!r.route.length) {
        rows.push({ type: 'text', text: 'ไม่มีสาขา', size: 'xxs', color: '#d1d5db', margin: 'none' })
      } else {
        r.route.forEach((s, i) => {
          rows.push({
            type: 'text',
            text: `  ${i + 1}. ${s.name}`,
            size: 'xxs', color: '#374151', wrap: true, margin: 'none',
          })
        })
      }
      return rows
    }

    // encode postback: BOOK_TRIPS:DATE:1-เช้า:5,3:1-บ่าย:2,7
    const encSection = (truckNo: number, round: string, route: Coord[]) =>
      route.length ? `${truckNo}-${round}:${route.map(s => s.id).join(',')}` : ''
    const sections = [
      encSection(plan.truckNo, 'เช้า', plan.morning.route),
      encSection(plan.truckNo, 'บ่าย', plan.afternoon.route),
    ].filter(Boolean).join(':')
    const postbackData = `BOOK_TRIPS:${targetDate}:${sections}`

    return {
      type: 'bubble', size: 'kilo',
      header: {
        type: 'box', layout: 'horizontal', backgroundColor: color, paddingAll: '10px',
        contents: [
          { type: 'text', text: `🚛 ${plan.truckName}`, color: '#ffffff', weight: 'bold', size: 'sm', flex: 1 },
          { type: 'text', text: dateLabel, color: '#ffffffaa', size: 'xxs', align: 'end', flex: 0 },
        ],
      },
      body: {
        type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'sm',
        backgroundColor: '#F5EED8',
        contents: noStops
          ? [{ type: 'text', text: 'ไม่มีสาขาในตารางคิววันนี้', size: 'xs', color: '#9ca3af', align: 'center' }]
          : [
              ...renderRound('เช้า', plan.morning, 60),
              { type: 'separator', margin: 'sm' },
              ...renderRound('บ่าย', plan.afternoon, 40),
            ],
      },
      footer: noStops ? undefined : {
        type: 'box', layout: 'vertical', paddingAll: '8px', backgroundColor: '#ede8de',
        contents: [{
          type: 'button', style: 'primary', height: 'sm',
          color: color,
          action: { type: 'postback', label: '📋 บุ๊คคิวนี้', data: postbackData },
        }],
      },
    }
  })

  return {
    type: 'flex',
    altText: `🚛 แผนคิวรถ ${dateLabel}`,
    contents: { type: 'carousel', contents: bubbles },
  }
}

function genSnapNo(): string {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  const y  = String(now.getFullYear()).slice(2)
  const mo = String(now.getMonth() + 1).padStart(2, '0')
  const d  = String(now.getDate()).padStart(2, '0')
  const h  = String(now.getHours()).padStart(2, '0')
  const mi = String(now.getMinutes()).padStart(2, '0')
  return `SS${y}${mo}${d}${h}${mi}`
}

async function getOrder(userId: string): Promise<Record<number, number>> {
  await ensureTable()
  const { rows } = await pool.query('SELECT order_data FROM line_sessions WHERE user_id=$1', [userId])
  return rows[0]?.order_data ?? {}
}

async function saveOrder(userId: string, data: Record<number, number>) {
  await ensureTable()
  await pool.query(`
    INSERT INTO line_sessions (user_id, order_data, updated_at) VALUES ($1,$2,NOW())
    ON CONFLICT (user_id) DO UPDATE SET order_data=$2, updated_at=NOW()
  `, [userId, JSON.stringify(data)])
}

async function getInputState(userId: string): Promise<InputState | null> {
  const { rows } = await pool.query('SELECT input_state FROM line_sessions WHERE user_id=$1', [userId])
  return rows[0]?.input_state ?? null
}

async function setInputState(userId: string, state: InputState | null) {
  await ensureTable()
  await pool.query(`
    INSERT INTO line_sessions (user_id, order_data, input_state, updated_at) VALUES ($1,'{}', $2, NOW())
    ON CONFLICT (user_id) DO UPDATE SET input_state=$2, updated_at=NOW()
  `, [userId, state ? JSON.stringify(state) : null])
}

async function getPaySelection(userId: string): Promise<string[]> {
  await ensureTable()
  const { rows } = await pool.query('SELECT pay_selection FROM line_sessions WHERE user_id=$1', [userId])
  return rows[0]?.pay_selection ?? []
}

async function setPaySelection(userId: string, sel: string[]) {
  await ensureTable()
  await pool.query(`
    INSERT INTO line_sessions (user_id, order_data, pay_selection, updated_at) VALUES ($1,'{}', $2, NOW())
    ON CONFLICT (user_id) DO UPDATE SET pay_selection=$2, updated_at=NOW()
  `, [userId, JSON.stringify(sel)])
}

// ── DB Queries ────────────────────────────────────────────────────────────────

async function getSections() {
  const { rows } = await pool.query(`
    SELECT DISTINCT section_order, section_name, is_vat_included
    FROM booking_products ORDER BY section_order`)
  return rows
}

async function getSubgroups(sectionOrder: number) {
  const { rows } = await pool.query(`
    SELECT DISTINCT subgroup_order, subgroup_name
    FROM booking_products WHERE section_order=$1 AND subgroup_order>0
    ORDER BY subgroup_order`, [sectionOrder])
  return rows
}

async function getProducts(sectionOrder: number, subgroupOrder: number) {
  const { rows } = await pool.query(`
    SELECT id, product_name, unit_price, is_free
    FROM booking_products
    WHERE section_order=$1 AND subgroup_order=$2 AND is_free=false
    ORDER BY sort_order`, [sectionOrder, subgroupOrder])
  return rows
}

async function getSectionInfo(sectionOrder: number) {
  const { rows } = await pool.query(`
    SELECT section_name, is_vat_included FROM booking_products
    WHERE section_order=$1 LIMIT 1`, [sectionOrder])
  return rows[0]
}

async function getSubgroupInfo(sectionOrder: number, subgroupOrder: number) {
  const { rows } = await pool.query(`
    SELECT section_name, subgroup_name, is_vat_included FROM booking_products
    WHERE section_order=$1 AND subgroup_order=$2 LIMIT 1`, [sectionOrder, subgroupOrder])
  return rows[0]
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmt(n: number) {
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

async function countOrdered(userId: string): Promise<Record<number, number>> {
  const order = await getOrder(userId)
  // returns { sectionOrder: count }
  const ids = Object.keys(order).map(Number).filter(id => order[id] > 0)
  if (!ids.length) return {}
  const { rows } = await pool.query(`
    SELECT section_order, COUNT(*)::int as cnt FROM booking_products
    WHERE id=ANY($1) GROUP BY section_order`, [ids])
  return Object.fromEntries(rows.map(r => [r.section_order, r.cnt]))
}

// ── Group / Branch helpers ────────────────────────────────────────────────────

async function getGroupName(groupId: string): Promise<string | null> {
  try {
    const res = await fetch(`https://api.line.me/v2/bot/group/${groupId}/summary`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
    if (!res.ok) return null
    const data = await res.json() as { groupName?: string }
    return data.groupName ?? null
  } catch { return null }
}

// ค้นหาสาขาที่ชื่อกลุ่มมีคำว่าชื่อสาขา เช่น กลุ่ม "CF สนามบินน้ำ" → สาขา "สนามบินน้ำ"
async function findBranchByGroupName(groupName: string): Promise<{ id: number; name: string } | null> {
  try {
    const { rows } = await pool.query<{ id: number; name: string }>(
      `SELECT id, name FROM branches
       WHERE $1 LIKE '%' || name || '%'
       ORDER BY length(name) DESC LIMIT 1`,
      [groupName]
    )
    return rows[0] ?? null
  } catch { return null }
}

// บันทึก LINE group ID ให้สาขา (ครั้งแรกที่เจอ หรืออัปเดตถ้าเปลี่ยน)
async function saveGroupId(branchId: number, groupId: string) {
  try {
    await pool.query(
      `UPDATE branches SET line_group_id = $1 WHERE id = $2`,
      [groupId, branchId]
    )
  } catch { /* ignore */ }
}

// ── Branch / Orders helpers ───────────────────────────────────────────────────

const TH_MONTHS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']

function fmtDateShortLine(iso: string): string {
  return new Date(iso).toLocaleString('th-TH', {
    day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Asia/Bangkok',
  })
}

async function getLineDisplayName(userId: string, source?: Record<string, string>): Promise<string | null> {
  try {
    let url = `https://api.line.me/v2/bot/profile/${userId}`
    if (source?.type === 'group' && source.groupId) {
      url = `https://api.line.me/v2/bot/group/${source.groupId}/member/${userId}`
    } else if (source?.type === 'room' && source.roomId) {
      url = `https://api.line.me/v2/bot/room/${source.roomId}/member/${userId}`
    }
    const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } })
    if (!res.ok) return null
    const data = await res.json() as { displayName?: string }
    return data.displayName ?? null
  } catch { return null }
}

async function isLineAdmin(userId: string, source?: Record<string, string>): Promise<boolean> {
  // ไม่เชื่อชื่อที่แสดงใน LINE (ใครก็ตั้งชื่อเลียนแบบได้) — เช็กจาก LINE ID ที่ผูกกับแอดมินเท่านั้น
  void source
  const info = await getBranchFromLineUser(userId)
  return info?.is_admin === true
}

async function getBranchFromLineUser(userId: string): Promise<{ branch_id: number; branch_name: string; is_admin: boolean } | null> {
  try {
    const { rows } = await pool.query(`
      SELECT bp.is_admin, b.id AS branch_id, b.name AS branch_name
      FROM branch_phones bp
      JOIN branches b ON b.id = bp.branch_id
      WHERE bp.line_user_id = $1 LIMIT 1
    `, [userId])
    return rows[0] ?? null
  } catch { return null }
}

async function getMonthlySummary(branchId: number, year: number): Promise<Record<number, { pending: number; paid: number }>> {
  const { rows } = await pool.query(`
    SELECT
      EXTRACT(MONTH FROM created_at AT TIME ZONE 'Asia/Bangkok')::int AS month,
      COUNT(*) FILTER (WHERE payment_status = 'paid')::int                        AS paid,
      COUNT(*) FILTER (WHERE payment_status != 'paid' AND is_on_hold = false)::int AS pending
    FROM booking_orders
    WHERE branch_id = $1 AND EXTRACT(YEAR FROM created_at AT TIME ZONE 'Asia/Bangkok') = $2
    GROUP BY month ORDER BY month
  `, [branchId, year])
  const out: Record<number, { pending: number; paid: number }> = {}
  for (const r of rows) out[r.month] = { pending: r.pending, paid: r.paid }
  return out
}

// ── PromptPay QR ──────────────────────────────────────────────────────────────

function crc16(str: string): number {
  let crc = 0xFFFF
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8
    for (let j = 0; j < 8; j++) { crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1; crc &= 0xFFFF }
  }
  return crc
}

function f(tag: string, value: string) { return `${tag}${value.length.toString().padStart(2, '0')}${value}` }

function promptPayPayload(promptPayId: string, amount: number): string {
  // Normalize phone: 0812345678 → 0066812345678
  const acct = /^\d{10}$/.test(promptPayId) ? '0066' + promptPayId.slice(1) : promptPayId
  const merchantAcc = f('00', 'A000000677010111') + f('01', acct)
  const name = (process.env.PROMPTPAY_NAME ?? 'CF PACKAGING').slice(0, 25)
  const raw = [
    f('00', '01'), f('01', '12'),
    f('29', merchantAcc),
    f('52', '0000'), f('53', '764'),
    f('54', amount.toFixed(2)),
    f('58', 'TH'), f('59', name), f('60', 'BANGKOK'),
    '6304',
  ].join('')
  return raw + crc16(raw).toString(16).toUpperCase().padStart(4, '0')
}

function promptPayQrUrl(promptPayId: string, amount: number): string {
  const payload = promptPayPayload(promptPayId, amount)
  return `${BASE_URL}/api/qr?size=512&data=${encodeURIComponent(payload)}`
}

// ── Weekly summary helpers ────────────────────────────────────────────────────

interface WeekSummary {
  yr: number; wk: number
  total_count: number; total_amount: number
  paid_count: number; paid_amount: number; pending_amount: number
}

function getISOWeekInfo(): { year: number; week: number; dayOfWeek: number } {
  // Use Thai time UTC+7
  const now = new Date(Date.now() + 7 * 3600 * 1000)
  const d   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const dow = d.getUTCDay() || 7               // 1=Mon … 7=Sun
  const thu = new Date(d)
  thu.setUTCDate(d.getUTCDate() + 4 - dow)     // nearest Thursday
  const jan1 = new Date(Date.UTC(thu.getUTCFullYear(), 0, 1))
  const week = Math.ceil((((thu.getTime() - jan1.getTime()) / 86400000) + 1) / 7)
  return { year: thu.getUTCFullYear(), week, dayOfWeek: dow }
}

// สัปดาห์ = อาทิตย์–เสาร์
// SQL helper: วันอาทิตย์ต้นสัปดาห์ปัจจุบัน (Bangkok)
// = date_trunc('week', now+1day) - 1day  (shift Sun→Mon ก่อน trunc แล้วลบกลับ)
const SUN_WEEK_START_SQL = `(date_trunc('week', NOW() AT TIME ZONE 'Asia/Bangkok' + INTERVAL '1 day') - INTERVAL '1 day')`

// บล็อคตามกฎ 7 วัน: วางบิลเสาร์เย็น → ครบ 7 วัน = เสาร์ถัดไป → ระงับ
// สัปดาห์ที่แล้ว: ระงับเฉพาะวันเสาร์ (ครบ 7 วันพอดี)
// 2 สัปดาห์ก่อน: ระงับทุกวัน (เกิน 7 วันแล้ว)
// บิลพัก (is_on_hold=true) ไม่นับ | billing_start_date ใช้แทน created_at หลัง resume
// สลิป vat/fee ไม่นับ
async function checkBlockedFromDB(branchId: number): Promise<boolean> {
  const { dayOfWeek } = getISOWeekInfo()
  // ISO dow: จ.=1 อ.=2 พ.=3 พฤ.=4 ศ.=5 ส.=6 อา.=7
  const SUN = SUN_WEEK_START_SQL
  const { rows } = await pool.query(`
    SELECT (
      -- สัปดาห์ที่แล้ว: ระงับเฉพาะวันเสาร์ (ครบ 7 วัน นับจากวางบิลเสาร์ที่แล้ว)
      (
        $2 = 6  -- วันเสาร์ ISO
        AND EXISTS (
          SELECT 1 FROM booking_orders
          WHERE branch_id = $1
            AND payment_status != 'paid' AND status != 'cancelled' AND is_on_hold = false
            AND COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date)
                >= (${SUN})::date - INTERVAL '7 days'
            AND COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date)
                < (${SUN})::date
        )
        AND NOT EXISTS (
          SELECT 1 FROM slips
          WHERE branch_id = $1 AND status = 'confirmed' AND category NOT IN ('vat','fee')
            AND slip_date >= (${SUN})::date - INTERVAL '7 days'
            AND slip_date <  (${SUN})::date
        )
      )
      OR
      -- 2 สัปดาห์ก่อน: ระงับทุกวัน (เกิน 7 วันแล้ว ไม่ว่าจะวันไหน)
      (
        EXISTS (
          SELECT 1 FROM booking_orders
          WHERE branch_id = $1
            AND payment_status != 'paid' AND status != 'cancelled' AND is_on_hold = false
            AND COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date)
                >= (${SUN})::date - INTERVAL '14 days'
            AND COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date)
                < (${SUN})::date - INTERVAL '7 days'
        )
        AND NOT EXISTS (
          SELECT 1 FROM slips
          WHERE branch_id = $1 AND status = 'confirmed' AND category NOT IN ('vat','fee')
            AND slip_date >= (${SUN})::date - INTERVAL '14 days'
            AND slip_date <  (${SUN})::date - INTERVAL '7 days'
        )
      )
    ) AS blocked
  `, [branchId, dayOfWeek])
  return rows[0]?.blocked === true
}

function isoWeekStart(yr: number, wk: number): Date {
  const jan4 = new Date(Date.UTC(yr, 0, 4))
  const jan4Dow = jan4.getUTCDay() || 7
  const start = new Date(jan4)
  start.setUTCDate(jan4.getUTCDate() - (jan4Dow - 1) + (wk - 1) * 7)
  return start
}

function weekLabel(yr: number, wk: number): string {
  const s = isoWeekStart(yr, wk)
  const e = new Date(s); e.setUTCDate(s.getUTCDate() + 6)
  const sm = TH_MONTHS[s.getUTCMonth()], em = TH_MONTHS[e.getUTCMonth()]
  const range = sm === em
    ? `${s.getUTCDate()}–${e.getUTCDate()} ${sm}`
    : `${s.getUTCDate()} ${sm}–${e.getUTCDate()} ${em}`
  return `W${wk} (${range} ${(yr + 543).toString().slice(-2)})`
}

async function getWeeklySummary(branchId: number): Promise<WeekSummary[]> {
  const { rows } = await pool.query(`
    SELECT
      EXTRACT(ISOYEAR FROM created_at AT TIME ZONE 'Asia/Bangkok')::int AS yr,
      EXTRACT(WEEK   FROM created_at AT TIME ZONE 'Asia/Bangkok')::int AS wk,
      COUNT(*)::int AS total_count,
      SUM(total_amount)::float AS total_amount,
      COUNT(*) FILTER (WHERE payment_status = 'paid')::int AS paid_count,
      SUM(CASE WHEN payment_status = 'paid'  THEN total_amount ELSE 0 END)::float AS paid_amount,
      SUM(CASE WHEN payment_status != 'paid' AND is_on_hold = false THEN total_amount ELSE 0 END)::float AS pending_amount
    FROM booking_orders
    WHERE branch_id = $1
    GROUP BY yr, wk
    HAVING
      -- แสดงทุกสัปดาห์ที่มียอดค้างชำระ (ไม่นับบิลพัก)
      SUM(CASE WHEN payment_status != 'paid' AND is_on_hold = false THEN 1 ELSE 0 END) > 0
      OR
      -- หรือ 3 สัปดาห์ล่าสุดสำหรับบริบท (แม้ชำระครบแล้ว)
      MAX(created_at) AT TIME ZONE 'Asia/Bangkok' >=
        ${SUN_WEEK_START_SQL} - INTERVAL '2 weeks'
    ORDER BY yr DESC, wk DESC
    LIMIT 20
  `, [branchId])
  return rows as WeekSummary[]
}

async function getMonthOrders(branchId: number, year: number, month: number) {
  const { rows } = await pool.query(`
    SELECT id, order_no, total_amount::float AS total_amount,
           status, payment_status, created_at, updated_at
    FROM booking_orders
    WHERE branch_id = $1
      AND EXTRACT(YEAR  FROM created_at AT TIME ZONE 'Asia/Bangkok') = $2
      AND EXTRACT(MONTH FROM created_at AT TIME ZONE 'Asia/Bangkok') = $3
    ORDER BY created_at DESC
  `, [branchId, year, month])
  return rows
}

async function getPendingOrders(branchId: number) {
  const { rows } = await pool.query(`
    SELECT id, order_no, total_amount::float AS total_amount, created_at
    FROM booking_orders
    WHERE branch_id = $1 AND payment_status != 'paid' AND is_on_hold = false
    ORDER BY created_at ASC
  `, [branchId])
  return rows
}

async function getHeldOrders(branchId: number) {
  const { rows } = await pool.query(`
    SELECT id, order_no, total_amount::float AS total_amount, created_at, hold_reason, hold_at
    FROM booking_orders
    WHERE branch_id = $1 AND is_on_hold = true AND status != 'cancelled'
    ORDER BY hold_at ASC
  `, [branchId])
  return rows
}

// คืนค่า YYYY-MM-DD ของวันอาทิตย์ต้นสัปดาห์ (อา.–ส.) weeksAgo สัปดาห์ก่อน (Bangkok UTC+7)
function getWeekStartDate(weeksAgo: number): string {
  const now = new Date(Date.now() + 7 * 3600 * 1000)
  const dow = now.getUTCDay() // 0=อา. 1=จ. … 6=ส.
  const sun = new Date(now)
  sun.setUTCDate(now.getUTCDate() - dow - weeksAgo * 7)
  return `${sun.getUTCFullYear()}-${String(sun.getUTCMonth() + 1).padStart(2, '0')}-${String(sun.getUTCDate()).padStart(2, '0')}`
}

// ดึงทุกออเดอร์ของสาขา (ไม่จำกัดจำนวน ไม่กรองวันที่ ยกเว้น cancelled) — ตรงกับ finance page
async function getAllBranchOrders(branchId: number) {
  // บิลพัก (รวมคิวรถที่ยังไม่ส่ง) ไม่นับ · จัดสัปดาห์ตามวันเริ่มคิดเงิน (วันส่ง) ถ้ามี
  const { rows } = await pool.query(`
    SELECT order_no, total_amount::float AS total_amount,
           nv_total::float AS nv_total, v_total::float AS v_total,
           status, payment_status, created_at,
           to_char(COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date), 'YYYY-MM-DD') AS bill_date
    FROM booking_orders
    WHERE branch_id = $1 AND status != 'cancelled' AND COALESCE(is_on_hold, false) = false
    ORDER BY COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date) ASC, created_at ASC
  `, [branchId])
  return rows
}

// ใบจองค้างชำระที่เก่ากว่า 2 สัปดาห์ก่อน (ก่อนวันอาทิตย์ beforeDate) — ไม่นับบิลพัก/ยกเลิก
// remaining = ยอดใบจอง − ยอดที่จ่ายไปบางส่วนแล้ว (paid_amount) · ไม่เอายอดหักค่าของมาคำนวณ
type OldPendingRow = { order_no: string; total_amount: number; paid_amount: number; remaining: number; nv_total: number | null; v_total: number | null; created_at: string }
async function getOldPendingOrders(branchId: number, beforeDate: string): Promise<OldPendingRow[]> {
  const { rows } = await pool.query(`
    SELECT order_no, total_amount::float AS total_amount,
           COALESCE(paid_amount, 0)::float AS paid_amount,
           GREATEST(0, total_amount - COALESCE(paid_amount, 0))::float AS remaining,
           nv_total::float AS nv_total, v_total::float AS v_total, created_at
    FROM booking_orders
    WHERE branch_id = $1 AND status != 'cancelled' AND payment_status != 'paid'
      AND COALESCE(is_on_hold, false) = false
      AND COALESCE(billing_start_date, (created_at AT TIME ZONE 'Asia/Bangkok')::date) < $2::date
    ORDER BY created_at ASC
  `, [branchId, beforeDate])
  return (rows as OldPendingRow[]).filter(r => r.remaining > 0)
}

// ยอดหักค่าของรอตัดบิล = สลิปหักค่าของที่ยืนยันแล้ว ยังไม่ตัดบิล (ค่าเดียวกับคอลัมน์ในหน้าการเงิน)
async function getStoreCreditPending(branchId: number): Promise<number> {
  const { rows } = await pool.query(`
    SELECT COALESCE(SUM(amount), 0)::float AS total
    FROM slips
    WHERE status = 'confirmed' AND branch_id = $1
      AND COALESCE(category, '') NOT IN ('vat', 'fee')
      AND COALESCE(applied, false) = false
      AND COALESCE(deducted, false) = false
  `, [branchId])
  return Number(rows[0]?.total ?? 0)
}

async function getCurrentWeekOrders(branchId: number) {
  const { rows } = await pool.query(`
    SELECT order_no, total_amount::float AS total_amount, status, payment_status, created_at
    FROM booking_orders
    WHERE branch_id = $1
      AND status != 'cancelled' AND COALESCE(is_on_hold, false) = false
      AND COALESCE(billing_start_date::timestamp, created_at AT TIME ZONE 'Asia/Bangkok') >= ${SUN_WEEK_START_SQL}
    ORDER BY created_at ASC
  `, [branchId])
  return rows
}

async function getLastWeekOrders(branchId: number) {
  const { rows } = await pool.query(`
    SELECT order_no, total_amount::float AS total_amount, status, payment_status, created_at
    FROM booking_orders
    WHERE branch_id = $1
      AND status != 'cancelled' AND COALESCE(is_on_hold, false) = false
      AND COALESCE(billing_start_date::timestamp, created_at AT TIME ZONE 'Asia/Bangkok') >= ${SUN_WEEK_START_SQL} - INTERVAL '7 days'
      AND COALESCE(billing_start_date::timestamp, created_at AT TIME ZONE 'Asia/Bangkok') <  ${SUN_WEEK_START_SQL}
    ORDER BY created_at ASC
  `, [branchId])
  return rows
}

type WeekSlipData = { payCount: number; payTotal: number; storeCount: number; storeTotal: number }

// weeksAgo: 0=สัปดาห์นี้, 1=สัปดาห์ที่แล้ว, 2=2 สัปดาห์ก่อน
async function getWeekSlips(branchId: number, weeksAgo: number): Promise<WeekSlipData> {
  const { rows } = await pool.query(`
    SELECT applied, amount::float
    FROM slips
    WHERE branch_id = $1
      AND status = 'confirmed'
      AND category NOT IN ('vat', 'fee')
      AND slip_date >= (${SUN_WEEK_START_SQL} - ($2 * INTERVAL '1 week'))::date
      AND ($2 = 0 OR slip_date < (${SUN_WEEK_START_SQL} - (($2 - 1) * INTERVAL '1 week'))::date)
  `, [branchId, weeksAgo])
  const pay   = rows.filter((r: { applied: boolean }) => r.applied)
  const store = rows.filter((r: { applied: boolean }) => !r.applied)
  return {
    payCount:   pay.length,
    payTotal:   pay.reduce((s: number, r: { amount: number }) => s + r.amount, 0),
    storeCount: store.length,
    storeTotal: store.reduce((s: number, r: { amount: number }) => s + r.amount, 0),
  }
}

// ── Flex Builders ─────────────────────────────────────────────────────────────

const PAGE_SIZE = 7

async function mainMenu(userId: string) {
  const [sections, secCounts] = await Promise.all([getSections(), countOrdered(userId)])
  const totalItems = Object.values(await getOrder(userId)).filter(q => q > 0).length

  const rows = sections.map(sec => {
    const cnt = secCounts[sec.section_order] ?? 0
    const color = sec.is_vat_included ? '#9b9484' : '#4ade80'
    return {
      type: 'box', layout: 'horizontal', paddingAll: '10px',
      borderWidth: '1px', borderColor: '#eeeeee', cornerRadius: '8px', margin: 'sm',
      contents: [
        {
          type: 'box', layout: 'vertical', flex: 1, justifyContent: 'center',
          contents: [{ type: 'text', text: sec.is_vat_included ? '🔘' : '🟠', size: 'lg', align: 'center' }]
        },
        {
          type: 'box', layout: 'vertical', flex: 5, paddingStart: '8px',
          contents: [
            { type: 'text', text: sec.section_name, weight: 'bold', size: 'sm', color: '#222222' },
            { type: 'text', text: cnt ? `✅ จอง ${cnt} รายการแล้ว` : 'ยังไม่ได้จอง', size: 'xs', color: cnt ? '#4ade80' : '#aaaaaa' }
          ]
        },
        {
          type: 'button', flex: 2,
          action: { type: 'postback', label: 'เลือก >', data: `S:${sec.section_order}` },
          style: 'primary', color, height: 'sm'
        }
      ]
    }
  })

  return {
    type: 'flex', altText: '📋 เมนูใบจอง',
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#9b9484',
        contents: [
          { type: 'text', text: '📋 กระดาษฝอยไทย — ใบจอง', color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: totalItems ? `เลือกไว้แล้ว ${totalItems} รายการ` : 'เลือกหมวดสินค้าที่ต้องการ', color: '#aaffaa', size: 'xs' }
        ]
      },
      body: { type: 'box', layout: 'vertical', spacing: 'xs', contents: rows },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          {
            type: 'button',
            action: { type: 'postback', label: '🧾 สรุปรายการสั่งซื้อรอบนี้', data: 'C' },
            style: 'primary', color: '#9b9484', height: 'sm'
          }
        ]
      }
    }
  }
}

async function sectionMenu(sectionOrder: number, userId: string) {
  const [sec, subgroups] = await Promise.all([
    getSectionInfo(sectionOrder), getSubgroups(sectionOrder)
  ])
  if (!subgroups.length) return productsView(sectionOrder, 0, 0, userId)

  const order = await getOrder(userId)
  const ids = Object.keys(order).map(Number).filter(id => order[id] > 0)
  const sgCounts: Record<number, number> = {}
  if (ids.length) {
    const { rows } = await pool.query(`
      SELECT subgroup_order, COUNT(*)::int as cnt FROM booking_products
      WHERE section_order=$1 AND id=ANY($2) GROUP BY subgroup_order`,
      [sectionOrder, ids])
    rows.forEach(r => { sgCounts[r.subgroup_order] = r.cnt })
  }

  const btns = subgroups.map(sg => {
    const cnt = sgCounts[sg.subgroup_order] ?? 0
    return {
      type: 'box', layout: 'horizontal', margin: 'sm', paddingAll: '6px',
      borderWidth: '1px', borderColor: '#eeeeee', cornerRadius: '6px',
      contents: [
        {
          type: 'box', layout: 'vertical', flex: 4, justifyContent: 'center',
          contents: [
            { type: 'text', text: sg.subgroup_name, size: 'sm', wrap: true, color: '#222222' },
            ...(cnt ? [{ type: 'text', text: `✅ ${cnt} รายการ`, size: 'xs', color: '#4ade80' }] : [])
          ]
        },
        {
          type: 'button', flex: 2,
          action: { type: 'postback', label: 'เลือก', data: `SG:${sectionOrder}:${sg.subgroup_order}:0` },
          style: 'primary', color: '#4ade80', height: 'sm'
        }
      ]
    }
  })

  const headerColor = sec?.is_vat_included ? '#9b9484' : '#4ade80'
  return {
    type: 'flex', altText: `${sec?.section_name} — เลือกหมวดย่อย`,
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: headerColor,
        contents: [
          { type: 'text', text: sec?.section_name ?? '', color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: 'เลือกหมวดย่อย', color: '#ffffff99', size: 'xs' }
        ]
      },
      body: { type: 'box', layout: 'vertical', spacing: 'xs', contents: btns },
      footer: {
        type: 'box', layout: 'vertical',
        contents: [{
          type: 'button',
          action: { type: 'postback', label: '← กลับเมนูหลัก', data: 'M' },
          style: 'secondary', height: 'sm'
        }]
      }
    }
  }
}

async function productsView(sectionOrder: number, subgroupOrder: number, page: number, userId: string) {
  const [products, info, order] = await Promise.all([
    getProducts(sectionOrder, subgroupOrder),
    subgroupOrder > 0 ? getSubgroupInfo(sectionOrder, subgroupOrder) : getSectionInfo(sectionOrder),
    getOrder(userId)
  ])

  const totalPages = Math.ceil(products.length / PAGE_SIZE) || 1
  const pageProds  = products.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const secName    = (info as Record<string,string>)?.section_name ?? ''
  const sgName     = (info as Record<string,string>)?.subgroup_name ?? ''
  const isVat      = (info as Record<string,boolean>)?.is_vat_included ?? false

  const prodRows = pageProds.map(p => {
    const qty = order[p.id] ?? 0
    const total = qty * p.unit_price
    return {
      type: 'box', layout: 'vertical', margin: 'sm', paddingAll: '8px',
      backgroundColor: qty > 0 ? '#f0fff4' : '#f8f8f8', cornerRadius: '8px',
      contents: [
        // Product name + qty badge
        {
          type: 'box', layout: 'horizontal', alignItems: 'center',
          contents: [
            { type: 'text', text: p.product_name, size: 'sm', flex: 5, wrap: true, color: '#222222', weight: qty > 0 ? 'bold' : 'regular' },
            { type: 'text', text: qty > 0 ? `×${qty}` : '', size: 'sm', flex: 1, align: 'end', color: '#4ade80', weight: 'bold' }
          ]
        },
        // Price + total row
        {
          type: 'box', layout: 'horizontal', margin: 'xs',
          contents: [
            { type: 'text', text: `฿${fmt(p.unit_price)}/ชิ้น`, size: 'xs', flex: 3, color: '#888888' },
            { type: 'text', text: qty > 0 ? `รวม ฿${fmt(total)}` : '', size: 'xs', flex: 3, align: 'end', color: '#4ade80', weight: 'bold' }
          ]
        },
        // Buttons row: ⌨️ ระบุจำนวน + ✕
        {
          type: 'box', layout: 'horizontal', margin: 'sm', spacing: 'sm',
          contents: [
            {
              type: 'button', flex: 4,
              action: { type: 'postback', label: '⌨️ ระบุจำนวน', data: `QI:${p.id}:${sectionOrder}:${subgroupOrder}:${page}` },
              style: 'primary', color: '#9b9484', height: 'sm'
            },
            {
              type: 'button', flex: 1,
              action: { type: 'postback', label: '✕', data: `R:${p.id}` },
              style: 'secondary', height: 'sm'
            }
          ]
        }
      ]
    }
  })

  const navBtns: object[] = []
  if (page > 0)
    navBtns.push({ type: 'button', action: { type: 'postback', label: '← หน้าก่อน', data: `SG:${sectionOrder}:${subgroupOrder}:${page-1}` }, style: 'secondary', height: 'sm', flex: 1 })
  if (page < totalPages - 1)
    navBtns.push({ type: 'button', action: { type: 'postback', label: 'หน้าถัดไป →', data: `SG:${sectionOrder}:${subgroupOrder}:${page+1}` }, style: 'secondary', height: 'sm', flex: 1 })

  const backData = subgroupOrder === 0 ? 'M' : `S:${sectionOrder}`
  const headerBg = isVat ? '#9b9484' : '#4ade80'
  const title    = sgName ? `${secName} › ${sgName}` : secName

  return {
    type: 'flex', altText: `${title} — เลือกจำนวน`,
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: headerBg,
        contents: [
          { type: 'text', text: title, color: '#ffffff', weight: 'bold', size: 'sm', wrap: true },
          { type: 'text', text: `หน้า ${page+1}/${totalPages}  ·  กด ⌨️ แล้วพิมพ์จำนวน`, color: '#ffffff99', size: 'xs' }
        ]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs',
        contents: prodRows.length ? prodRows : [{ type: 'text', text: 'ไม่มีสินค้าในหมวดนี้', color: '#aaaaaa' }]
      },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          ...(navBtns.length ? [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: navBtns }] : []),
          { type: 'button', action: { type: 'postback', label: '✅ ยืนยันและกลับ', data: backData }, style: 'primary', color: '#9b9484', height: 'sm' }
        ]
      }
    }
  }
}

async function summaryView(userId: string) {
  const order = await getOrder(userId)
  const ids   = Object.keys(order).map(Number).filter(id => order[id] > 0)

  if (!ids.length) {
    return { type: 'text', text: 'ยังไม่มีรายการสั่งซื้อครับ\nกลับไปเลือกหมวดสินค้าก่อนนะครับ' }
  }

  const { rows: products } = await pool.query(`
    SELECT id, product_name, unit_price, section_name, section_order, is_vat_included
    FROM booking_products WHERE id=ANY($1)
    ORDER BY section_order, subgroup_order, sort_order`, [ids])

  let grayTotal = 0, orangeTotal = 0
  const pMap = Object.fromEntries(products.map(p => [p.id, p]))
  const sections: Record<number, { name: string; items: { name: string; qty: number; total: number }[] }> = {}

  for (const id of ids) {
    const p = pMap[id]
    if (!p) continue
    const qty   = order[id]
    const total = p.unit_price * qty
    if (p.is_vat_included) grayTotal += total
    else orangeTotal += total
    if (!sections[p.section_order]) sections[p.section_order] = { name: p.section_name, items: [] }
    sections[p.section_order].items.push({ name: p.product_name, qty, total })
  }

  const noVat   = grayTotal + orangeTotal
  const withVat = grayTotal + orangeTotal * 1.07

  const bodyContents: object[] = [
    { type: 'box', layout: 'horizontal', contents: [
      { type: 'text', text: 'สินค้า', size: 'xs', color: '#aaaaaa', flex: 5, weight: 'bold' },
      { type: 'text', text: 'จน.', size: 'xs', color: '#aaaaaa', flex: 2, align: 'end', weight: 'bold' },
      { type: 'text', text: 'รวม (฿)', size: 'xs', color: '#aaaaaa', flex: 3, align: 'end', weight: 'bold' }
    ]},
    { type: 'separator' }
  ]

  for (const [, sec] of Object.entries(sections)) {
    bodyContents.push({ type: 'text', text: `— ${sec.name} —`, size: 'xs', color: '#888888', margin: 'md' })
    sec.items.forEach(item => {
      bodyContents.push({
        type: 'box', layout: 'horizontal',
        contents: [
          { type: 'text', text: item.name, size: 'xs', flex: 5, wrap: false, color: '#333333' },
          { type: 'text', text: `×${item.qty}`, size: 'xs', flex: 2, align: 'end', color: '#666666' },
          { type: 'text', text: fmt(item.total), size: 'xs', flex: 3, align: 'end', color: '#4ade80' }
        ]
      })
    })
  }

  bodyContents.push(
    { type: 'separator', margin: 'lg' },
    { type: 'box', layout: 'horizontal', margin: 'sm', contents: [
      { type: 'text', text: '🟠 ไม่มีใบกำกับภาษี', size: 'sm', flex: 5, weight: 'bold', color: '#4ade80' },
      { type: 'text', text: `${fmt(noVat)} ฿`, size: 'sm', flex: 5, align: 'end', weight: 'bold', color: '#4ade80' }
    ]},
    { type: 'box', layout: 'horizontal', contents: [
      { type: 'text', text: '🔘 มีใบกำกับภาษี', size: 'sm', flex: 5, weight: 'bold', color: '#9b9484' },
      { type: 'text', text: `${fmt(withVat)} ฿`, size: 'sm', flex: 5, align: 'end', weight: 'bold', color: '#9b9484' }
    ]}
  )

  return {
    type: 'flex', altText: '🧾 สรุปรายการสั่งซื้อ',
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#9b9484',
        contents: [
          { type: 'text', text: '🧾 สรุปรายการสั่งซื้อ', color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: `${ids.length} รายการ`, color: '#aaffaa', size: 'xs' }
        ]
      },
      body: { type: 'box', layout: 'vertical', spacing: 'xs', contents: bodyContents },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          { type: 'button', action: { type: 'postback', label: '📄 ส่งใบจองเป็นรูปภาพ', data: 'IMG' }, style: 'primary', color: '#1a3a6c', height: 'sm' },
          { type: 'button', action: { type: 'postback', label: '← แก้ไขรายการ', data: 'M' }, style: 'secondary', height: 'sm' },
          { type: 'button', action: { type: 'postback', label: '🗑 ล้างรายการทั้งหมด', data: 'CLEAR' }, style: 'secondary', height: 'sm' }
        ]
      }
    }
  }
}

// ── History / Payment Flex builders ──────────────────────────────────────────

function monthSummaryRows(summary: Record<number, { pending: number; paid: number }>, branchId: number, year: number): object[] {
  const rows: object[] = []
  for (let m = 1; m <= 12; m++) {
    const s = summary[m]
    if (!s || (s.pending === 0 && s.paid === 0)) continue
    const subTexts: object[] = []
    if (s.pending > 0) subTexts.push({ type: 'text', text: `${s.pending} รอชำระ`,   size: 'xs', color: '#f59e0b' })
    if (s.paid    > 0) subTexts.push({ type: 'text', text: `${s.paid} ชำระแล้ว`, size: 'xs', color: '#4ade80' })
    rows.push({
      type: 'box', layout: 'horizontal', margin: 'sm', alignItems: 'center',
      contents: [
        { type: 'text', text: TH_MONTHS[m - 1], size: 'sm', flex: 2, color: '#333333', weight: 'bold' },
        { type: 'box', flex: 5, layout: 'vertical', contents: subTexts },
        { type: 'button', flex: 2,
          action: { type: 'postback', label: 'ดู', data: `MON:${branchId}:${m}:${year}` },
          style: 'secondary', height: 'sm' }
      ]
    })
  }
  return rows
}

async function historyView(branchId: number, branchName: string): Promise<object> {
  const year    = new Date().getFullYear()
  const summary = await getMonthlySummary(branchId, year)
  const rows    = monthSummaryRows(summary, branchId, year)
  return {
    type: 'flex', altText: `📊 ประวัติรายเดือน — ${branchName}`,
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#9b9484',
        contents: [
          { type: 'text', text: '📊 ประวัติรายเดือน', color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: `${branchName} · ${year + 543}`, color: '#aaffaa', size: 'xs' }
        ]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px',
        contents: rows.length
          ? rows
          : [{ type: 'text', text: 'ยังไม่มีประวัติการสั่งซื้อ', color: '#aaaaaa', size: 'sm' }]
      }
    }
  }
}

async function paymentView(branchId: number, branchName: string, userId: string): Promise<object> {
  const [pending, rawSel, storeSlips, held] = await Promise.all([
    getPendingOrders(branchId),
    getPaySelection(userId),
    // สลิปหักค่าของ: applied=false, category != 'vat'
    pool.query(`
      SELECT id, amount::float, account_name, slip_date
      FROM slips
      WHERE branch_id=$1 AND status='confirmed' AND applied=false AND category != 'vat'
      ORDER BY created_at ASC
    `, [branchId]).then(r => r.rows),
    getHeldOrders(branchId),
  ])

  // Helper: จำนวนวันที่พักมาแล้ว
  const daysSince = (dt: string | Date) => {
    const ms = Date.now() + 7 * 3600 * 1000 - new Date(dt).getTime()
    return Math.floor(ms / 86400000)
  }

  if (!pending.length && !held.length) {
    return {
      type: 'flex', altText: '✅ ไม่มียอดค้างชำระ',
      contents: {
        type: 'bubble',
        body: {
          type: 'box', layout: 'vertical', paddingAll: '20px',
          contents: [
            { type: 'text', text: '✅ ชำระครบแล้ว', weight: 'bold', size: 'lg', color: '#4ade80' },
            { type: 'text', text: `${branchName} ไม่มียอดค้างชำระ`, size: 'sm', color: '#666666', margin: 'sm' }
          ]
        }
      }
    }
  }

  const pendingNos  = new Set(pending.map((o: Record<string, string>) => o.order_no))
  const selectedSet = new Set(rawSel.filter(no => pendingNos.has(no)))
  const totalAll    = pending.reduce((s: number, o: Record<string, number>) => s + (o.total_amount ?? 0), 0)
  const totalSel    = pending
    .filter((o: Record<string, string>) => selectedSet.has(o.order_no))
    .reduce((s: number, o: Record<string, number>) => s + (o.total_amount ?? 0), 0)
  const selCount = selectedSet.size

  const orderRows = pending.map((o: Record<string, string | number>) => {
    const isSel = selectedSet.has(String(o.order_no))
    return {
      type: 'box', layout: 'horizontal', margin: 'xs', paddingAll: '8px',
      backgroundColor: isSel ? '#fff1f2' : '#fafafa', cornerRadius: '6px',
      contents: [
        { type: 'box', flex: 6, layout: 'vertical', justifyContent: 'center', contents: [
          { type: 'text', text: `#${o.order_no}`, size: 'xs', weight: 'bold', color: isSel ? '#dc2626' : '#333333' },
          { type: 'text', text: fmtDateShortLine(String(o.created_at)), size: 'xs', color: '#aaaaaa' }
        ]},
        { type: 'text', text: `฿${fmt(Number(o.total_amount))}`, size: 'xs', flex: 4, align: 'end',
          color: isSel ? '#dc2626' : '#f59e0b', weight: 'bold' },
        { type: 'button', flex: 2,
          action: { type: 'postback', label: isSel ? '✔' : '○', data: `PAY_TOGGLE:${branchId}:${o.order_no}` },
          style: isSel ? 'primary' : 'secondary', color: isSel ? '#ef4444' : undefined, height: 'sm' }
      ]
    }
  })

  const summaryBox = {
    type: 'box', layout: 'horizontal', margin: 'md', paddingAll: '10px',
    backgroundColor: '#f9fafb', cornerRadius: '8px',
    contents: [
      { type: 'box', flex: 6, layout: 'vertical', contents: [
        { type: 'text', text: selCount > 0 ? `เลือก ${selCount} ใบ` : 'ยังไม่ได้เลือก', size: 'sm', weight: 'bold', color: selCount > 0 ? '#dc2626' : '#888888' },
        { type: 'text', text: `ทั้งหมด ${pending.length} ใบ · ฿${fmt(totalAll)}`, size: 'xs', color: '#888888', margin: 'xs' }
      ]},
      { type: 'text', text: selCount > 0 ? `฿${fmt(totalSel)}` : '-', size: 'lg', flex: 4, align: 'end', weight: 'bold', color: '#dc2626' }
    ]
  }

  const footerBtns: object[] = [
    {
      type: 'box', layout: 'horizontal', spacing: 'sm',
      contents: [
        { type: 'button', flex: 1, action: { type: 'postback', label: '✔ ทั้งหมด', data: `PAY_SELECTALL:${branchId}` }, style: 'secondary', height: 'sm' },
        { type: 'button', flex: 1, action: { type: 'postback', label: '○ ล้าง', data: `PAY_CLEARSEL:${branchId}` }, style: 'secondary', height: 'sm' }
      ]
    }
  ]

  if (selCount > 0 && process.env.PROMPTPAY_ID) {
    footerBtns.push({
      type: 'button',
      action: { type: 'postback', label: `💳 สร้าง QR ฿${fmt(totalSel)} (${selCount} ใบ)`, data: `PAY_QR:${branchId}` },
      style: 'primary', color: '#dc2626', height: 'sm'
    })
  } else if (selCount > 0) {
    footerBtns.push({ type: 'text', text: '⚠️ ยังไม่ได้ตั้งค่า PROMPTPAY_ID', size: 'xs', color: '#dc2626', align: 'center', margin: 'sm' })
  }

  footerBtns.push({ type: 'button', action: { type: 'postback', label: '← กลับ', data: `HIST:${branchId}` }, style: 'secondary', height: 'sm' })

  return {
    type: 'flex', altText: `💳 เลือกยอดชำระ — ${branchName}`,
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#9b9484',
        contents: [
          { type: 'text', text: '💳 เลือกยอดที่ต้องการชำระ', color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: branchName, color: '#aaffaa', size: 'xs' }
        ]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px',
        contents: [
          // เครดิตหักค่าของ (สลิป STORE ที่ยังไม่ได้ใช้)
          ...(storeSlips.length > 0 ? [
            {
              type: 'box', layout: 'vertical', backgroundColor: '#fff7ed',
              cornerRadius: '8px', paddingAll: '8px',
              contents: [
                { type: 'text', text: `💰 เครดิตหักค่าของ (${storeSlips.length} รายการ)`, size: 'xs', weight: 'bold', color: '#b45309' },
                ...storeSlips.map((s: Record<string, string | number>) => ({
                  type: 'box', layout: 'horizontal', margin: 'xs',
                  contents: [
                    { type: 'text', text: String(s.account_name ?? '-'), size: 'xxs', flex: 1, color: '#555555' },
                    { type: 'text', text: `฿${fmt(Number(s.amount))}`, size: 'xxs', flex: 0, color: '#b45309', weight: 'bold', align: 'end' },
                  ]
                })),
                {
                  type: 'box', layout: 'horizontal', margin: 'xs',
                  contents: [
                    { type: 'text', text: 'รวมเครดิต', size: 'xxs', flex: 1, color: '#b45309', weight: 'bold' },
                    { type: 'text', text: `฿${fmt(storeSlips.reduce((s: number, r: Record<string, number>) => s + (r.amount ?? 0), 0))}`, size: 'xs', flex: 0, color: '#b45309', weight: 'bold', align: 'end' },
                  ]
                }
              ]
            },
            { type: 'separator', margin: 'sm' },
          ] : []),
          // ⏸ หมวดบิลพักรอรับ/ส่ง
          ...(held.length > 0 ? [
            { type: 'separator', margin: 'sm' },
            {
              type: 'box', layout: 'vertical', backgroundColor: '#f0f4ff',
              cornerRadius: '8px', paddingAll: '8px', margin: 'sm',
              contents: [
                { type: 'text', text: `⏸ รอรับ/ส่ง (${held.length} ใบ — ไม่นับยอดค้าง)`, size: 'xs', weight: 'bold', color: '#4f46e5' },
                ...held.map((o: Record<string, string | number>) => {
                  const days = daysSince(String(o.hold_at ?? o.created_at))
                  const overdue = days > 30
                  return {
                    type: 'box', layout: 'horizontal', margin: 'xs', paddingAll: '6px',
                    backgroundColor: overdue ? '#fff1f2' : '#ffffff', cornerRadius: '4px',
                    contents: [
                      { type: 'box', flex: 1, layout: 'vertical', contents: [
                        { type: 'text', text: `#${o.order_no}`, size: 'xs', weight: 'bold', color: overdue ? '#dc2626' : '#4f46e5' },
                        { type: 'text', text: `พักมา ${days} วัน${overdue ? ' ⚠️' : ''}`, size: 'xxs', color: overdue ? '#dc2626' : '#888888' },
                      ]},
                      { type: 'text', text: `฿${fmt(Number(o.total_amount))}`, size: 'xs', flex: 0, align: 'end', color: '#4f46e5', weight: 'bold' }
                    ]
                  }
                }),
              ]
            },
          ] : []),
          { type: 'separator', margin: 'sm' },
          { type: 'text', text: 'กด ○ เพื่อเลือก · กด ✔ เพื่อยกเลิกการเลือก', size: 'xs', color: '#888888' },
          { type: 'separator', margin: 'sm' },
          ...orderRows,
          { type: 'separator', margin: 'md' },
          summaryBox
        ]
      },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', contents: footerBtns }
    }
  }
}

async function monthDetailView(branchId: number, branchName: string, month: number, year: number): Promise<object> {
  const orders = await getMonthOrders(branchId, year, month)
  const orderRows = orders.map((o: Record<string, string | number>) => ({
    type: 'box', layout: 'horizontal', margin: 'sm', paddingAll: '6px',
    backgroundColor: o.payment_status === 'paid' ? '#f0fff4' : '#fffbeb', cornerRadius: '4px',
    contents: [
      { type: 'box', flex: 5, layout: 'vertical', contents: [
        { type: 'text', text: `#${o.order_no}`, size: 'xs', color: '#333333', weight: 'bold' },
        { type: 'text', text: fmtDateShortLine(String(o.created_at)), size: 'xs', color: '#aaaaaa' },
        ...(o.payment_status === 'paid'
          ? [{ type: 'text', text: `ชำระ ${fmtDateShortLine(String(o.updated_at))}`, size: 'xs', color: '#4ade80' }]
          : [])
      ]},
      { type: 'box', flex: 3, layout: 'vertical', alignItems: 'flex-end', contents: [
        { type: 'text', text: `฿${fmt(Number(o.total_amount))}`, size: 'xs', align: 'end', weight: 'bold',
          color: o.payment_status === 'paid' ? '#4ade80' : '#f59e0b' },
        { type: 'text', text: o.payment_status === 'paid' ? '✓ ชำระแล้ว' : 'รอชำระ', size: 'xs', align: 'end',
          color: o.payment_status === 'paid' ? '#4ade80' : '#f59e0b' }
      ]}
    ]
  }))
  return {
    type: 'flex', altText: `📋 ${TH_MONTHS[month - 1]} ${year + 543} — ${branchName}`,
    contents: {
      type: 'bubble', size: 'giga',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#9b9484',
        contents: [
          { type: 'text', text: `📋 ${TH_MONTHS[month - 1]} ${year + 543}`, color: '#ffffff', weight: 'bold', size: 'md' },
          { type: 'text', text: branchName, color: '#aaffaa', size: 'xs' }
        ]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '12px',
        contents: orders.length
          ? [
              { type: 'text', text: `${orders.length} ใบจอง`, size: 'xs', color: '#888888' },
              { type: 'separator', margin: 'sm' },
              ...orderRows
            ]
          : [{ type: 'text', text: 'ไม่มีรายการในเดือนนี้', color: '#aaaaaa', size: 'sm' }]
      },
      footer: {
        type: 'box', layout: 'vertical', paddingAll: '12px',
        contents: [{ type: 'button', action: { type: 'postback', label: '← กลับ', data: `HIST:${branchId}` }, style: 'secondary', height: 'sm' }]
      }
    }
  }
}

// ── Helper: set branch_id on slip if still NULL (postback context) ────────────

async function ensureSlipBranch(slipId: number, source?: Record<string, string>): Promise<number | null> {
  if (!source?.groupId) return null
  const { rows: d } = await pool.query('SELECT id FROM branches WHERE line_group_id=$1 LIMIT 1', [source.groupId])
  if (!d[0]) return null
  await pool.query('UPDATE slips SET branch_id=$1 WHERE id=$2 AND branch_id IS NULL', [d[0].id, slipId])
  saveGroupId(d[0].id, source.groupId)
  return d[0].id
}

// ── Postback handler ──────────────────────────────────────────────────────────

async function handlePostback(data: string, userId: string, replyToken: string, source?: Record<string, string>, params?: Record<string, string>) {
  // ── งานรอบบ่าย: PMJ_T:{id}:{truck} เลือกรถ · PMJ_D:{id} เปลี่ยนวัน · PMJ_X:{id} ยกเลิก · PMJ_S:{id} เปิดการ์ด
  if (data.startsWith('PMJ_')) {
    await ensurePmSchema()
    const [kind, idStr, arg] = data.split(':')
    const job = await getJob(Number(idStr))
    if (!job) return reply(replyToken, [{ type: 'text', text: 'ไม่พบงานนี้แล้วครับ' }])
    if (kind === 'PMJ_S') return reply(replyToken, [buildJobCard(job, await dayKm(job.job_date, job.id))])
    if (!await canDispatch(userId)) {
      return reply(replyToken, [{ type: 'text', text: '⛔ ไม่มีสิทธิ์กด\nกดได้เฉพาะคนขับ ผู้จัดการรถ และแอดมิน' }])
    }
    if (job.status === 'cancelled') return reply(replyToken, [{ type: 'text', text: `งาน #${job.id} ถูกยกเลิกไปแล้วครับ` }])
    const name = await getLineDisplayName(userId, source)
    let next = job
    if (kind === 'PMJ_T') {
      const truck = Number(arg)
      if (truck !== 1 && truck !== 2) return
      if (job.status === 'need_coords') return reply(replyToken, [{ type: 'text', text: 'ยังรอพิกัดสถานที่ให้ครบก่อนครับ' }])
      next = (await assignJob(job.id, truck, userId, name)) ?? job
    } else if (kind === 'PMJ_D') {
      const d = params?.date
      if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return
      next = (await setJobDate(job.id, d)) ?? job
    } else if (kind === 'PMJ_X') {
      next = (await cancelJob(job.id, userId, name)) ?? job
    } else return
    return reply(replyToken, [buildJobCard(next, await dayKm(next.job_date, next.id))])
  }

  // ── PMGR_OK:{lineUserId}:{name} — แอดมินยืนยันผู้จัดการรถ ─────────────────
  if (data.startsWith('PMGR_OK:')) {
    if (!await lineAdmin(userId)) return reply(replyToken, [{ type: 'text', text: '⛔ เฉพาะแอดมินกดยืนยันได้' }])
    const rest = data.slice('PMGR_OK:'.length)
    const i = rest.indexOf(':')
    const id = i < 0 ? rest : rest.slice(0, i)
    const nm = i < 0 ? 'ไม่ทราบชื่อ' : rest.slice(i + 1)
    const r = await addPmManager({ id, name: nm })
    if (r.already) return reply(replyToken, [{ type: 'text', text: `${nm} เป็นผู้จัดการรถอยู่แล้วครับ` }])
    return reply(replyToken, [{ type: 'text', text: `✅ ลงทะเบียนผู้จัดการรถแล้ว: ${nm}${r.replaced ? `\n(แทนที่ ${r.replaced.name})` : ''}\nผู้จัดการรถตอนนี้: ${r.list.map(m => m.name).join(', ')}` }])
  }

  // ── STOCK_PRINT:{snap_no} — ส่งลิงก์พิมพ์ฟอร์ม + รอรูป ─────────────────────
  if (data.startsWith('STOCK_PRINT:')) {
    const snap_no  = data.slice('STOCK_PRINT:'.length)
    const printUrl = `${BASE_URL}/stock-print?snap=${snap_no}`
    await setInputState(userId, { type: 'stock_image_wait', snap_no, page: 1 })
    return reply(replyToken, [{
      type: 'flex',
      altText: `🖨️ ปริ้นฟอร์มสต็อค ${snap_no}`,
      contents: {
        type: 'bubble', size: 'micro',
        header: {
          type: 'box', layout: 'horizontal', alignItems: 'center',
          backgroundColor: '#9b9484', paddingAll: '8px',
          contents: [
            { type: 'text', text: '🖨️ ปริ้นฟอร์มสต็อค', color: '#ffffff', weight: 'bold', size: 'sm', flex: 1 },
            { type: 'text', text: snap_no, color: '#f5f5f4', size: 'xxs', align: 'end', flex: 0 },
          ],
        },
        body: {
          type: 'box', layout: 'vertical', paddingAll: '6px', spacing: 'xs',
          backgroundColor: '#F5EED8',
          contents: [
            { type: 'text', text: 'พิมพ์ → เขียน → ถ่ายรูปแผ่น 1 แล้วแผ่น 2 ส่งในแชทนี้', size: 'xxs', color: '#5a5248', wrap: true },
            {
              type: 'box', layout: 'vertical', marginTop: '6px',
              backgroundColor: '#5a7a5a', cornerRadius: '4px', paddingAll: '6px',
              action: { type: 'uri', uri: printUrl },
              contents: [{ type: 'text', text: '🖨️ เปิดฟอร์มพิมพ์', color: '#ffffff', align: 'center', size: 'xs', weight: 'bold' }],
            },
          ],
        },
      },
    }])
  }

  // ── STOCK_CONFIRM:{snap_no} — ยืนยันบันทึกสต็อค ───────────────────────────
  if (data.startsWith('STOCK_CONFIRM:')) {
    const snap_no = data.slice('STOCK_CONFIRM:'.length)
    await ensureTable()
    const { rows: snapRows } = await pool.query(`SELECT * FROM stock_snapshots WHERE snapshot_no=$1`, [snap_no])
    const snap = snapRows[0]
    if (!snap) return reply(replyToken, [{ type: 'text', text: `❌ ไม่พบรายการ ${snap_no}` }])
    if (snap.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: `✅ ${snap_no}\nบันทึกสต็อคไปแล้วครับ` }])
    }
    if (snap.status === 'cancelled') {
      return reply(replyToken, [{ type: 'text', text: `❌ ${snap_no} ถูกยกเลิกแล้ว` }])
    }

    if (!snap.branch_id) {
      return reply(replyToken, [{ type: 'text', text: `❌ ${snap_no} ไม่มีข้อมูลสาขา ยืนยันไม่ได้` }])
    }

    const quantities:    Record<string, number> = snap.quantities    ?? {}
    const foyQuantities: Record<string, number> = snap.foy_quantities ?? {}
    let itemCount = 0

    // สร้างตาราง branch_stock และ branch_foy_stock ถ้ายังไม่มี
    await pool.query(`
      CREATE TABLE IF NOT EXISTS branch_stock (
        id SERIAL PRIMARY KEY,
        branch_id INT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        product_id INT NOT NULL REFERENCES products_catalog(id) ON DELETE CASCADE,
        quantity INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE (branch_id, product_id)
      )
    `)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS branch_foy_stock (
        id SERIAL PRIMARY KEY,
        branch_id INT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
        paper_stock_id INT NOT NULL REFERENCES paper_stock(id) ON DELETE CASCADE,
        quantity INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE (branch_id, paper_stock_id)
      )
    `)

    for (const [idStr, qty] of Object.entries(quantities)) {
      const q = Number(qty); if (isNaN(q)) continue
      await pool.query(`
        INSERT INTO branch_stock (branch_id, product_id, quantity)
        VALUES ($1, $2, $3)
        ON CONFLICT (branch_id, product_id) DO UPDATE SET quantity=$3, updated_at=NOW()
      `, [snap.branch_id, Number(idStr), q])
      itemCount++
    }
    for (const [idStr, qty] of Object.entries(foyQuantities)) {
      const q = Number(qty); if (isNaN(q)) continue
      await pool.query(`
        INSERT INTO branch_foy_stock (branch_id, paper_stock_id, quantity)
        VALUES ($1, $2, $3)
        ON CONFLICT (branch_id, paper_stock_id) DO UPDATE SET quantity=$3, updated_at=NOW()
      `, [snap.branch_id, Number(idStr), q])
      itemCount++
    }
    await pool.query(`UPDATE stock_snapshots SET status='confirmed', confirmed_at=NOW() WHERE snapshot_no=$1`, [snap_no])

    return reply(replyToken, [{
      type: 'text',
      text: `✅ บันทึกสต็อคเรียบร้อย!\nรหัส: ${snap_no}\nอัปเดต ${itemCount} รายการในระบบแล้วครับ`,
    }])
  }

  // ── STOCK_CANCEL:{snap_no} — ยกเลิก ──────────────────────────────────────
  if (data.startsWith('STOCK_CANCEL:')) {
    const snap_no = data.slice('STOCK_CANCEL:'.length)
    await pool.query(`UPDATE stock_snapshots SET status='cancelled' WHERE snapshot_no=$1`, [snap_no])
    await setInputState(userId, null)
    return reply(replyToken, [{ type: 'text', text: `❌ ยกเลิกการบันทึกสต็อค ${snap_no} แล้วครับ` }])
  }

  // PO_RECEIVE:{id} — เติมสต็อคจาก LINE popup
  if (data.startsWith('PO_RECEIVE:')) {
    const id = parseInt(data.split(':')[1])
    await ensureTable()
    const { rows } = await pool.query('SELECT * FROM po_orders WHERE id = $1', [id])
    const order = rows[0]
    if (!order) return reply(replyToken, [{ type: 'text', text: '❌ ไม่พบใบPO' }])
    if (order.status === 'received') return reply(replyToken, [{ type: 'text', text: `✅ ${order.po_no} รับสินค้าแล้ว` }])

    // Mark as received
    await pool.query(
      `UPDATE po_orders SET status='received', received_at=NOW() WHERE id=$1`,
      [id]
    )
    // Update catalog stock
    const quantities: Record<string, number> = order.quantities ?? {}
    let itemCount = 0
    for (const [idStr, q] of Object.entries(quantities)) {
      if (!q || (q as number) <= 0) continue
      await pool.query(
        `UPDATE products_catalog SET quantity = COALESCE(quantity, 0) + $1, last_added_qty = $1, last_added_at = NOW() WHERE id = $2`,
        [q, Number(idStr)]
      )
      await pool.query(
        `INSERT INTO catalog_stock_log (product_id, action, qty) VALUES ($1, 'po_receive', $2)`,
        [Number(idStr), q]
      )
      itemCount++
    }
    return reply(replyToken, [{
      type: 'text',
      text: `✅ เติมสต็อค ${order.po_no} สำเร็จ!\nอัพเดทสินค้า ${itemCount} รายการเรียบร้อยแล้วครับ`,
    }])
  }

  // MENU
  if (data === 'M') {
    return reply(replyToken, [OLD_BOOKING_CLOSED_MSG])
  }

  // CONFIRM
  if (data === 'C') {
    return reply(replyToken, [OLD_BOOKING_CLOSED_MSG])
  }

  // CLEAR
  if (data === 'CLEAR') {
    await saveOrder(userId, {})
    return reply(replyToken, [OLD_BOOKING_CLOSED_MSG])
  }

  // IMAGE
  if (data === 'IMG') {
    return reply(replyToken, [OLD_BOOKING_CLOSED_MSG])
  }

  // SECTION: S:{n}
  if (data.startsWith('S:') || data.startsWith('SG:') || data.startsWith('A:') ||
      data.startsWith('R:') || data.startsWith('QI:')) {
    return reply(replyToken, [OLD_BOOKING_CLOSED_MSG])
  }

  // HOLD_ORDER:{orderNo}:{reason} — admin พักบิล
  if (data.startsWith('HOLD_ORDER:')) {
    const parts   = data.split(':')
    const orderNo = parts[1]
    const reason  = parts.slice(2).join(':') || 'รอนัดส่ง'
    const { rows: br } = await pool.query(
      `SELECT b.id, b.name FROM booking_orders o JOIN branches b ON b.id=o.branch_id WHERE o.order_no=$1`, [orderNo]
    )
    await pool.query(`
      UPDATE booking_orders SET is_on_hold=true, hold_reason=$1, hold_at=NOW(), hold_by='LINE admin', updated_at=NOW()
      WHERE order_no=$2
    `, [reason, orderNo])
    await pool.query(`INSERT INTO booking_order_hold_log (order_no,action,reason,acted_by) VALUES ($1,'hold',$2,'LINE admin')`, [orderNo, reason])
    const branchName = br[0]?.name ?? 'สาขา'
    return reply(replyToken, [{ type: 'text', text: `⏸ พักบิล #${orderNo} แล้ว\n${branchName}\nเหตุผล: ${reason}\n\nบิลนี้จะไม่นับในยอดค้างและจะไม่ระงับการจอง` }])
  }

  // RESUME_ORDER:{orderNo} — admin ยืนยันส่งของแล้ว → ยกเลิกพักบิล
  if (data.startsWith('RESUME_ORDER:')) {
    const orderNo = data.split(':')[1]
    const today = new Date(Date.now() + 7 * 3600 * 1000)
    const billingStart = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`
    const { rows: br } = await pool.query(
      `SELECT b.name FROM booking_orders o JOIN branches b ON b.id=o.branch_id WHERE o.order_no=$1`, [orderNo]
    )
    await pool.query(`
      UPDATE booking_orders SET is_on_hold=false, hold_reason=NULL, billing_start_date=$1, expected_delivery_date=NULL, updated_at=NOW()
      WHERE order_no=$2
    `, [billingStart, orderNo])
    await pool.query(`INSERT INTO booking_order_hold_log (order_no,action,acted_by,billing_start_date) VALUES ($1,'resume','LINE admin',$2)`, [orderNo, billingStart])
    const branchName = br[0]?.name ?? 'สาขา'
    return reply(replyToken, [{ type: 'text', text: `▶️ ส่งของแล้ว #${orderNo}\n${branchName}\n\nเริ่มนับกติกาวันพุธจาก ${billingStart} ครับ` }])
  }

  // HIST: monthly history for a branch
  if (data.startsWith('HIST:')) {
    const branchId = parseInt(data.split(':')[1])
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    return reply(replyToken, [await historyView(branchId, br[0]?.name ?? `สาขา #${branchId}`)])
  }

  // PAYVIEW: show selectable pending orders
  if (data.startsWith('PAYVIEW:')) {
    const branchId = parseInt(data.split(':')[1])
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    const branchName = br[0]?.name ?? `สาขา #${branchId}`
    // เช็ค 30-day alert สำหรับบิลที่พักนานเกินไป
    const { rows: longHeld } = await pool.query(`
      SELECT order_no, hold_at,
             EXTRACT(DAY FROM (NOW() AT TIME ZONE 'Asia/Bangkok') - hold_at)::int AS hold_days
      FROM booking_orders
      WHERE branch_id=$1 AND is_on_hold=true AND status!='cancelled'
        AND hold_at < NOW() - INTERVAL '30 days'
    `, [branchId])
    const msgs: object[] = [await paymentView(branchId, branchName, userId)]
    if (longHeld.length > 0) {
      msgs.unshift({
        type: 'text',
        text: `⚠️ แจ้งเตือน: ${branchName} มีบิลพักนานเกิน 30 วัน\n` +
          longHeld.map((r: Record<string, string | number>) =>
            `• #${r.order_no} (${r.hold_days} วัน)`
          ).join('\n')
      })
    }
    return reply(replyToken, msgs.slice(0, 5))
  }

  // PAY_TOGGLE:{branchId}:{orderNo} — อัปเดต DB แล้ว re-render payment view
  if (data.startsWith('PAY_TOGGLE:')) {
    const parts    = data.split(':')
    const branchId = parseInt(parts[1])
    const orderNo  = parts[2]
    const sel      = await getPaySelection(userId)
    await setPaySelection(userId, sel.includes(orderNo) ? sel.filter(s => s !== orderNo) : [...sel, orderNo])
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    return reply(replyToken, [await paymentView(branchId, br[0]?.name ?? `สาขา #${branchId}`, userId)])
  }

  // PAY_SELECTALL:{branchId} — อัปเดต DB แล้ว re-render payment view
  if (data.startsWith('PAY_SELECTALL:')) {
    const branchId = parseInt(data.split(':')[1])
    const pending  = await getPendingOrders(branchId)
    await setPaySelection(userId, pending.map((o: Record<string, string>) => o.order_no))
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    return reply(replyToken, [await paymentView(branchId, br[0]?.name ?? `สาขา #${branchId}`, userId)])
  }

  // PAY_CLEARSEL:{branchId} — อัปเดต DB แล้ว re-render payment view
  if (data.startsWith('PAY_CLEARSEL:')) {
    const branchId = parseInt(data.split(':')[1])
    await setPaySelection(userId, [])
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    return reply(replyToken, [await paymentView(branchId, br[0]?.name ?? `สาขา #${branchId}`, userId)])
  }

  // PAY_QR:{branchId} — generate PromptPay QR for selected orders
  if (data.startsWith('PAY_QR:')) {
    const branchId = parseInt(data.split(':')[1])
    const promptPayId = process.env.PROMPTPAY_ID
    console.log('[PAY_QR] PROMPTPAY_ID set:', !!promptPayId, '| length:', promptPayId?.length ?? 0, '| PROMPTPAY_NAME:', process.env.PROMPTPAY_NAME)
    if (!promptPayId) return reply(replyToken, [{ type: 'text', text: '⚠️ ยังไม่ได้ตั้งค่า PROMPTPAY_ID' }])

    const [pending, sel] = await Promise.all([getPendingOrders(branchId), getPaySelection(userId)])
    const pendingNos = new Set(pending.map((o: Record<string, string>) => o.order_no))
    const validSel   = sel.filter(no => pendingNos.has(no))
    const selOrders  = pending.filter((o: Record<string, string>) => validSel.includes(o.order_no))
    const total      = selOrders.reduce((s: number, o: Record<string, number>) => s + (o.total_amount ?? 0), 0)

    if (!total) return reply(replyToken, [{ type: 'text', text: '⚠️ ยังไม่ได้เลือกรายการ กด ○ เพื่อเลือกก่อนครับ' }])

    const qrUrl   = promptPayQrUrl(promptPayId, total)
    const orderNos = selOrders.map((o: Record<string, string>) => `#${o.order_no}`).join(', ')
    console.log('[PAY_QR] total:', total, '| qrUrl:', qrUrl)

    return reply(replyToken, [
      { type: 'image', originalContentUrl: qrUrl, previewImageUrl: qrUrl },
      { type: 'text', text: `💳 PromptPay\n฿${fmt(total)}\n\nรายการ: ${orderNos}\n\nสแกน QR โอนเงินได้เลยครับ\nเสร็จแล้วส่งสลิปในกลุ่มนี้` }
    ])
  }

  // QTYPE:full|pool:{branchId} — การ์ดตารางคิวรถ
  if (data.startsWith('QTYPE:')) {
    const [, typ, bid] = data.split(':')
    const branchId = parseInt(bid)
    const { rows: br } = await pool.query('SELECT id, name FROM branches WHERE id=$1', [branchId])
    if (!br[0]) return reply(replyToken, [{ type: 'text', text: '❌ ไม่พบสาขา' }])
    return reply(replyToken, [await buildQueueSlotCard(br[0], typ === 'full' ? 'full' : 'pool')])
  }

  // QR_OLD:{branchId} — QR ชำระยอดค้างเก่า (เกิน 2 สัปดาห์) · ไม่หักค่าของ · ใช้ยอดที่เหลือหลังจ่ายบางส่วน
  if (data.startsWith('QR_OLD:')) {
    const branchId = parseInt(data.split(':')[1])
    const promptPayId = process.env.PROMPTPAY_ID
    if (!promptPayId) return reply(replyToken, [{ type: 'text', text: '⚠️ ยังไม่ได้ตั้งค่า PROMPTPAY_ID' }])
    const old = await getOldPendingOrders(branchId, getWeekStartDate(2))
    const total = Math.round(old.reduce((s, o) => s + o.remaining, 0) * 100) / 100
    if (!total) return reply(replyToken, [{ type: 'text', text: '✅ ไม่มียอดค้างเก่าแล้วครับ' }])
    const qrUrl = promptPayQrUrl(promptPayId, total)
    const orderNos = old.map(o => `#${o.order_no}`).join(', ')
    return reply(replyToken, [
      { type: 'image', originalContentUrl: qrUrl, previewImageUrl: qrUrl },
      { type: 'text', text: `💳 PromptPay — ค้างชำระเก่า (เกิน 2 สัปดาห์)\n฿${fmt(total)}\n\nรายการ: ${orderNos}\n\nสแกน QR โอนเงินได้เลยครับ\nเสร็จแล้วส่งสลิปในกลุ่มนี้` },
    ])
  }

  // QR_LAST:{branchId} / QR_NOW:{branchId} — QR ชำระยอดค้างสัปดาห์ที่แล้ว/นี้
  if (data.startsWith('QR_LAST:') || data.startsWith('QR_NOW:')) {
    const isLast   = data.startsWith('QR_LAST:')
    const branchId = parseInt(data.split(':')[1])
    const promptPayId = process.env.PROMPTPAY_ID
    if (!promptPayId) return reply(replyToken, [{ type: 'text', text: '⚠️ ยังไม่ได้ตั้งค่า PROMPTPAY_ID' }])

    const orders = isLast ? await getLastWeekOrders(branchId) : await getCurrentWeekOrders(branchId)
    const pending = orders.filter((o: {payment_status: string}) => o.payment_status !== 'paid')
    const total   = pending.reduce((s: number, o: {total_amount: number}) => s + Number(o.total_amount), 0)

    if (!total) return reply(replyToken, [{ type: 'text', text: `✅ ${isLast ? 'สัปดาห์ที่แล้ว' : 'สัปดาห์นี้'} ไม่มียอดค้างชำระครับ` }])

    // คำนวณ cross-week credit allocation (logic เดียวกับ popup)
    const [qrThisSlips, qrLastSlips, qrLastOrders] = await Promise.all([
      getWeekSlips(branchId, 0),
      getWeekSlips(branchId, 1),
      getLastWeekOrders(branchId),
    ])
    const qrLastPending      = qrLastOrders
      .filter((o: {payment_status: string}) => o.payment_status !== 'paid')
      .reduce((s: number, o: {total_amount: number}) => s + Number(o.total_amount), 0)
    const qrLastNetAfterOwn  = Math.max(0, qrLastPending - qrLastSlips.storeTotal)
    const qrLastExcess       = Math.max(0, qrLastSlips.storeTotal - qrLastPending)
    const qrThisForLast      = Math.min(qrThisSlips.storeTotal, qrLastNetAfterOwn)
    const qrThisRemaining    = Math.max(0, qrThisSlips.storeTotal - qrThisForLast)

    const netTotal = isLast
      ? Math.max(0, total - qrLastSlips.storeTotal - qrThisForLast)
      : Math.max(0, total - qrThisRemaining - qrLastExcess)
    const weekLabel = isLast ? 'สัปดาห์ที่แล้ว' : 'สัปดาห์นี้'
    const orderNos  = pending.map((o: {order_no: string}) => `#${o.order_no}`).join(', ')

    if (netTotal === 0) {
      return reply(replyToken, [{
        type: 'text',
        text: `✅ ${weekLabel} ยอดค้าง ฿${fmt(total)} ถูกหักครบด้วยเครดิตหักค่าของแล้วครับ`,
      }])
    }

    const qrUrl = promptPayQrUrl(promptPayId, netTotal)
    const creditUsed = total - netTotal
    const creditNote = creditUsed > 0 ? `\n(ยอดเต็ม ฿${fmt(total)} หักค่าของ ฿${fmt(creditUsed)})` : ''

    return reply(replyToken, [
      { type: 'image', originalContentUrl: qrUrl, previewImageUrl: qrUrl },
      { type: 'text', text: `💳 PromptPay — ${weekLabel}\n฿${fmt(netTotal)}${creditNote}\n\nรายการ: ${orderNos}\n\nสแกน QR โอนเงินได้เลยครับ\nเสร็จแล้วส่งสลิปในกลุ่มนี้` },
    ])
  }

  // PAYCONFIRM: mark all pending orders paid (admin only via LINE user_id)
  if (data.startsWith('PAYCONFIRM:')) {
    const branchId = parseInt(data.split(':')[1])
    const { rows: adminCheck } = await pool.query(`
      SELECT 1 FROM branch_phones
      WHERE line_user_id=$1 AND branch_id=$2 AND is_admin=true LIMIT 1
    `, [userId, branchId])
    if (!adminCheck.length) {
      return reply(replyToken, [{
        type: 'text',
        text: '❌ ไม่มีสิทธิ์ชำระเงิน\nกรุณาลงทะเบียนเบอร์ Admin ก่อน\nพิมพ์: ลงทะเบียน [เบอร์โทร]'
      }])
    }
    const { rowCount } = await pool.query(`
      UPDATE booking_orders SET payment_status='paid', updated_at=NOW()
      WHERE branch_id=$1 AND payment_status != 'paid'
    `, [branchId])
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    const branchName = br[0]?.name ?? `สาขา #${branchId}`
    const stillBlocked = await checkBlockedFromDB(branchId)
    const msgs: object[] = [{
      type: 'text',
      text: `✅ บันทึกชำระเงินสำเร็จ!\n${branchName}\nอัปเดต ${rowCount} ใบจองแล้วครับ`
    }]
    if (!stillBlocked) {
      msgs.push(buildBookingOpenCard(branchName, `${BASE_URL}/booking2?branch_id=${branchId}&branch_name=${encodeURIComponent(branchName)}&t=${Date.now()}`))
    }
    return reply(replyToken, msgs)
  }

  // MON: month detail view
  if (data.startsWith('MON:')) {
    const [, bId, mStr, yStr] = data.split(':')
    const branchId = parseInt(bId)
    const month    = parseInt(mStr)
    const year     = parseInt(yStr)
    const { rows: br } = await pool.query('SELECT name FROM branches WHERE id=$1', [branchId])
    return reply(replyToken, [await monthDetailView(branchId, br[0]?.name ?? `สาขา #${branchId}`, month, year)])
  }

  // SLIP_CONFIRM:{id}:{type} — confirm slip with category, mark branch orders paid
  if (data.startsWith('SLIP_CONFIRM:')) {
    // เฉพาะ admin เท่านั้นที่ยืนยันได้
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{
        type: 'text',
        text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้\nกรุณาแจ้งผู้ดูแลระบบดำเนินการให้'
      }])
    }

    const parts    = data.split(':')
    const slipId   = parseInt(parts[1])
    const slipType = parts[2] ?? 'other'   // วรวุฒิ | print | pack | bb | กล่อง | other
    const slipTypeLabel = SLIP_TYPE_OPTS.find(o => o.key === slipType)?.label ?? slipType

    // Check if already confirmed
    const { rows: existing } = await pool.query('SELECT status FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', category=$2, applied=true WHERE id=$1 RETURNING branch_id, amount`,
      [slipId, slipType]
    )
    const slipBranchId: number | null = slip?.branch_id ?? null
    const slipAmount: number = parseFloat(slip?.amount ?? '0') || 0

    if (slipBranchId !== null) {
      // หักยอดใบจองค้างชำระจากเก่าสุดก่อน จนหมดยอดสลิป (รองรับหักบางส่วน)
      const { rows: pending } = await pool.query(`
        SELECT id, order_no, total_amount, COALESCE(paid_amount,0)::float AS paid_amount FROM booking_orders
        WHERE branch_id=$1 AND payment_status != 'paid' AND status != 'cancelled'
        ORDER BY created_at ASC
      `, [slipBranchId])
      let left = slipAmount
      for (const o of pending) {
        if (left <= 0) break
        const remaining = (parseFloat(o.total_amount) || 0) - (parseFloat(o.paid_amount) || 0)
        if (remaining <= 0) continue
        if (left >= remaining) {
          await pool.query(
            `UPDATE booking_orders SET payment_status='paid', paid_amount=total_amount, payment_bank=$2, updated_at=NOW() WHERE id=$1`,
            [o.id, slipTypeLabel]
          )
          left -= remaining
        } else {
          await pool.query(
            `UPDATE booking_orders SET paid_amount=COALESCE(paid_amount,0)+$2, updated_at=NOW() WHERE id=$1`,
            [o.id, left]
          )
          left = 0
        }
      }
    }

    const { rows: br } = slipBranchId !== null
      ? await pool.query('SELECT name FROM branches WHERE id=$1', [slipBranchId])
      : { rows: [] as {name:string}[] }
    const branchName = br[0]?.name ?? ''

    const msgs: object[] = [{
      type: 'text',
      text: `🙏 ขอบคุณครับ\nบันทึก${slipTypeLabel} ฿${slipAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })} เรียบร้อย${branchName ? `\nสาขา: ${branchName}` : ''}`
    }]
    if (slipBranchId !== null) {
      const stillBlocked = await checkBlockedFromDB(slipBranchId)
      if (!stillBlocked) {
        msgs.push(buildBookingOpenCard(branchName, `${BASE_URL}/booking2?branch_id=${slipBranchId}&branch_name=${encodeURIComponent(branchName)}`))
      }
    }
    return reply(replyToken, msgs)
  }

  // SLIP_PAY:{id} — ชำระยอดค้าง: ยืนยันสลิป + ปิดบิล + applied=true (เทาในสาขา)
  if (data.startsWith('SLIP_PAY:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้\nกรุณาแจ้งผู้ดูแลระบบดำเนินการให้' }])
    }
    const slipId = parseInt(data.split(':')[1])
    const { rows: existing } = await pool.query('SELECT status FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', applied=true WHERE id=$1 RETURNING branch_id, amount, category`,
      [slipId]
    )
    const slipBranchId: number | null = slip?.branch_id ?? null
    const slipAmount: number = parseFloat(slip?.amount ?? '0') || 0
    if (slipBranchId !== null) {
      const { rows: pending } = await pool.query(`
        SELECT id, total_amount, COALESCE(paid_amount,0)::float AS paid_amount FROM booking_orders
        WHERE branch_id=$1 AND payment_status != 'paid' AND status != 'cancelled'
        ORDER BY created_at ASC
      `, [slipBranchId])
      let left = slipAmount
      for (const o of pending) {
        if (left <= 0) break
        const remaining = (parseFloat(o.total_amount) || 0) - (parseFloat(o.paid_amount) || 0)
        if (remaining <= 0) continue
        if (left >= remaining) {
          await pool.query(
            `UPDATE booking_orders SET payment_status='paid', paid_amount=total_amount, payment_bank='ชำระยอดค้าง', updated_at=NOW() WHERE id=$1`,
            [o.id]
          )
          left -= remaining
        } else {
          await pool.query(
            `UPDATE booking_orders SET paid_amount=COALESCE(paid_amount,0)+$2, updated_at=NOW() WHERE id=$1`,
            [o.id, left]
          )
          left = 0
        }
      }
    }
    const { rows: br } = slipBranchId !== null
      ? await pool.query('SELECT name FROM branches WHERE id=$1', [slipBranchId])
      : { rows: [] as {name:string}[] }
    const branchName = br[0]?.name ?? ''
    const msgs: object[] = [{
      type: 'text',
      text: `✅ บันทึกชำระยอดค้างเรียบร้อย\n฿${slipAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}${branchName ? `\nสาขา: ${branchName}` : ''}`
    }]
    if (slipBranchId !== null) {
      const stillBlocked = await checkBlockedFromDB(slipBranchId)
      if (!stillBlocked) msgs.push(buildBookingOpenCard(branchName, `${BASE_URL}/booking2?branch_id=${slipBranchId}&branch_name=${encodeURIComponent(branchName)}&t=${Date.now()}`))
    }
    return reply(replyToken, msgs)
  }

  // SLIP_STORE:{id} — ไว้หักค่าของ: ยืนยันสลิป แต่ไม่ปิดบิล (available ใน payment modal)
  if (data.startsWith('SLIP_STORE:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้\nกรุณาแจ้งผู้ดูแลระบบดำเนินการให้' }])
    }
    const slipId = parseInt(data.split(':')[1])
    const { rows: existing } = await pool.query('SELECT status FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', applied=false WHERE id=$1 RETURNING branch_id, amount`,
      [slipId]
    )
    let slipBranchId: number | null = slip?.branch_id ?? null
    if (!slipBranchId) slipBranchId = await ensureSlipBranch(slipId, source)
    const slipAmount: number = parseFloat(slip?.amount ?? '0') || 0
    const { rows: br } = slipBranchId !== null
      ? await pool.query('SELECT name FROM branches WHERE id=$1', [slipBranchId])
      : { rows: [] as {name:string}[] }
    const branchName = br[0]?.name ?? ''
    return reply(replyToken, [{
      type: 'text',
      text: `✅ บันทึกยอดไว้หักค่าของเรียบร้อย\n฿${slipAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}${branchName ? `\nสาขา: ${branchName}` : ''}\nสามารถนำยอดนี้ไปหักค่าของได้ในหน้าแจ้งชำระเงิน`
    }])
  }

  // SLIP_CANCEL:{id} — ลบสลิปออก (ไม่ใช่สลิปจริง)
  if (data.startsWith('SLIP_CANCEL:')) {
    const slipId = parseInt(data.split(':')[1])
    try {
      await pool.query(`DELETE FROM slips WHERE id = $1`, [slipId])
    } catch { /* ignore if already gone */ }
    await setInputState(userId, null)
    return reply(replyToken, [{ type: 'text', text: '🗑️ ลบรูปนี้ออกแล้ว (ไม่ใช่สลิปโอนเงิน)' }])
  }

  // SLIP_EDIT:{id}:{field} — ask user to type corrected value
  if (data.startsWith('SLIP_EDIT:')) {
    const parts = data.split(':')
    const slipId = parseInt(parts[1])
    const field  = parts[2] as 'date' | 'account_name' | 'amount'
    const prompts: Record<string, string> = {
      date:         '📅 แก้ไขวันที่โอน\nพิมพ์ในรูปแบบ วว/ดด/ปปปป เช่น 12/09/2026\n(หรือ YYYY-MM-DD ก็ได้)',
      account_name: '👤 แก้ไขชื่อผู้รับ\nพิมพ์ชื่อที่ถูกต้อง',
      amount:       '💰 แก้ไขยอดเงิน\nพิมพ์ตัวเลขเท่านั้น เช่น 22254.10',
    }
    await setInputState(userId, { type: 'slip_edit', slip_id: slipId, field })
    return reply(replyToken, [{ type: 'text', text: prompts[field] ?? 'พิมพ์ข้อมูลใหม่:' }])
  }

  // SLIP_FEE:{id} — บันทึก Fee โดยตรง
  if (data.startsWith('SLIP_FEE:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้' }])
    }
    const slipId = parseInt(data.split(':')[1])
    const { rows: existing } = await pool.query('SELECT status, amount FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', category='fee', applied=false WHERE id=$1 RETURNING amount, branch_id`,
      [slipId]
    )
    const branchIdForFee = slip?.branch_id ?? await ensureSlipBranch(slipId, source)
    const fmtAmt = Number(slip?.amount ?? 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })
    // บันทึก fee ลงในตาราง branch_finance_fee
    if (branchIdForFee) {
      await pool.query(`
        INSERT INTO branch_finance_fee (branch_id, fee, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (branch_id) DO UPDATE SET fee = branch_finance_fee.fee + $2, updated_at = NOW()
      `, [branchIdForFee, Number(slip?.amount ?? 0)]).catch(() => {})
    }
    return reply(replyToken, [{ type: 'text', text: `✅ บันทึก Fee ฿${fmtAmt} เรียบร้อยแล้วครับ` }])
  }

  // SLIP_VAT:{id} — บันทึกค่าแวตโดยตรง (ไม่ผ่านขั้นตอน purpose/type)
  if (data.startsWith('SLIP_VAT:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้' }])
    }
    const slipId = parseInt(data.split(':')[1])
    const { rows: existing } = await pool.query('SELECT status, amount FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', category='vat', applied=false WHERE id=$1 RETURNING amount, branch_id`,
      [slipId]
    )
    if (!slip?.branch_id) await ensureSlipBranch(slipId, source)
    const fmtAmt = Number(slip?.amount ?? 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })
    return reply(replyToken, [{ type: 'text', text: `✅ บันทึกค่าแวต ฿${fmtAmt} เรียบร้อยแล้วครับ` }])
  }

  // SLIP_STORE_DIRECT:{id}:{type} — หักค่าของ + ปลายทางในคลิกเดียว (ข้าม slipTypeCard)
  if (data.startsWith('SLIP_STORE_DIRECT:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้' }])
    }
    const parts    = data.split(':')
    const slipId   = parseInt(parts[1])
    const slipType = parts[2]
    const slipTypeLabel = SLIP_TYPE_OPTS.find(o => o.key === slipType)?.label ?? slipType

    const { rows: existing } = await pool.query('SELECT status FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }

    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', category=$2, applied=false WHERE id=$1 RETURNING branch_id, amount`,
      [slipId, slipType]
    )
    if (!slip?.branch_id) await ensureSlipBranch(slipId, source)
    const slipAmount: number = parseFloat(slip?.amount ?? '0') || 0
    const { rows: br } = slip?.branch_id !== null && slip?.branch_id !== undefined
      ? await pool.query('SELECT name FROM branches WHERE id=$1', [slip.branch_id])
      : { rows: [] as { name: string }[] }
    const branchName = br[0]?.name ?? ''
    return reply(replyToken, [{
      type: 'text',
      text: `✅ บันทึกยอดไว้หักค่าของเรียบร้อย\n${slipTypeLabel}\n฿${slipAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}${branchName ? `\nสาขา: ${branchName}` : ''}`
    }])
  }

  // SLIP_PURPOSE:{id}:{PAY|STORE} — ขั้นตอนที่ 1: เลือกวัตถุประสงค์
  if (data.startsWith('SLIP_PURPOSE:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้\nกรุณาแจ้งผู้ดูแลระบบดำเนินการให้' }])
    }
    const parts   = data.split(':')
    const slipId  = parseInt(parts[1])
    const purpose = parts[2] as 'PAY' | 'STORE'

    const { rows: existing } = await pool.query('SELECT status, amount FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }

    // Store purpose in session with matched order info if PAY
    let matched_order_id: number | undefined
    let matched_order_no: string | undefined
    if (purpose === 'PAY') {
      const slipAmt = parseFloat(existing[0]?.amount ?? '0')
      const { rows: [slip] } = await pool.query('SELECT branch_id FROM slips WHERE id=$1', [slipId])
      let pendingRows: { id: number; order_no: string; total_amount: number; paid_amount: number }[] = []
      if (slip?.branch_id) {
        const res = await pool.query(`
          SELECT id, order_no, total_amount::float, COALESCE(paid_amount,0)::float AS paid_amount FROM booking_orders
          WHERE branch_id=$1 AND payment_status != 'paid' AND status != 'cancelled'
        `, [slip.branch_id])
        pendingRows = res.rows
      } else {
        // ไม่รู้สาขา (สลิปจากกลุ่มกลาง) → ค้นหาทั่วระบบโดยยอดเงิน
        const res = await pool.query(`
          SELECT id, order_no, total_amount::float, COALESCE(paid_amount,0)::float AS paid_amount FROM booking_orders
          WHERE branch_id IS NOT NULL AND payment_status != 'paid' AND status != 'cancelled'
        `)
        pendingRows = res.rows
      }
      const match = pendingRows.find(o => Math.abs((o.total_amount - o.paid_amount) - slipAmt) < 0.01)
      if (match) { matched_order_id = match.id; matched_order_no = match.order_no }
    }
    await setInputState(userId, { type: 'slip_purpose', slip_id: slipId, purpose, matched_order_id, matched_order_no })

    const fmtAmt = Number(existing[0]?.amount ?? 0).toLocaleString('th-TH', { minimumFractionDigits: 2 })
    return reply(replyToken, [slipTypeCard(slipId, purpose, fmtAmt)])
  }

  // SLIP_TYPE:{id}:{type} — ขั้นตอนที่ 2: เลือกประเภทปลายทาง → confirm สมบูรณ์
  if (data.startsWith('SLIP_TYPE:')) {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้นที่สามารถยืนยันรับสลิปได้\nกรุณาแจ้งผู้ดูแลระบบดำเนินการให้' }])
    }
    const parts    = data.split(':')
    const slipId   = parseInt(parts[1])
    const slipType = parts[2]
    const slipTypeLabel = SLIP_TYPE_OPTS.find(o => o.key === slipType)?.label ?? slipType

    // ดึง purpose จาก session
    const state = await getInputState(userId)
    if (!state || state.type !== 'slip_purpose' || state.slip_id !== slipId) {
      return reply(replyToken, [{ type: 'text', text: '⚠️ กรุณาเลือกวัตถุประสงค์ (ชำระยอดตามบิล หรือ ไว้หักค่าของ) ก่อนครับ' }])
    }
    const { purpose, matched_order_id } = state

    const { rows: existing } = await pool.query('SELECT status FROM slips WHERE id=$1', [slipId])
    if (existing[0]?.status === 'confirmed') {
      await setInputState(userId, null)
      return reply(replyToken, [{ type: 'text', text: '✅ ดำเนินการไปแล้วครับ' }])
    }

    const applied = purpose === 'PAY'
    const { rows: [slip] } = await pool.query(
      `UPDATE slips SET status='confirmed', category=$2, applied=$3 WHERE id=$1 RETURNING branch_id, amount`,
      [slipId, slipType, applied]
    )
    await setInputState(userId, null)

    let slipBranchId: number | null = slip?.branch_id ?? null
    const slipAmount: number = parseFloat(slip?.amount ?? '0') || 0
    const msgs: object[] = []

    // ถ้าสลิปไม่มีสาขา แต่มีใบจองที่ match → ดึงสาขาจากใบจอง แล้วอัพเดทสลิป
    if (!slipBranchId && matched_order_id) {
      const { rows: orderBranch } = await pool.query(
        'SELECT branch_id FROM booking_orders WHERE id=$1', [matched_order_id]
      )
      if (orderBranch[0]?.branch_id) {
        slipBranchId = orderBranch[0].branch_id
        await pool.query('UPDATE slips SET branch_id=$1 WHERE id=$2', [slipBranchId, slipId])
      }
    }

    if (purpose === 'PAY' && slipBranchId !== null) {
      if (matched_order_id) {
        // ตัดใบจองที่ตรงกันโดยตรง (ยอดตรงพอดี → ปิดเลย)
        await pool.query(
          `UPDATE booking_orders SET payment_status='paid', paid_amount=total_amount, payment_bank=$2, updated_at=NOW() WHERE id=$1`,
          [matched_order_id, slipTypeLabel]
        )
      } else {
        // ตัดจากเก่าสุดก่อน รองรับหักบางส่วน
        const { rows: pending } = await pool.query(`
          SELECT id, total_amount, COALESCE(paid_amount,0)::float AS paid_amount FROM booking_orders
          WHERE branch_id=$1 AND payment_status != 'paid' AND status != 'cancelled'
          ORDER BY created_at ASC
        `, [slipBranchId])
        let left = slipAmount
        for (const o of pending) {
          if (left <= 0) break
          const remaining = (parseFloat(o.total_amount) || 0) - (parseFloat(o.paid_amount) || 0)
          if (remaining <= 0) continue
          if (left >= remaining) {
            await pool.query(
              `UPDATE booking_orders SET payment_status='paid', paid_amount=total_amount, payment_bank=$2, updated_at=NOW() WHERE id=$1`,
              [o.id, slipTypeLabel]
            )
            left -= remaining
          } else {
            await pool.query(
              `UPDATE booking_orders SET paid_amount=COALESCE(paid_amount,0)+$2, updated_at=NOW() WHERE id=$1`,
              [o.id, left]
            )
            left = 0
          }
        }
      }
    }

    const { rows: br } = slipBranchId !== null
      ? await pool.query('SELECT name FROM branches WHERE id=$1', [slipBranchId])
      : { rows: [] as {name:string}[] }
    const branchName = br[0]?.name ?? ''
    const purposeLabel = purpose === 'PAY' ? 'ชำระยอดตามบิล' : 'ไว้หักค่าของ'

    msgs.push({
      type: 'text',
      text: `✅ บันทึกสลิปเรียบร้อย\n${slipTypeLabel} — ${purposeLabel}\n฿${slipAmount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}${branchName ? `\nสาขา: ${branchName}` : ''}`
    })

    return reply(replyToken, msgs)
  }

  // ── STOP_DEL:stopId:tripId — คนขับกด ✓ ส่งสำเร็จ ─────────────────────────
  if (data.startsWith('STOP_DEL:')) {
    const parts = data.split(':')
    const stopId = parseInt(parts[1])
    const tripId = parseInt(parts[2])
    if (isNaN(stopId) || isNaN(tripId))
      return reply(replyToken, [{ type: 'text', text: '❌ ข้อมูลไม่ถูกต้อง' }])

    await ensureTable()
    const { rowCount: delCount } = await pool.query(`
      UPDATE delivery_trip_stops
      SET status='delivered', arrived_at=NOW()
      WHERE id=$1 AND status='pending'
    `, [stopId])
    // คิวรถ: ส่งแล้ว → ปลดพักบิล เริ่มคิดเงินวันส่ง
    if (delCount) await onStopDelivered(stopId).catch(e => console.error('[queue delivered]', e))

    // แจ้งสาขา + อัปเดตการ์ด
    const { rows: [info] } = await pool.query(`
      SELECT s.branch_id, t.truck_no
      FROM delivery_trip_stops s
      JOIN delivery_trips t ON t.id = s.trip_id
      WHERE s.id = $1
    `, [stopId])
    if (info) {
      const tn = truckName(info.truck_no)
      notifyBranchArrived(info.branch_id, tn).catch(console.error)
    }

    const trip = await fetchTripFull(tripId)
    if (!trip) return reply(replyToken, [{ type: 'text', text: '✅ บันทึกแล้วครับ' }])
    return reply(replyToken, [buildDriverCardFlex(trip)])
  }

  // ── STOP_SKIP:stopId:tripId:reason — คนขับข้ามสาขา ───────────────────────
  if (data.startsWith('STOP_SKIP:')) {
    const parts = data.split(':')
    const stopId    = parseInt(parts[1])
    const tripId    = parseInt(parts[2])
    const reason    = parts[3] ?? 'other'
    if (isNaN(stopId) || isNaN(tripId))
      return reply(replyToken, [{ type: 'text', text: '❌ ข้อมูลไม่ถูกต้อง' }])

    await ensureTable()
    const { rowCount: skipCount } = await pool.query(`
      UPDATE delivery_trip_stops
      SET status='skipped', skip_reason_code=$1
      WHERE id=$2 AND status='pending'
    `, [reason, stopId])
    // คิวรถ: ส่งไม่สำเร็จ → พักบิลต่อ หารอบถัดไปให้อัตโนมัติ
    if (skipCount) await onStopFailed(stopId).catch(e => console.error('[queue failed]', e))
    // เพิ่ม rescheduled_stop_count ของ trip
    await pool.query(`
      UPDATE delivery_trips
      SET rescheduled_stop_count = rescheduled_stop_count + 1
      WHERE id = $1
    `, [tripId])

    const trip = await fetchTripFull(tripId)
    if (!trip) return reply(replyToken, [{ type: 'text', text: '✅ บันทึกข้ามสาขาแล้วครับ' }])
    return reply(replyToken, [buildDriverCardFlex(trip)])
  }

  // ── DRIVER_CARD:tripId — รีเฟรชการ์ด ─────────────────────────────────────
  if (data.startsWith('DRIVER_CARD:')) {
    const tripId = parseInt(data.split(':')[1])
    await ensureTable()
    const trip = await fetchTripFull(tripId)
    if (!trip) return reply(replyToken, [{ type: 'text', text: '❌ ไม่พบรอบวิ่ง' }])
    return reply(replyToken, [buildDriverCardFlex(trip)])
  }

  // ── BOOK_TRIPS:DATE:SECTIONS ──────────────────────────────────────────────
  if (data.startsWith('BOOK_TRIPS:')) {
    if (!await isLineAdmin(userId, source))
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้น' }])

    await ensureTable()
    // format: BOOK_TRIPS:2026-11-18:1-เช้า:5,3,8:1-บ่าย:2,7:2-เช้า:1,4:2-บ่าย:9
    const parts = data.split(':')
    // parts[0]=BOOK_TRIPS, parts[1]=date, then alternating "truck-round" / "ids,..."
    const targetDate = parts[1]
    if (!targetDate) return reply(replyToken, [{ type: 'text', text: '❌ ข้อมูลไม่ครบ' }])

    // parse sections
    const sections: { truckNo: number; round: string; branchIds: number[] }[] = []
    for (let i = 2; i < parts.length - 1; i += 2) {
      const header = parts[i]   // e.g. "1-เช้า"
      const ids    = parts[i + 1] // e.g. "5,3,8"
      const m = header.match(/^(\d+)-(.+)$/)
      if (!m) continue
      sections.push({
        truckNo:   parseInt(m[1]),
        round:     m[2],
        branchIds: ids.split(',').map(Number).filter(Boolean),
      })
    }

    if (!sections.length) return reply(replyToken, [{ type: 'text', text: '❌ ไม่มีข้อมูลเส้นทาง' }])

    // ตรวจว่ายังไม่มี trip ในวันนี้
    const { rows: existing } = await pool.query(
      `SELECT id, truck_no, round FROM delivery_trips WHERE trip_date=$1 AND status != 'cancelled'`,
      [targetDate]
    )

    // สร้าง trips + stops
    let createdCount = 0
    let skippedCount = 0
    for (const sec of sections) {
      // skip ถ้ามีอยู่แล้ว
      const dup = existing.find(e => e.truck_no === sec.truckNo && e.round === sec.round)
      if (dup) { skippedCount++; continue }
      if (!sec.branchIds.length) continue

      // สร้าง trip
      const { rows: [trip] } = await pool.query(`
        INSERT INTO delivery_trips (truck_no, trip_date, round, created_by)
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `, [sec.truckNo, targetDate, sec.round, 'LINE Bot'])

      // ดึงชื่อสาขา
      const { rows: branchRows } = await pool.query(
        `SELECT id, name FROM branches WHERE id = ANY($1::int[])`,
        [sec.branchIds]
      )
      const branchMap = Object.fromEntries(branchRows.map((b: { id: number; name: string }) => [b.id, b.name]))

      // เพิ่ม stops ตามลำดับ
      for (let order = 0; order < sec.branchIds.length; order++) {
        const bid = sec.branchIds[order]
        const bname = branchMap[bid]
        if (!bname) continue
        await pool.query(`
          INSERT INTO delivery_trip_stops (trip_id, stop_order, branch_id, branch_name, delivery_type, order_nos)
          VALUES ($1, $2, $3, $4, 'รอพ่วง', '{}')
        `, [trip.id, order + 1, bid, bname])
      }
      createdCount++
    }

    const dateLabel = new Date(targetDate + 'T00:00:00').toLocaleDateString('th-TH', {
      weekday: 'long', day: 'numeric', month: 'long',
    })
    const lines = [`✅ บุ๊คคิวรถสำเร็จ — ${dateLabel}`]
    if (createdCount) lines.push(`สร้าง ${createdCount} รอบวิ่งแล้ว`)
    if (skippedCount) lines.push(`ข้าม ${skippedCount} รอบ (มีอยู่แล้ว)`)
    lines.push('\nดูรายละเอียดได้ที่หน้าจัดส่ง → 🚛 รอบวิ่ง')
    return reply(replyToken, [{ type: 'text', text: lines.join('\n') }])
  }
}

// ── คิวรถ: การ์ด ───────────────────────────────────────────────────────────────
async function resolveQueueBranch(source: Record<string, string> | undefined, userId: string): Promise<{ id: number; name: string } | null> {
  if (source?.type === 'group' && source.groupId) {
    const { rows } = await pool.query('SELECT id, name FROM branches WHERE line_group_id=$1 LIMIT 1', [source.groupId])
    if (rows[0]) return rows[0]
    const groupName = await getGroupName(source.groupId)
    if (groupName) {
      const br = await findBranchByGroupName(groupName)
      if (br) { saveGroupId(br.id, source.groupId); return br }
    }
    return null
  }
  const ub = await getBranchFromLineUser(userId)
  return ub ? { id: ub.branch_id, name: ub.branch_name } : null
}

const Q_HEAD = '#9b9484', Q_BG = '#F5EED8'
function queueHeader(title: string, branchName: string) {
  return {
    type: 'box', layout: 'horizontal', alignItems: 'center', backgroundColor: Q_HEAD, paddingAll: '10px', spacing: 'sm',
    contents: [
      { type: 'text', text: title, color: '#ffffff', size: 'sm', flex: 3 },
      { type: 'text', text: branchName, color: '#f5f5f4', size: 'xxs', flex: 3, align: 'end', wrap: false },
    ],
  }
}

function buildQueueTypeCard(b: { id: number; name: string }, notes: string[]) {
  const btn = (label: string, sub: string, data: string) => ({
    type: 'box', layout: 'vertical', flex: 1, backgroundColor: Q_HEAD, cornerRadius: '6px', paddingAll: '8px',
    action: { type: 'postback', data, displayText: label },
    contents: [
      { type: 'text', text: label, size: 'sm', color: '#ffffff', align: 'center' },
      { type: 'text', text: sub, size: 'xxs', color: '#f5f5f4', align: 'center' },
    ],
  })
  return {
    type: 'flex', altText: '🚚 จองรถ — เลือก เต็มคัน หรือ รอพ่วง',
    contents: {
      type: 'bubble', size: 'kilo',
      header: queueHeader('🚚 จองรถ', b.name),
      body: {
        type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'sm', backgroundColor: Q_BG,
        contents: [
          ...(notes.length ? [{
            type: 'box', layout: 'vertical', backgroundColor: '#fff7ed', cornerRadius: '6px', paddingAll: '6px',
            contents: notes.map(n => ({ type: 'text', text: n, size: 'xxs', color: '#c2410c', wrap: true })),
          }] : []),
          { type: 'text', text: 'เลือกแบบจัดส่งก่อน', size: 'xs', color: '#6b6457' },
          { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
            btn('เต็มคัน', `ยอด ${FULL_MIN.toLocaleString('th-TH')}+ ก่อนแวต`, `QTYPE:full:${b.id}`),
            btn('รอพ่วง', `ยอด ${POOL_MIN.toLocaleString('th-TH')}+ ก่อนแวต`, `QTYPE:pool:${b.id}`),
          ] },
          { type: 'text', text: 'รอบเช้า จันทร์–เสาร์ · จองล่วงหน้าได้ 7 วัน · ปิดจองเที่ยงวันก่อนหน้า', size: 'xxs', color: '#9b9484', wrap: true },
        ],
      },
    },
  }
}

async function buildQueueSlotCard(b: { id: number; name: string }, type: QueueType) {
  const view = await getQueueView(b.id, type)
  const ts = Date.now()
  const urlFor = (date: string, truck: number) =>
    `${BASE_URL}/booking2?branch_id=${b.id}&branch_name=${encodeURIComponent(b.name)}&q_date=${date}&q_truck=${truck}&q_type=${type}&t=${ts}`
  const cell = (date: string, s: { truck: number; selectable: boolean; title: string; sub: string; mine: boolean }) => ({
    type: 'box', layout: 'vertical', flex: 4, cornerRadius: '4px', paddingAll: '4px',
    backgroundColor: s.selectable ? '#ffffff' : '#e5e7eb',
    borderWidth: s.selectable ? '1px' : '0px', borderColor: Q_HEAD,
    ...(s.selectable ? { action: { type: 'uri', label: 'เลือก', uri: urlFor(date, s.truck) } } : {}),
    contents: [
      { type: 'text', text: s.title, size: 'xxs', color: s.selectable ? '#374151' : '#9ca3af', wrap: true },
      ...(s.sub ? [{ type: 'text', text: s.sub, size: 'xxs', color: s.selectable ? '#6b6457' : '#9ca3af', wrap: true }] : []),
    ],
  })
  const rows: object[] = [
    { type: 'box', layout: 'horizontal', spacing: 'xs', contents: [
      { type: 'text', text: 'วัน', size: 'xxs', color: '#9b9484', flex: 2 },
      { type: 'text', text: truckName(1), size: 'xxs', color: '#9b9484', flex: 4, align: 'center' },
      { type: 'text', text: truckName(2), size: 'xxs', color: '#9b9484', flex: 4, align: 'center' },
    ] },
  ]
  for (const d of view.days) {
    rows.push({ type: 'box', layout: 'horizontal', spacing: 'xs', margin: 'xs', contents: [
      { type: 'text', text: d.label, size: 'xxs', color: '#374151', flex: 2, gravity: 'center', wrap: true },
      ...d.slots.map(s => cell(d.date, s)),
    ] })
  }
  const anyOpen = view.days.some(d => d.slots.some(s => s.selectable))
  return {
    type: 'flex', altText: `🚚 คิวรถ ${type === 'full' ? 'เต็มคัน' : 'รอพ่วง'}`,
    contents: {
      type: 'bubble', size: 'mega',
      header: queueHeader(`🚚 คิวรถ · ${type === 'full' ? 'เต็มคัน' : 'รอพ่วง'}`, b.name),
      body: {
        type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'none', backgroundColor: Q_BG,
        contents: [
          ...rows,
          { type: 'separator', margin: 'sm', color: '#d1d5db' },
          { type: 'text', margin: 'sm', size: 'xxs', color: anyOpen ? '#9b9484' : '#dc2626', wrap: true,
            text: anyOpen
              ? `กดช่องสีขาวเพื่อเข้าใบจอง${type === 'pool' ? ' · ระยะอ้อมคิดจากพิกัดสาขา (ไม่เกิน 15 กม.)' : ''}`
              : 'สัปดาห์นี้ไม่มีรอบที่เลือกได้ ลองเลือกอีกแบบ หรือติดต่อแอดมิน' },
          ...(type === 'pool' && view.noCoords ? [{ type: 'text', size: 'xxs', color: '#c2410c', wrap: true,
            text: 'ยังไม่มีพิกัดสาขาหรือโกดัง ระบบคำนวณระยะอ้อมไม่ได้ แอดมินจะตรวจเส้นทางให้' }] : []),
        ],
      },
    },
  }
}

// ── รอบบ่าย: ได้พิกัดแล้ว → จำไว้ ถามที่ถัดไป หรือส่งการ์ดงาน ────────────────────
async function pmGotCoords(jobId: number, pt: { lat: number; lng: number }, userId: string, replyToken: string) {
  const before = await refreshJob(jobId)
  if (!before.job || before.job.status === 'cancelled') {
    await setInputState(userId, null)
    return reply(replyToken, [{ type: 'text', text: 'งานนี้ถูกยกเลิกแล้วครับ' }])
  }
  const place = before.missing[0]
  if (place) await savePlace(place.name, pt.lat, pt.lng)
  const { job, missing } = await refreshJob(jobId)
  if (missing.length) {
    await setInputState(userId, { type: 'pm_coords', job_id: jobId, at: Date.now() })
    return reply(replyToken, [
      { type: 'text', text: `✅ บันทึกพิกัด "${place?.name}" แล้ว` },
      askCoordsMessage(missing[0].name, missing.length),
    ])
  }
  await setInputState(userId, null)
  return reply(replyToken, [
    ...(place ? [{ type: 'text', text: `✅ บันทึกพิกัด "${place.name}" แล้ว ครั้งหน้าไม่ต้องส่งอีก` }] : []),
    buildJobCard(job!, await dayKm(job!.job_date, job!.id)),
  ])
}

async function handleLocation(lat: number, lng: number, userId: string, replyToken: string) {
  const st = await getInputState(userId)
  if (!st || st.type !== 'pm_coords' || Date.now() - st.at > 60 * 60_000) return
  return pmGotCoords(st.job_id, { lat, lng }, userId, replyToken)
}

// ── Text handler ──────────────────────────────────────────────────────────────

async function handleText(text: string, userId: string, replyToken: string, source?: Record<string, string>) {
  const t = text.trim().toLowerCase()

  // ── รหัสเข้าสู่ระบบแอดมิน (OTP) ─────────────────────────────────────────────
  // พิมพ์ "รหัส" คำเดียวในแชท 1:1 → ถ้า LINE นี้ผูกกับแอดมิน บอทตอบรหัส 6 หลัก (ตอบกลับ = ไม่กินโควตา LINE)
  // พิมพ์ในกลุ่ม หรือไม่ใช่แอดมิน → เงียบ
  if (t === 'รหัส') {
    if (source?.type !== 'user') return
    const { rows: adm } = await pool.query(
      `SELECT id FROM branch_phones WHERE line_user_id=$1 AND is_admin=true ORDER BY id LIMIT 1`, [userId])
    if (!adm[0]) return
    const key = `pid:${adm[0].id}`
    const { rows: recent } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM branch_otps WHERE phone=$1 AND created_at > NOW() - INTERVAL '10 minutes'`, [key])
    if (recent[0].n >= 5) {
      return reply(replyToken, [{ type: 'text', text: 'ขอรหัสบ่อยเกินไป กรุณารอ 10 นาทีแล้วลองใหม่' }])
    }
    await pool.query(`UPDATE branch_otps SET used=true WHERE phone=$1 AND used=false`, [key])
    const code = String(crypto.randomInt(100000, 1000000))
    await pool.query(`INSERT INTO branch_otps (phone, code, expires_at) VALUES ($1, $2, NOW() + INTERVAL '5 minutes')`, [key, code])
    return reply(replyToken, [{ type: 'text', text: `🔐 รหัสเข้าสู่ระบบแอดมิน\n\n${code}\n\nใช้ได้ 5 นาที ใส่ที่หน้า /admin-login\nอย่าแจ้งรหัสนี้แก่ผู้อื่น` }])
  }

  // Check input state first (slip_edit or product_qty)
  const inputState = await getInputState(userId)

  // ── Slip edit: user typed corrected value ─────────────────────────────────
  if (inputState && inputState.type === 'slip_edit') {
    const { slip_id, field } = inputState
    await setInputState(userId, null)

    if (field === 'amount') {
      const num = parseFloat(text.trim().replace(/,/g, ''))
      if (isNaN(num) || num <= 0) {
        return reply(replyToken, [{ type: 'text', text: '❌ กรุณาพิมพ์ตัวเลขเท่านั้น เช่น 22254.10' }])
      }
      await pool.query(`UPDATE slips SET amount=$1 WHERE id=$2`, [num, slip_id])
    } else if (field === 'date') {
      const iso = parseDateInput(text.trim())
      if (!iso) {
        return reply(replyToken, [{ type: 'text', text: '❌ รูปแบบวันที่ไม่ถูกต้อง\nกรุณาพิมพ์ เช่น 12/09/2026 หรือ 2026-09-12' }])
      }
      await pool.query(`UPDATE slips SET slip_date=$1 WHERE id=$2`, [iso, slip_id])
    } else {
      await pool.query(`UPDATE slips SET account_name=$1 WHERE id=$2`, [text.trim(), slip_id])
    }

    const { rows: [slip] } = await pool.query(
      'SELECT id, amount, account_name, slip_date, created_at FROM slips WHERE id=$1', [slip_id]
    )
    if (!slip) return reply(replyToken, [{ type: 'text', text: '✅ แก้ไขแล้วครับ' }])
    return reply(replyToken, [
      { type: 'text', text: '✅ แก้ไขแล้วครับ กรุณาตรวจสอบอีกครั้ง:' },
      slipConfirmCard(slip)
    ])
  }

  // ── รอบบ่าย: รอพิกัดสถานที่ (พิมพ์ lat,lng หรือวางลิงก์ Google Maps) ─────────
  if (inputState && inputState.type === 'pm_coords') {
    if (Date.now() - inputState.at > 60 * 60_000) {
      await setInputState(userId, null)
    } else if (t === 'ยกเลิก') {
      await setInputState(userId, null)
      await cancelJob(inputState.job_id, userId, await getLineDisplayName(userId, source))
      return reply(replyToken, [{ type: 'text', text: `✕ ยกเลิกงานรอบบ่าย #${inputState.job_id} แล้วครับ` }])
    } else if (!/^รอบบ่าย/.test(text.trim())) {
      const { pt, isLink } = await parseCoordsInput(text)
      if (pt) return pmGotCoords(inputState.job_id, pt, userId, replyToken)
      if (isLink) return reply(replyToken, [{ type: 'text', text: '⚠️ อ่านพิกัดจากลิงก์นี้ไม่ได้\nลองกด "แชร์ตำแหน่ง" แทน หรือพิมพ์พิกัด เช่น 13.7563,100.5018' }])
      // ข้อความอื่น → ทำงานตามปกติ (ยังรอพิกัดอยู่)
    }
  }

  // ── รอบบ่าย/รับ…/ส่ง… — ลงงานรอบบ่าย (พิมพ์ได้ทุกกลุ่ม) ───────────────────
  {
    const pm = parsePmText(text)
    if (pm) {
      if (!pm.ok) return reply(replyToken, [{ type: 'text', text: `❌ ${pm.error}` }])
      const name = await getLineDisplayName(userId, source)
      const { job, missing } = await createJob({ date: pm.date, stops: pm.stops, raw: text.trim(), userId, userName: name, groupId: source?.groupId })
      if (missing.length) {
        await setInputState(userId, { type: 'pm_coords', job_id: job.id, at: Date.now() })
        return reply(replyToken, [askCoordsMessage(missing[0].name, missing.length)])
      }
      return reply(replyToken, [buildJobCard(job, await dayKm(job.job_date, job.id))])
    }
  }

  // ── จองรถบ่าย (คำนี้คำเดียว มีคำอื่นปน = เงียบ) ─────────────────────────────
  if (t.replace(/\s+/g, '') === 'จองรถบ่าย') {
    return reply(replyToken, [await buildPmOverviewCard()])
  }

  // ── ตั้งผู้จัดการรถ — ผู้จัดการขอสิทธิ์กดงานรอบบ่าย แอดมินกดยืนยัน ────────────
  if (t === 'ตั้งผู้จัดการรถ') {
    const name = (await getLineDisplayName(userId, source)) ?? 'ไม่ทราบชื่อ'
    return reply(replyToken, [{
      type: 'flex', altText: `ขอลงทะเบียนผู้จัดการรถ: ${name}`,
      contents: { type: 'bubble', size: 'kilo',
        body: { type: 'box', layout: 'vertical', paddingAll: '12px', spacing: 'sm', backgroundColor: '#fcfaf5', contents: [
          { type: 'text', text: '🌤 ขอลงทะเบียนผู้จัดการรถ', size: 'sm', color: '#5f594d' },
          { type: 'text', text: name, size: 'md', color: '#5f594d', wrap: true },
          { type: 'text', text: 'เมื่อยืนยันแล้ว กดเลือกรถในการ์ดงานรอบบ่ายได้ (ผู้จัดการได้ 2 คน เกินแล้วคนที่ลงไว้นานสุดจะหลุด)', size: 'xxs', color: '#a39c8d', wrap: true },
          { type: 'box', layout: 'vertical', margin: 'md', cornerRadius: '6px', paddingAll: '8px', backgroundColor: '#ebe4d3',
            action: { type: 'postback', data: `PMGR_OK:${userId}:${name.slice(0, 60)}`, displayText: 'ยืนยันผู้จัดการรถ' },
            contents: [{ type: 'text', text: '✅ ยืนยัน (เฉพาะแอดมิน)', size: 'xs', color: '#5f594d', align: 'center' }] },
        ] } },
    }])
  }

  // ── Product qty input: user typed a number after QI: prompt ──────────────
  const numVal = parseFloat(text.trim())
  if (!isNaN(numVal) && numVal > 0 && /^\d+(\.\d+)?$/.test(text.trim())) {
    if (inputState && (!inputState.type || inputState.type === 'product_qty')) {
      // สถานะค้างจากระบบจองเก่า — ล้างทิ้งเงียบ ๆ ไม่ตอบ
      await setInputState(userId, null)
      return
    }
  }

  // ── PO: เฉพาะกลุ่ม CFสั่งเข้าโกดัง — กลุ่มอื่นทุกกลุ่มไม่ตอบสนองเลย ──────────
  if (text.trim().toUpperCase() === 'PO') {
    // ถ้าไม่ได้มาจากกลุ่ม → เงียบ
    if (source?.type !== 'group' || !source.groupId) return
    const grpName = await getGroupName(source.groupId)
    // ถ้าไม่ใช่กลุ่ม CFสั่งเข้าโกดัง → เงียบ ไม่ตอบสนองใดๆ
    if (!grpName || !grpName.includes('CFสั่งเข้าโกดัง')) return

    // บันทึก group ID ไว้สำหรับ push notification จาก /api/po
    await setSetting('warehouse_group_id', source.groupId).catch(() => {})

    const poUrl      = `${BASE_URL}/po?wh=1`
    const restockUrl = `${BASE_URL}/restock`

    // ดึง PO pending ล่าสุด 6 รายการ
    await ensureTable()
    const { rows: pendingPOs } = await pool.query(
      `SELECT id, po_no, supplier, status, ordered_at FROM po_orders
       WHERE status = 'pending' ORDER BY created_at DESC LIMIT 6`
    )

    // สร้าง row สำหรับแต่ละ PO
    const poRows = pendingPOs.map((po: { id: number; po_no: string; supplier: string | null; ordered_at: string | null }) => {
      const statusText  = po.ordered_at ? 'สั่งแล้ว' : 'รอสั่ง'
      const statusColor = po.ordered_at ? '#2e7d32' : '#c62828'
      return {
        type: 'box', layout: 'horizontal',
        spacing: 'xs', paddingAll: '5px',
        backgroundColor: '#ffffff', cornerRadius: '4px',
        margin: 'xs',
        contents: [
          {
            type: 'box', layout: 'vertical', flex: 3,
            justifyContent: 'center',
            action: { type: 'uri', uri: `${BASE_URL}/po/detail?no=${encodeURIComponent(po.po_no)}` },
            contents: [
              { type: 'text', text: po.po_no, size: 'xs', weight: 'bold', color: '#1b5e20' },
              { type: 'text', text: po.supplier ?? '(ไม่ระบุโรงงาน)', size: 'xxs', color: '#666666', wrap: false },
              { type: 'text', text: statusText, size: 'xxs', color: statusColor, weight: 'bold' },
            ],
          },
          {
            type: 'box', layout: 'vertical', flex: 2,
            backgroundColor: '#388e3c', cornerRadius: '4px',
            paddingAll: '4px', justifyContent: 'center',
            action: { type: 'postback', data: `PO_RECEIVE:${po.id}`, displayText: `เติมสต็อค ${po.po_no}` },
            contents: [{ type: 'text', text: 'เติมสต็อค', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }],
          },
        ],
      }
    })

    const listSection = pendingPOs.length === 0
      ? [{ type: 'text', text: 'ไม่มีใบPO รอดำเนินการ', size: 'xs', color: '#888888', align: 'center', margin: 'sm' }]
      : [
          { type: 'text', text: `ใบPO รอดำเนินการ (${pendingPOs.length})`, size: 'xs', color: '#4e7a5e', weight: 'bold', margin: 'sm' },
          ...poRows,
        ]

    return reply(replyToken, [{
      type: 'flex',
      altText: 'ใบPO',
      contents: {
        type: 'bubble',
        size: 'kilo',
        body: {
          type: 'box', layout: 'vertical',
          paddingAll: '8px', spacing: 'none',
          backgroundColor: '#e8f5e9',
          contents: [
            // ปุ่มหลัก
            {
              type: 'box', layout: 'horizontal', spacing: 'sm',
              contents: [
                {
                  type: 'box', layout: 'vertical', flex: 1,
                  backgroundColor: '#4e7a5e', cornerRadius: '4px', paddingAll: '6px',
                  action: { type: 'uri', uri: poUrl },
                  contents: [{ type: 'text', text: 'ออกPO', color: '#ffffff', align: 'center', size: 'xs', weight: 'bold' }],
                },
                {
                  type: 'box', layout: 'vertical', flex: 1,
                  backgroundColor: '#c8e6c9', cornerRadius: '4px', paddingAll: '6px',
                  action: { type: 'uri', uri: restockUrl },
                  contents: [{ type: 'text', text: 'ประวัติ', color: '#2e7d32', align: 'center', size: 'xs', weight: 'bold' }],
                },
              ],
            },
            { type: 'separator', margin: 'sm', color: '#a5d6a7' },
            ...listSection,
          ],
        },
      },
    }])
  }

  // ลงทะเบียน 0xxxxxxxxx — link phone to LINE userId (ต้องเช็กก่อน startsWith)
  if (t === 'ลงทะเบียนออกใบจอง' || t === 'ตั้งกลุ่มออกใบจอง') {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้น' }])
    }
    if (source?.type !== 'group' || !source.groupId) {
      return reply(replyToken, [{ type: 'text', text: '❌ ต้องพิมพ์ในห้องกลุ่มเท่านั้น' }])
    }
    await ensureTable()
    await setSetting('order_notify_group_id', source.groupId)
    return reply(replyToken, [{ type: 'text', text: `✅ บันทึก Group ID แล้ว\n${source.groupId}\n\nกลุ่มนี้จะได้รับแจ้งเตือนเมื่อมีใบจองใหม่ครับ` }])
  }

  // ทดสอบแจ้งเตือนใบจอง
  if (t === 'ทดสอบแจ้งเตือน') {
    if (!await isLineAdmin(userId, source)) {
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้น' }])
    }
    const storedId = await getSetting('order_notify_group_id')
    const LINE_TOKEN_LOCAL = process.env.LINE_CHANNEL_ACCESS_TOKEN
    const info = `Group ID ที่บันทึกไว้:\n${storedId ?? '(ไม่มี)'}\n\nGroup นี้: ${source?.groupId ?? '(DM)'}\nToken: ${LINE_TOKEN_LOCAL ? '✅ มี' : '❌ ไม่มี'}`
    if (storedId && LINE_TOKEN_LOCAL) {
      const pushRes = await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LINE_TOKEN_LOCAL}` },
        body: JSON.stringify({ to: storedId, messages: [{ type: 'text', text: '🔔 ทดสอบแจ้งเตือน — ระบบทำงานปกติ' }] }),
      })
      const pushBody = await pushRes.text().catch(() => '')
      return reply(replyToken, [{ type: 'text', text: `${info}\n\nPush result: ${pushRes.status}\n${pushBody}` }])
    }
    return reply(replyToken, [{ type: 'text', text: info }])
  }

  // ปิดแล้ว: เดิมใครรู้เบอร์แอดมินก็ผูก LINE ตัวเองเป็นแอดมินได้ — ตอนนี้ผูก LINE ID ได้ทางเดียว
  // คือแอดมิน (ล็อกอิน OTP) ตั้งให้ในหน้า "สาขาและตัวแทน" (ให้พนักงานพิมพ์ "ไอดีฉัน" เพื่อดู ID ของตัวเอง)
  if (t.startsWith('ลงทะเบียน')) {
    return reply(replyToken, [{ type: 'text', text: 'คำสั่งนี้ปิดแล้ว\nพิมพ์ "ไอดีฉัน" แล้วส่ง ID ให้แอดมินตั้งในหน้า สาขาและตัวแทน' }])
  }

  if (['ไอดีฉัน', 'id ฉัน', 'myid', 'my id', 'lineid'].includes(t)) {
    const isAdmin = await isLineAdmin(userId, source)
    return reply(replyToken, [{
      type: 'text',
      text: `🪪 LINE User ID ของคุณ:\n${userId}\n\n${isAdmin ? '✅ คุณเป็นแอดมินในระบบแล้ว' : '📋 นำ ID นี้ไปให้แอดมิน\nเพื่อเพิ่มสิทธิ์ในหน้า CF ระบบจัดการข้อมูล\n→ สาขาและตัวแทน → ผู้ใช้งาน → ใส่ LINE ID → ติ๊ก แอดมิน'}`
    }])
  }

  // ── คิวรถ — ปิดชั่วคราว ──────────────────────────────────────────────────────
  // if (t.startsWith('คิวรถ')) { ... }

  // ── ตั้งคนขับ CHAMP/REVO (หรือ CF01/CF02) — ลงทะเบียน LINE ID ของคนขับ ─────────────────────────
  if (t.startsWith('ตั้งคนขับ')) {
    const userInfo = await getBranchFromLineUser(userId)
    if (!await isLineAdmin(userId, source) && !userInfo) {
      return reply(replyToken, [{ type: 'text', text: '❌ ต้องลงทะเบียนในระบบก่อน\nพิมพ์: ลงทะเบียน 0812345678' }])
    }
    const arg = t.replace('ตั้งคนขับ', '').trim().toLowerCase()
    const truckNo = TRUCK_ALIASES[1].some(a => arg.includes(a)) ? 1
                  : TRUCK_ALIASES[2].some(a => arg.includes(a)) ? 2 : null
    if (!truckNo) {
      return reply(replyToken, [{ type: 'text', text: `❌ ระบุรถให้ถูกต้อง\nตัวอย่าง: ตั้งคนขับ CHAMP (${truckName(1)}) หรือ ตั้งคนขับ REVO (${truckName(2)})` }])
    }
    await ensureTable()
    await setSetting(`driver_line_id_truck_${truckNo}`, userId)
    const name = truckName(truckNo)
    return reply(replyToken, [{
      type: 'text',
      text: `✅ ลงทะเบียนคนขับ ${name} แล้วครับ\n\nจากนี้คุณจะได้รับการ์ดคิวรถเมื่อรอบวิ่งเริ่มต้น\nพิมพ์ "คิวฉัน" เพื่อดูรอบวิ่งวันนี้ได้เลยครับ`,
    }])
  }

  // ── คิวฉัน — คนขับขอดูการ์ดรอบวิ่งวันนี้ ────────────────────────────────────
  if (t === 'คิวฉัน' || t === 'คิววันนี้') {
    await ensureTable()
    // หาว่าเป็นคนขับรถคันไหน
    const { rows: s1 } = await pool.query(`SELECT value FROM system_settings WHERE key='driver_line_id_truck_1'`)
    const { rows: s2 } = await pool.query(`SELECT value FROM system_settings WHERE key='driver_line_id_truck_2'`)
    let truckNo: number | null = null
    if (s1[0]?.value === userId) truckNo = 1
    else if (s2[0]?.value === userId) truckNo = 2

    if (!truckNo) {
      return reply(replyToken, [{
        type: 'text',
        text: '❌ ไม่พบข้อมูลคนขับ\nกรุณาพิมพ์ก่อน: ตั้งคนขับ CHAMP (หรือ REVO)',
      }])
    }

    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }) // YYYY-MM-DD
    const { rows: todayTrips } = await pool.query(`
      SELECT id FROM delivery_trips
      WHERE trip_date=$1 AND truck_no=$2 AND status IN ('pending','in_progress')
      ORDER BY round
    `, [today, truckNo])

    if (!todayTrips.length) {
      return reply(replyToken, [{ type: 'text', text: '📭 ยังไม่มีรอบวิ่งสำหรับวันนี้ครับ' }])
    }

    const cards = (await Promise.all(
      todayTrips.map(async (r: { id: number }) => {
        const trip = await fetchTripFull(r.id)
        return trip ? buildDriverCardFlex(trip) : null
      })
    )).filter(Boolean) as object[]

    return reply(replyToken, cards)
  }

  // ── ตั้งโกดัง lat,lng ─────────────────────────────────────────────────────────
  if (t.startsWith('ตั้งโกดัง')) {
    if (!await isLineAdmin(userId, source))
      return reply(replyToken, [{ type: 'text', text: '❌ เฉพาะแอดมินเท่านั้น' }])
    const coords = t.replace('ตั้งโกดัง', '').trim()
    const m = coords.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/)
    if (!m) return reply(replyToken, [{ type: 'text', text: '❌ รูปแบบไม่ถูกต้อง\nตัวอย่าง: ตั้งโกดัง 13.7563,100.5018' }])
    await ensureTable()
    await setSetting('warehouse_lat', m[1])
    await setSetting('warehouse_lng', m[2])
    return reply(replyToken, [{ type: 'text', text: `✅ บันทึกพิกัดโกดังแล้ว\nLat: ${m[1]}\nLng: ${m[2]}` }])
  }

  // ── สรุปยอดสต็อค ─────────────────────────────────────────────────────────────
  // ใช้ original text และ strip zero-width chars เพื่อรองรับ keyboard ต่างๆ
  const cleanText = text.replace(/[\u200B\u200C\u200D\uFEFF\u00A0]/g, '').trim()
  console.error('[handleText] received:', JSON.stringify(cleanText), 'source:', source?.type)
  if (cleanText.includes('สรุปยอดสต็อค') || cleanText.includes('สรุปยอดสต้อค') ||
      cleanText.includes('นับสต็อค') || cleanText.includes('นับสต้อค') ||
      cleanText === 'สต็อค' || cleanText === 'สต้อค' ||
      t.includes('stock')) {
    await ensureTable()

    // หาสาขา: ลองจาก group ก่อน (เหมือน booking flow) แล้ว fallback ไป user
    let branchId:   number | null = null
    let branchName: string | null = null
    if (source?.type === 'group' && source.groupId) {
      const { rows: grpB } = await pool.query(
        `SELECT id, name FROM branches WHERE line_group_id=$1 LIMIT 1`, [source.groupId]
      )
      if (grpB[0]) { branchId = grpB[0].id; branchName = grpB[0].name }
      else {
        const gName = await getGroupName(source.groupId)
        if (gName) {
          const fb = await findBranchByGroupName(gName)
          if (fb) { branchId = fb.id; branchName = fb.name }
        }
      }
    }
    if (!branchId) {
      const ubInfo = await getBranchFromLineUser(userId)
      if (ubInfo) { branchId = ubInfo.branch_id; branchName = ubInfo.branch_name }
    }

    // สร้าง snapshot draft (direct DB — ไม่ผ่าน self-HTTP)
    let snap_no = genSnapNo()
    const { rows: dupSnap } = await pool.query(`SELECT 1 FROM stock_snapshots WHERE snapshot_no=$1`, [snap_no])
    if (dupSnap.length > 0) snap_no = snap_no + 'A'
    await pool.query(`
      INSERT INTO stock_snapshots (snapshot_no, branch_id, branch_name, line_user_id)
      VALUES ($1, $2, $3, $4)
    `, [snap_no, branchId, branchName, userId])
    const formUrl  = `${BASE_URL}/stock-form?snap=${snap_no}`
    const printUrl = `${BASE_URL}/stock-print?snap=${snap_no}`

    return reply(replyToken, [{
      type: 'flex',
      altText: `📦 บันทึกสต็อค${branchName ? ` ${branchName}` : ''}`,
      contents: {
        type: 'bubble', size: 'micro',
        header: {
          type: 'box', layout: 'horizontal', alignItems: 'center',
          backgroundColor: '#9b9484', paddingAll: '8px', spacing: 'none',
          contents: [
            { type: 'text', text: '📦 บันทึกสต็อค', color: '#ffffff', weight: 'bold', size: 'sm', flex: 1 },
            { type: 'text', text: branchName ?? snap_no, color: '#f5f5f4', size: 'xxs', align: 'end', flex: 0, wrap: false },
          ],
        },
        body: {
          type: 'box', layout: 'vertical', paddingAll: '6px', spacing: 'xs',
          backgroundColor: '#F5EED8',
          contents: [
            {
              type: 'box', layout: 'vertical',
              backgroundColor: '#5a7a5a', cornerRadius: '4px', paddingAll: '7px',
              action: { type: 'uri', uri: formUrl },
              contents: [{ type: 'text', text: '✏️ บันทึกเลย', color: '#ffffff', align: 'center', size: 'sm', weight: 'bold' }],
            },
            {
              type: 'box', layout: 'vertical',
              backgroundColor: '#7a6a9b', cornerRadius: '4px', paddingAll: '7px',
              action: { type: 'postback', data: `STOCK_PRINT:${snap_no}` },
              contents: [{ type: 'text', text: '🖨️ ปริ้นฟอร์ม', color: '#ffffff', align: 'center', size: 'sm', weight: 'bold' }],
            },
          ],
        },
      },
    }])
  }

  // ── จองรถ (ต้องพิมพ์คำนี้คำเดียว) → เลือก เต็มคัน / รอพ่วง ─────────────────
  if (t === 'จองรถ') {
    const b = await resolveQueueBranch(source, userId)
    if (!b) return reply(replyToken, [{ type: 'text', text: '❌ ไม่พบสาขาของกลุ่มนี้ กรุณาพิมพ์ในกลุ่มไลน์ของสาขา' }])
    const notes = await takeQueueNotes(b.id).catch(() => [] as string[])
    return reply(replyToken, [buildQueueTypeCard(b, notes)])
  }

  if (['ใบจอง', 'จอง', 'สั่งสินค้า', 'order', 'booking', 'เมนู', 'menu'].includes(t)) {
    // ── หาสาขา ───────────────────────────────────────────────────────────────
    const ts = Date.now()  // cache-bust: บังคับ LINE browser โหลดหน้าใหม่ทุกครั้ง
    let bookingUrl  = `${BASE_URL}/booking2?t=${ts}`
    let branchLabel = 'ข้อมูลสินค้าและราคาล่าสุดจากระบบ'
    let branchId: number | null = null

    if (source?.type === 'group' && source.groupId) {
      const { rows: directB } = await pool.query(
        'SELECT id, name FROM branches WHERE line_group_id=$1 LIMIT 1', [source.groupId]
      )
      if (directB[0]) {
        bookingUrl  = `${BASE_URL}/booking2?branch_id=${directB[0].id}&branch_name=${encodeURIComponent(directB[0].name)}&t=${ts}`
        branchLabel = `สาขา: ${directB[0].name}`
        branchId    = directB[0].id
      } else {
        const groupName = await getGroupName(source.groupId)
        if (groupName) {
          const branch = await findBranchByGroupName(groupName)
          if (branch) {
            bookingUrl  = `${BASE_URL}/booking2?branch_id=${branch.id}&branch_name=${encodeURIComponent(branch.name)}&t=${ts}`
            branchLabel = `สาขา: ${branch.name}`
            branchId    = branch.id
            saveGroupId(branch.id, source.groupId)
          }
        }
      }
    } else {
      // DM เท่านั้น: fallback ไปดูทะเบียน LINE user (ไม่ใช้ข้ามกลุ่ม)
      const ub = await getBranchFromLineUser(userId)
      if (ub) {
        branchId    = ub.branch_id
        branchLabel = `สาขา: ${ub.branch_name}`
        bookingUrl  = `${BASE_URL}/booking2?branch_id=${ub.branch_id}&branch_name=${encodeURIComponent(ub.branch_name)}&t=${ts}`
      }
    }

    // ── ดึงข้อมูล: ตรวจสอบบล็อก + ใบจองทั้งหมด (เหมือน finance page ยอดรวมใบจอง) ──
    type OrderRow = { order_no: string; total_amount: number; nv_total: number | null; v_total: number | null; status: string; payment_status: string; created_at: string; bill_date?: string }
    let allOrders: OrderRow[] = []
    let blocked = false
    const emptySlips: WeekSlipData = { payCount: 0, payTotal: 0, storeCount: 0, storeTotal: 0 }
    let twoWeeksAgoSlips: WeekSlipData = emptySlips
    let lastWeekSlips:    WeekSlipData = emptySlips
    let thisWeekSlips:    WeekSlipData = emptySlips

    let heldOrders: { order_no: string; total_amount: number; created_at: string; hold_reason: string | null; hold_at: string | null }[] = []
    let oldPending: OldPendingRow[] = []
    let creditPending = 0
    if (branchId !== null) {
      const [oldPend, creditPend] = await Promise.all([
        getOldPendingOrders(branchId, getWeekStartDate(2)),
        getStoreCreditPending(branchId),
      ])
      oldPending    = oldPend
      creditPending = creditPend
      const [allOrd, blockedResult, twoSlips, lastSlips, nowSlips, heldOrd] = await Promise.all([
        getAllBranchOrders(branchId),
        checkBlockedFromDB(branchId),
        getWeekSlips(branchId, 2),
        getWeekSlips(branchId, 1),
        getWeekSlips(branchId, 0),
        getHeldOrders(branchId),
      ])
      allOrders        = allOrd
      blocked          = blockedResult
      twoWeeksAgoSlips = twoSlips
      lastWeekSlips    = lastSlips
      thisWeekSlips    = nowSlips
      heldOrders       = heldOrd
    }

    // ── แบ่งออเดอร์เป็น 3 สัปดาห์ (เหมือน finance WeeklyCompactCell) ─────────
    const thisMonStart = getWeekStartDate(0)
    const lastMonStart = getWeekStartDate(1)
    const twoMonStart  = getWeekStartDate(2)
    const toDateStr = (o: OrderRow) => o.bill_date ?? new Date(o.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
    const twoWeeksOrders = allOrders.filter(o => { const d = toDateStr(o); return d >= twoMonStart && d < lastMonStart })
    const lastWeekOrders = allOrders.filter(o => { const d = toDateStr(o); return d >= lastMonStart && d < thisMonStart })
    const weekOrders     = allOrders.filter(o => toDateStr(o) >= thisMonStart)

    // ── Cross-week credit allocation ─────────────────────────────────────────
    // 1. ยอดสัปดาห์นี้ปิดยอดค้างสัปดาห์ก่อนก่อนเสมอ
    const lastPendingAmt      = lastWeekOrders
      .filter(o => o.payment_status !== 'paid')
      .reduce((s, o) => s + Number(o.total_amount), 0)
    const lastNetAfterOwn     = Math.max(0, lastPendingAmt - lastWeekSlips.storeTotal)
    const lastWeekExcess      = Math.max(0, lastWeekSlips.storeTotal - lastPendingAmt)
    const thisStoreForLast    = Math.min(thisWeekSlips.storeTotal, lastNetAfterOwn)
    const thisStoreRemaining  = Math.max(0, thisWeekSlips.storeTotal - thisStoreForLast)
    const carryoverToNow      = lastWeekExcess

    // slips ที่ส่งเข้า buildOrderRows: ปรับ storeTotal ตาม allocation
    const lastWeekSlipsEff = { ...lastWeekSlips, storeTotal: lastWeekSlips.storeTotal + thisStoreForLast }
    const thisWeekSlipsEff = { ...thisWeekSlips, storeTotal: thisStoreRemaining }

    // ── helper: สร้างแถวรายการ ──────────────────────────────────────────────
    const fmtAmt = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2 })

    const buildOrderRows = (
      orders: OrderRow[], weekHeaderLabel: string,
      weekKey: 'LAST' | 'NOW', bId: number | null,
      slips: WeekSlipData,
      carryover = 0,
    ): object[] => {
      const header: object = {
        type: 'box', layout: 'horizontal', paddingTop: '3px', paddingBottom: '2px',
        contents: [
          { type: 'text', text: weekHeaderLabel, size: 'xxs', color: '#9b9484' },
        ],
      }

      // แถวสลิปเงินเข้า (สีเขียว ตัวเล็ก)
      const slipLines: object[] = []
      if (slips.payCount > 0) {
        slipLines.push({
          type: 'text',
          text: `💳 หักค่าของยอดตรงใบจอง ${slips.payCount}/${slips.payTotal % 1 === 0 ? slips.payTotal.toLocaleString('th-TH') : fmtAmt(slips.payTotal)}`,
          size: 'xxs', color: '#16a34a', margin: 'none',
        })
      }
      if (slips.storeCount > 0) {
        slipLines.push({
          type: 'text',
          text: `💰 หักค่าของ ${slips.storeCount}/${slips.storeTotal % 1 === 0 ? slips.storeTotal.toLocaleString('th-TH') : fmtAmt(slips.storeTotal)}`,
          size: 'xxs', color: '#16a34a', margin: 'none',
        })
      }

      if (orders.length === 0) {
        return [
          header,
          { type: 'text', text: 'ยังไม่มีใบจอง', size: 'xxs', color: '#aaaaaa', margin: 'none' },
        ]
      }

      const totalAmt   = orders.reduce((s, o) => s + Number(o.total_amount), 0)
      const pendingAmt = orders
        .filter(o => o.payment_status !== 'paid')
        .reduce((s, o) => s + Number(o.total_amount), 0)
      // ยอดค้างสุทธิหลังหักเครดิตสัปดาห์นี้ + carryover จากสัปดาห์ก่อน
      const totalCredit = slips.storeTotal + carryover
      const netPending  = Math.max(0, pendingAmt - totalCredit)

      const orderLines = orders.map(o => {
        const paid    = o.payment_status === 'paid'
        const dateStr = new Date(o.created_at).toLocaleDateString('th-TH', {
          day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok'
        })
        const hasVNV  = o.nv_total != null && o.v_total != null
        const amtColor = paid ? '#16a34a' : '#dc2626'

        const amtCol = hasVNV
          ? {
              type: 'box', layout: 'vertical', flex: 3, contents: [
                { type: 'box', layout: 'horizontal', contents: [
                  { type: 'text', text: 'NV', size: 'xxs', color: paid ? '#16a34a' : '#c05000', flex: 0 },
                  { type: 'text', text: fmtAmt(Number(o.nv_total)), size: 'xxs', color: paid ? '#16a34a' : '#c05000', flex: 1, align: 'end' },
                ]},
                { type: 'box', layout: 'horizontal', contents: [
                  { type: 'text', text: 'V', size: 'xxs', color: paid ? '#16a34a' : '#7b1c1c', flex: 0 },
                  { type: 'text', text: fmtAmt(Number(o.v_total)), size: 'xxs', color: paid ? '#16a34a' : '#7b1c1c', flex: 1, align: 'end' },
                ]},
              ],
            }
          : { type: 'text', text: fmtAmt(Number(o.total_amount)), size: 'xxs',
              color: amtColor, flex: 3, align: 'end' }

        return {
          type: 'box', layout: 'horizontal',
          paddingTop: '1px', paddingBottom: '1px', paddingStart: '2px', paddingEnd: '2px',
          contents: [
            { type: 'text', text: paid ? '✅' : '⏳', size: 'xxs', flex: 1 },
            { type: 'text', text: o.order_no, size: 'xxs', color: '#333333', flex: 4 },
            { type: 'text', text: dateStr, size: 'xxs', color: '#888888', flex: 3, align: 'center' },
            amtCol,
          ],
        }
      })

      // summary row: ยอดรวม + บรรทัดสุดท้าย (สีตามสถานะ) + ปุ่ม QR
      const summaryContents: object[] = []
      if (pendingAmt > 0) {
        const fmtC = (n: number) => n % 1 === 0 ? n.toLocaleString('th-TH') : fmtAmt(n)
        const excessCredit = Math.max(0, totalCredit - pendingAmt)
        // บรรทัดสุดท้าย: แดง=ยังค้าง, เขียว=หักครบ/เกิน
        void fmtC; void excessCredit; void netPending
        // แสดงแค่ยอดค้าง (ยอด QR ยังหักค่าของเหมือนเดิม)
        const lastLineText = `ค้าง ฿${fmtAmt(pendingAmt)}`
        const lastLineColor = '#dc2626'
        const pendingInfo: object[] = [
          { type: 'text', text: `${orders.length} รายการ / ฿${fmtAmt(totalAmt)}`, size: 'xxs', color: '#888888' },
          { type: 'text', text: lastLineText, size: 'xxs', color: lastLineColor },
        ]
        summaryContents.push({ type: 'box', layout: 'vertical', flex: 1, justifyContent: 'center', contents: pendingInfo })
        // แสดงปุ่ม QR เฉพาะเมื่อมียอดสุทธิที่ต้องชำระ
        if (bId !== null && pendingAmt > 0) {
          summaryContents.push({
            type: 'box', layout: 'vertical', flex: 0,
            backgroundColor: '#1a3a6c', cornerRadius: '4px',
            paddingTop: '4px', paddingBottom: '4px', paddingStart: '8px', paddingEnd: '8px',
            justifyContent: 'center',
            action: { type: 'postback', data: `QR_${weekKey}:${bId}`, displayText: '💳 สร้าง QR ชำระเงิน' },
            contents: [{ type: 'text', text: '💳 QR', size: 'xxs', color: '#ffffff', align: 'center' }],
          })
        }
      } else {
        summaryContents.push({ type: 'text', text: `${orders.length} รายการ  ✅ ชำระครบ`, size: 'xxs', color: '#16a34a', margin: 'none' })
      }

      const summaryRow: object = {
        type: 'box', layout: 'horizontal', spacing: 'sm',
        paddingTop: '3px', paddingBottom: '1px',
        contents: summaryContents,
      }

      void slipLines  // ไม่แสดงแล้ว — ยอดหักค่าของรอตัดบิลแสดงบรรทัดเดียวท้ายการ์ด
      return [header, ...orderLines, summaryRow]
    }

    const twoWeeksRows  = buildOrderRows(twoWeeksOrders, '📅 2 สัปดาห์ก่อน',  'LAST', branchId, twoWeeksAgoSlips, 0)
    const lastWeekRows  = buildOrderRows(lastWeekOrders, '📅 สัปดาห์ที่แล้ว', 'LAST', branchId, lastWeekSlipsEff, 0)
    const thisWeekRows  = buildOrderRows(weekOrders,     '📅 สัปดาห์นี้',     'NOW',  branchId, thisWeekSlipsEff, carryoverToNow)

    // ── ค้างชำระเก่า (เกิน 2 สัปดาห์) — แสดงเฉพาะใบค้าง สีแดง ──────────────────
    const OLD_MAX = 10
    const oldTotal = Math.round(oldPending.reduce((s, o) => s + o.remaining, 0) * 100) / 100
    const oldRows: object[] = oldPending.length === 0 ? [] : [
      { type: 'box', layout: 'horizontal', paddingTop: '3px', paddingBottom: '2px',
        contents: [{ type: 'text', text: '📅 ค้างชำระเก่า (เกิน 2 สัปดาห์)', size: 'xxs', color: '#dc2626' }] },
      ...oldPending.slice(0, OLD_MAX).map(o => {
        // วันที่เป็นตัวเลขสั้น ๆ: ปีเดียวกัน = 17/11 · ข้ามปี = 28/12/69 (ปี พ.ศ. 2 หลัก)
        const [yy, mm, dd] = new Date(o.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).split('-').map(Number)
        const nowY = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 4))
        const dateStr = `${dd}/${mm}` + (yy !== nowY ? `/${String(yy + 543).slice(-2)}` : '')
        const partial = o.paid_amount > 0
        const amtCol = (!partial && o.nv_total != null && o.v_total != null)
          ? { type: 'box', layout: 'vertical', flex: 3, contents: [
              { type: 'box', layout: 'horizontal', contents: [
                { type: 'text', text: 'NV', size: 'xxs', color: '#c05000', flex: 0 },
                { type: 'text', text: fmtAmt(Number(o.nv_total)), size: 'xxs', color: '#c05000', flex: 1, align: 'end' },
              ]},
              { type: 'box', layout: 'horizontal', contents: [
                { type: 'text', text: 'V', size: 'xxs', color: '#7b1c1c', flex: 0 },
                { type: 'text', text: fmtAmt(Number(o.v_total)), size: 'xxs', color: '#7b1c1c', flex: 1, align: 'end' },
              ]},
            ] }
          : { type: 'box', layout: 'vertical', flex: 3, contents: [
              { type: 'text', text: fmtAmt(o.remaining), size: 'xxs', color: '#dc2626', align: 'end' },
              ...(partial ? [{ type: 'text', text: `(จ่ายแล้ว ${fmtAmt(o.paid_amount)})`, size: 'xxs', color: '#888888', align: 'end' }] : []),
            ] }
        return {
          type: 'box', layout: 'horizontal',
          paddingTop: '1px', paddingBottom: '1px', paddingStart: '2px', paddingEnd: '2px',
          contents: [
            { type: 'text', text: '⏳', size: 'xxs', flex: 1 },
            { type: 'text', text: o.order_no, size: 'xxs', color: '#333333', flex: 4 },
            { type: 'text', text: dateStr, size: 'xxs', color: '#888888', flex: 3, align: 'center' },
            amtCol,
          ],
        }
      }),
      ...(oldPending.length > OLD_MAX ? [{ type: 'text', text: `และอีก ${oldPending.length - OLD_MAX} รายการ`, size: 'xxs', color: '#dc2626', margin: 'none' }] : []),
      { type: 'box', layout: 'horizontal', spacing: 'sm', paddingTop: '3px', paddingBottom: '1px',
        contents: [
          { type: 'box', layout: 'vertical', flex: 1, justifyContent: 'center', contents: [
            { type: 'text', text: `${oldPending.length} รายการ`, size: 'xxs', color: '#888888' },
            { type: 'text', text: `ค้าง ฿${fmtAmt(oldTotal)}`, size: 'xxs', color: '#dc2626' },
          ] },
          ...(branchId !== null ? [{
            type: 'box', layout: 'vertical', flex: 0,
            backgroundColor: '#1a3a6c', cornerRadius: '4px',
            paddingTop: '4px', paddingBottom: '4px', paddingStart: '8px', paddingEnd: '8px',
            justifyContent: 'center',
            action: { type: 'postback', data: `QR_OLD:${branchId}`, displayText: '💳 สร้าง QR ชำระยอดค้างเก่า' },
            contents: [{ type: 'text', text: '💳 QR', size: 'xxs', color: '#ffffff', align: 'center' }],
          }] : []),
        ] },
      { type: 'separator', margin: 'xs', color: '#e5e7eb' },
    ]

    const orderRows: object[] = [
      ...oldRows,
      ...twoWeeksRows,
      { type: 'separator', margin: 'xs', color: '#e5e7eb' },
      ...lastWeekRows,
      { type: 'separator', margin: 'xs', color: '#e5e7eb' },
      ...thisWeekRows,
    ]

    // ── 3 ปุ่มแถวเดียว ───────────────────────────────────────────────────────
    const ordersUrl = `${BASE_URL}/orders`
    const summaryAction = branchId
      ? { type: 'uri', uri: `${ordersUrl}?branch_id=${branchId}` }
      : { type: 'uri', uri: ordersUrl }

    const threeButtons = {
      type: 'box', layout: 'horizontal', spacing: 'sm',
      contents: [
        {
          type: 'box', layout: 'vertical', flex: 1,
          backgroundColor: blocked ? '#9ca3af' : '#9b9484',
          cornerRadius: '4px', paddingAll: '6px',
          action: blocked ? { type: 'postback', data: 'NOOP', displayText: 'ค้างชำระอยู่' } : { type: 'uri', uri: bookingUrl },
          contents: [{ type: 'text', text: 'ใบจอง', size: 'xs', color: '#ffffff', align: 'center' }],
        },
        {
          type: 'box', layout: 'vertical', flex: 1,
          backgroundColor: '#e5e7eb', cornerRadius: '4px', paddingAll: '6px',
          action: { type: 'uri', uri: ordersUrl },
          contents: [{ type: 'text', text: 'ประวัติจอง', size: 'xs', color: '#374151', align: 'center' }],
        },
        {
          type: 'box', layout: 'vertical', flex: 1,
          backgroundColor: '#e5e7eb', cornerRadius: '4px', paddingAll: '6px',
          action: summaryAction,
          contents: [{ type: 'text', text: 'สรุปยอด', size: 'xs', color: '#374151', align: 'center' }],
        },
      ],
    }

    // ── held orders section ──────────────────────────────────────────────────
    const heldSection: object[] = heldOrders.length > 0 ? [
      { type: 'separator', margin: 'sm', color: '#d1d5db' },
      {
        type: 'box', layout: 'vertical', spacing: 'xs',
        paddingTop: '4px', paddingBottom: '2px',
        contents: [
          {
            type: 'box', layout: 'horizontal', alignItems: 'center', spacing: 'sm',
            contents: [
              { type: 'text', text: '⏸ พักบิล', size: 'xxs', color: '#6366f1', flex: 0 },
              { type: 'text', text: `${heldOrders.length} รายการ`, size: 'xxs', color: '#888888', flex: 1 },
            ],
          },
          ...heldOrders.map(h => ({
            type: 'box', layout: 'horizontal', spacing: 'sm',
            contents: [
              {
                type: 'box', flex: 5, layout: 'vertical',
                contents: [
                  { type: 'text', text: `#${h.order_no}`, size: 'xxs', color: '#374151' },
                  ...(h.hold_reason ? [{ type: 'text', text: h.hold_reason, size: 'xxs', color: '#888888', wrap: true }] : []),
                ],
              },
              {
                type: 'box', flex: 3, layout: 'vertical', alignItems: 'flex-end',
                contents: [
                  { type: 'text', text: `฿${fmtAmt(Number(h.total_amount))}`, size: 'xxs', color: '#6366f1', align: 'end' },
                ],
              },
            ],
          })),
        ],
      },
    ] : []

    // ── สร้าง body ────────────────────────────────────────────────────────────
    const queueNotes = branchId !== null ? await takeQueueNotes(branchId).catch(() => [] as string[]) : []
    const bodyContents: object[] = [
      ...(queueNotes.length ? [{
        type: 'box', layout: 'vertical', backgroundColor: '#fff7ed', cornerRadius: '6px', paddingAll: '6px', margin: 'none',
        contents: queueNotes.map(n => ({ type: 'text', text: n, size: 'xxs', color: '#c2410c', wrap: true })),
      }, { type: 'separator', margin: 'sm', color: '#e5e7eb' }] : []),
      ...(blocked ? [{
        type: 'box', layout: 'vertical', backgroundColor: '#fef2f2',
        cornerRadius: '6px', paddingAll: '6px', margin: 'none',
        contents: [
          { type: 'text', text: 'ค้างชำระ — จองสินค้าไม่ได้', size: 'xs', color: '#dc2626', align: 'center' },
        ]
      }, { type: 'separator', margin: 'sm', color: '#e5e7eb' }] : []),
      ...heldSection,
      ...(heldSection.length > 0 ? [{ type: 'separator', margin: 'sm', color: '#e5e7eb' }] : []),
      ...orderRows,
      ...(creditPending > 0 ? [
        { type: 'separator', margin: 'xs', color: '#e5e7eb' },
        { type: 'text', text: `💰 ยอดหักค่าของรอตัดบิล ฿${fmtAmt(creditPending)}`, size: 'xxs', color: '#16a34a', margin: 'xs' },
      ] : []),
      { type: 'separator', margin: 'sm', color: '#d1d5db' },
      threeButtons,
    ]

    const branchShort = branchLabel.startsWith('สาขา: ') ? branchLabel.replace('สาขา: ', '') : branchLabel

    return reply(replyToken, [{
      type: 'flex',
      altText: blocked ? 'ค้างชำระ — จองสินค้าไม่ได้' : 'ใบจองสินค้า',
      contents: {
        type: 'bubble', size: 'kilo',
        header: {
          type: 'box', layout: 'horizontal', alignItems: 'center',
          backgroundColor: blocked ? '#dc2626' : '#9b9484',
          paddingAll: '10px', spacing: 'sm',
          contents: [
            { type: 'text', text: 'ใบจองสินค้า', color: '#ffffff', size: 'sm', flex: 3 },
            { type: 'text', text: branchShort, color: blocked ? '#fecaca' : '#f5f5f4', size: 'xxs', flex: 3, align: 'end', wrap: false },
          ]
        },
        body: {
          type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'none',
          backgroundColor: '#F5EED8',
          contents: bodyContents,
        },
      }
    }])
  }
  // คำสั่งของระบบจองเก่าในแชต — ปิดแล้ว ไม่ตอบอะไร
  if (['สรุป', 'ยืนยัน', 'confirm', 'c', 'summary', 'ล้าง', 'clear', 'reset', 'ลบทั้งหมด'].includes(t)) {
    return
  }

  // Old commands still work
  if (['ขาย', 'sell'].includes(t)) {
    const { rows } = await pool.query('SELECT date,product_name,total_value FROM sell_transactions ORDER BY date DESC,id DESC LIMIT 10')
    const lines = rows.map(r => `${new Date(r.date).toLocaleDateString('th-TH',{day:'2-digit',month:'2-digit',year:'2-digit'})}  ${r.product_name}  ${fmt(r.total_value)}฿`).join('\n')
    return reply(replyToken, [{ type: 'text', text: `📊 ยอดขายล่าสุด:\n${lines || 'ไม่มีข้อมูล'}` }])
  }
  if (['คงเหลือ', 'stock'].includes(t)) {
    const { rows } = await pool.query('SELECT product_name,stock_qty,min_quantity,unit FROM inventory_view ORDER BY product_name')
    const low = rows.filter(r => r.stock_qty < r.min_quantity)
    const msg = low.length ? low.map(r => `⚠️ ${r.product_name}: ${r.stock_qty} ${r.unit} (ขั้นต่ำ ${r.min_quantity})`).join('\n') : '✅ Stock ทุกรายการอยู่ในเกณฑ์ดี'
    return reply(replyToken, [{ type: 'text', text: `📊 Stock ต่ำ:\n${msg}` }])
  }
  if (['เป้าหมาย', 'เป้า', 'target'].includes(t)) {
    const { rows } = await pool.query('SELECT year_month,target,actual,achievement_pct FROM targets ORDER BY year_month DESC LIMIT 3')
    const lines = rows.map(r => `${r.year_month}: เป้า ${fmt(r.target)} | จริง ${fmt(r.actual)} | ${parseFloat(r.achievement_pct).toFixed(1)}%`).join('\n')
    return reply(replyToken, [{ type: 'text', text: `🎯 เป้าหมาย:\n${lines || 'ไม่มีข้อมูล'}` }])
  }

}

// ── Slip Confirm Card ─────────────────────────────────────────────────────────

interface SlipRow {
  id: number; amount: string | number; account_name: string | null
  slip_date: Date | string; created_at: Date | string
}

// ระบบจองแบบเก่าในแชต LINE (กดเลือกสินค้าทีละรายการ) ปิดแล้ว ธ.ค. 2026 — ใช้ฟอร์มใบจองบนเว็บ (/booking2) แทน
// โค้ดเดิม (mainMenu, sectionMenu, productsView, summaryView) ยังเก็บไว้ เผื่อต้องเปิดกลับ
const OLD_BOOKING_CLOSED_MSG = {
  type: 'text',
  text: '📝 ระบบจองในแชตปิดใช้งานแล้วครับ\nพิมพ์คำว่า "ใบจอง" เพื่อเปิดฟอร์มใบจองสินค้า',
}

function buildBookingOpenCard(branchName: string, bookingUrl: string): object {
  return {
    type: 'flex', altText: '🟢 เปิดใบจองสินค้าได้แล้ว',
    contents: {
      type: 'bubble',
      header: {
        type: 'box', layout: 'vertical', backgroundColor: '#16a34a', paddingAll: '16px',
        contents: [
          { type: 'text', text: '🟢 เปิดใบจองสินค้าได้แล้ว', color: '#ffffff', weight: 'bold', size: 'lg' },
          { type: 'text', text: branchName || 'ชำระครบแล้ว', color: '#bbf7d0', size: 'sm', margin: 'sm' }
        ]
      },
      footer: {
        type: 'box', layout: 'vertical', paddingAll: '12px',
        contents: [
          {
            type: 'button',
            action: { type: 'uri', label: '🛒 เปิดใบจองสินค้า', uri: bookingUrl },
            style: 'primary', color: '#16a34a', height: 'md'
          }
        ]
      }
    }
  }
}

// ── slip category labels (same as web) ───────────────────────────────────────
const SLIP_TYPE_OPTS = [
  { key: 'วรวุฒิ', label: 'สลิปวรวุฒิ' },
  { key: 'print',  label: 'สลิปPrint'   },
  { key: 'pack',   label: 'สลิปPACK'    },
  { key: 'bb',     label: 'สลิปBB'      },
  { key: 'กล่อง', label: 'สลิปกล่อง'  },
]

function slipConfirmCard(slip: SlipRow): object {
  const fmtAmount = Number(slip.amount).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  // เวลาส่ง เช่น "30 ก.ย. 14:32"
  const sentShort = new Date(slip.created_at).toLocaleString('th-TH', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    timeZone: 'Asia/Bangkok'
  })

  return {
    type: 'flex',
    altText: `สลิป ฿${fmtAmount} — กรุณายืนยัน`,
    contents: {
      type: 'bubble', size: 'kilo',
      header: {
        type: 'box', layout: 'horizontal', alignItems: 'center',
        backgroundColor: '#9b9484', paddingAll: '8px', spacing: 'sm',
        contents: [
          { type: 'text', text: 'สลิปโอนเงิน', color: '#ffffff', weight: 'bold', size: 'xs', flex: 3 },
          { type: 'text', text: sentShort, color: '#f5f5f4', size: 'xxs', flex: 3, align: 'end', wrap: false },
        ],
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '10px', backgroundColor: '#F5EED8',
        contents: [
          // ยอดเงิน (กดแก้ไขได้)
          {
            type: 'text', text: `฿${fmtAmount}`, size: 'md',
            weight: 'bold', color: '#9b5e00', align: 'center',
            action: { type: 'postback', label: 'แก้ยอด', data: `SLIP_EDIT:${slip.id}:amount` },
          },
          // Row 2: ผู้รับ
          {
            type: 'text', text: slip.account_name ?? '-', size: 'xxs', margin: 'xs',
            color: '#555555', wrap: true,
            action: { type: 'postback', label: 'แก้ผู้รับ', data: `SLIP_EDIT:${slip.id}:account_name` },
          },
          { type: 'separator', margin: 'xs', color: '#d1d5db' },
          // แถว 1: 5 ปุ่มหักค่าของ (ปลายทาง)
          {
            type: 'box', layout: 'vertical', margin: 'xs', spacing: 'none',
            contents: [
              { type: 'text', text: 'หักค่าของ ▸', size: 'xxs', color: '#9a3412', weight: 'bold', margin: 'none' },
              {
                type: 'box', layout: 'horizontal', spacing: 'xs', margin: 'xs',
                contents: [
                  { type: 'box', layout: 'vertical', flex: 1, backgroundColor: '#E57373', cornerRadius: '4px', paddingAll: '5px',
                    action: { type: 'postback', data: `SLIP_STORE_DIRECT:${slip.id}:วรวุฒิ`, displayText: 'หักค่าของ — วรวุฒิ' },
                    contents: [{ type: 'text', text: 'วว', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }] },
                  { type: 'box', layout: 'vertical', flex: 1, backgroundColor: '#4FC3F7', cornerRadius: '4px', paddingAll: '5px',
                    action: { type: 'postback', data: `SLIP_STORE_DIRECT:${slip.id}:print`, displayText: 'หักค่าของ — Print' },
                    contents: [{ type: 'text', text: 'PR', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }] },
                  { type: 'box', layout: 'vertical', flex: 1, backgroundColor: '#66BB6A', cornerRadius: '4px', paddingAll: '5px',
                    action: { type: 'postback', data: `SLIP_STORE_DIRECT:${slip.id}:pack`, displayText: 'หักค่าของ — PACK' },
                    contents: [{ type: 'text', text: 'PK', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }] },
                  { type: 'box', layout: 'vertical', flex: 1, backgroundColor: '#FFA726', cornerRadius: '4px', paddingAll: '5px',
                    action: { type: 'postback', data: `SLIP_STORE_DIRECT:${slip.id}:bb`, displayText: 'หักค่าของ — BB' },
                    contents: [{ type: 'text', text: 'BB', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }] },
                  { type: 'box', layout: 'vertical', flex: 1, backgroundColor: '#AB47BC', cornerRadius: '4px', paddingAll: '5px',
                    action: { type: 'postback', data: `SLIP_STORE_DIRECT:${slip.id}:กล่อง`, displayText: 'หักค่าของ — กล่อง' },
                    contents: [{ type: 'text', text: 'กล.', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }] },
                ],
              },
            ],
          },
          // แถว 2: แวต | Fee | ไม่ใช่สลิป
          {
            type: 'box', layout: 'horizontal', spacing: 'xs', margin: 'xs',
            contents: [
              {
                type: 'box', layout: 'vertical', flex: 1,
                backgroundColor: '#e5e7eb', cornerRadius: '4px', paddingAll: '5px',
                action: { type: 'postback', data: `SLIP_VAT:${slip.id}`, displayText: 'แวต' },
                contents: [{ type: 'text', text: 'แวต', size: 'xxs', color: '#374151', align: 'center', weight: 'bold' }],
              },
              {
                type: 'box', layout: 'vertical', flex: 1,
                backgroundColor: '#7c3aed', cornerRadius: '4px', paddingAll: '5px',
                action: { type: 'postback', data: `SLIP_FEE:${slip.id}`, displayText: 'Fee' },
                contents: [{ type: 'text', text: 'Fee', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }],
              },
              {
                type: 'box', layout: 'vertical', flex: 2,
                backgroundColor: '#dc2626', cornerRadius: '4px', paddingAll: '5px',
                action: { type: 'postback', data: `SLIP_CANCEL:${slip.id}`, displayText: 'ไม่ใช่สลิป' },
                contents: [{ type: 'text', text: 'ไม่ใช่สลิป', size: 'xxs', color: '#ffffff', align: 'center', weight: 'bold' }],
              },
            ],
          },
        ],
      },
    },
  }
}

function slipTypeCard(slipId: number, purpose: 'PAY' | 'STORE', fmtAmount: string): object {
  const purposeLabel = purpose === 'PAY' ? 'ชำระยอดตามบิล' : 'ไว้หักค่าของ'
  // 5 circle buttons — one per slip type
  const CIRCLE_OPTS = [
    { key: 'วรวุฒิ', label: 'วรวุฒิ', abbr: 'วว',  color: '#E57373' },
    { key: 'print',  label: 'Print',   abbr: 'PR',  color: '#4FC3F7' },
    { key: 'pack',   label: 'PACK',    abbr: 'PK',  color: '#81C784' },
    { key: 'bb',     label: 'BB',      abbr: 'BB',  color: '#FFD54F' },
    { key: 'กล่อง', label: 'กล่อง',  abbr: 'กล.', color: '#CE93D8' },
  ]
  return {
    type: 'flex',
    altText: `🧾 เลือกประเภทสลิป ฿${fmtAmount}`,
    contents: {
      type: 'bubble',
      header: {
        type: 'box', layout: 'horizontal', backgroundColor: purpose === 'PAY' ? '#16a34a' : '#9b9484', paddingAll: '10px', alignItems: 'center',
        contents: [
          { type: 'text', text: `✅ ${purposeLabel}`, color: '#ffffff', weight: 'bold', size: 'sm', flex: 1 },
          { type: 'text', text: `฿${fmtAmount}`, color: '#ffffff', size: 'sm', weight: 'bold', align: 'end', flex: 0 }
        ]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '12px', backgroundColor: '#F5EED8',
        contents: [
          { type: 'text', text: 'เลือกประเภทปลายทางรับเงิน', size: 'xxs', color: '#9b9484', weight: 'bold', margin: 'none' },
          { type: 'separator', margin: 'sm' },
          {
            type: 'box', layout: 'horizontal', spacing: 'xs', margin: 'sm',
            contents: CIRCLE_OPTS.map(opt => ({
              type: 'box', layout: 'vertical', flex: 1,
              cornerRadius: '20px', backgroundColor: opt.color,
              justifyContent: 'center', alignItems: 'center',
              paddingAll: '8px',
              action: { type: 'postback', label: opt.label, data: `SLIP_TYPE:${slipId}:${opt.key}` },
              contents: [
                { type: 'text', text: opt.label, color: '#ffffff', size: 'xxs', weight: 'bold', align: 'center', wrap: true }
              ]
            }))
          }
        ]
      }
    }
  }
}

function parseDateInput(raw: string): string | null {
  const s = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/)
  if (m) {
    let y = parseInt(m[3])
    if (y > 2500) y -= 543
    else if (y < 100) y += 2000
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  return null
}

// ── Slip scanning via Claude Vision ──────────────────────────────────────────

function categorizeByAccount(name: string): string | null {
  const n = name.toLowerCase()
  if (name.includes('วรวุฒิ'))                              return 'วรวุฒิ'
  if (name.includes('พริ้นติ้ง') || n.includes('printing')) return 'print'
  if (name.includes('แพ็ค')      || n.includes('pack'))     return 'pack'
  if (name.includes('ลักกี้')    || n.includes('lucky'))    return 'bb'
  if (name.includes('เจ วี อาร์') || n.includes('jvr'))    return 'กล่อง'
  return null
}

const SLIP_LABEL: Record<string, string> = {
  'วรวุฒิ': 'สลิปวรวุฒิ', 'print': 'สลิปPRINT',
  'pack': 'สลิปPACK', 'bb': 'สลิปBB', 'กล่อง': 'สลิปกล่อง',
}

async function handleImage(messageId: string, userId: string, replyToken: string, source?: Record<string, string>, eventTimestamp?: number, skipSlipScan?: boolean) {
  try {
  await ensureTable()  // ensure paid_amount column exists before querying

  // ── ตรวจสอบ stock_image_wait mode ────────────────────────────────────────
  const imgInputState = await getInputState(userId)
  if (imgInputState?.type === 'stock_image_wait') {
    const { snap_no, page } = imgInputState

    if (!process.env.ANTHROPIC_API_KEY) {
      return reply(replyToken, [{ type: 'text', text: '⚠️ ไม่สามารถอ่านฟอร์มได้ (ไม่มี ANTHROPIC_API_KEY)' }])
    }

    // ดาวน์โหลดรูป
    const imgResStock = await fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
    if (!imgResStock.ok) return reply(replyToken, [{ type: 'text', text: '⚠️ ดาวน์โหลดรูปไม่ได้ กรุณาลองใหม่' }])

    const bufferStock   = await imgResStock.arrayBuffer()
    const base64Stock   = Buffer.from(bufferStock).toString('base64')
    const mimeTypeStock = (imgResStock.headers.get('content-type') || 'image/jpeg').split(';')[0]

    // ── OCR prompt ต่างกันตาม page ─────────────────────────────────────────
    type OcrResult = { quantities?: Record<string, number>; foy_quantities?: Record<string, number>; warnings?: { id: number; name: string; reason?: string }[] }
    let ocrRaw: OcrResult = {}

    try {
      let itemList = ''
      let ocrPrompt = ''

      if (page === 1) {
        // หน้า 1 — สินค้าทั่วไป
        const { rows: catRows } = await pool.query(
          `SELECT id, group_name, product_name FROM products_catalog WHERE show_in_booking=true AND group_name<>'กระดาษฝอย' ORDER BY group_name, sort_order, id`
        )
        itemList = catRows.map((r: { id: number; group_name: string; product_name: string }) =>
          `[C${r.id}] ${r.group_name} > ${r.product_name}`).join('\n')
        ocrPrompt = `นี่คือฟอร์มนับสต็อคสินค้าทั่วไป (แผ่นที่ 1) มีช่องสี่เหลี่ยมสำหรับเขียนจำนวน
กรุณาอ่านตัวเลขในช่องสี่เหลี่ยมสำหรับแต่ละรายการ

รายการสินค้า:
${itemList}

ตอบเป็น JSON เท่านั้น:
{ "quantities": { "ID": จำนวน }, "warnings": [{ "id": ID, "name": "ชื่อ", "reason": "สาเหตุ" }] }

กฎ: quantities ใช้ ID ตัวเลขจาก C เช่น "5": 10, ถ้าช่องว่างไม่ต้องใส่, ถ้าไม่แน่ใจใส่ warnings`
      } else {
        // หน้า 2 — กระดาษฝอย
        const { rows: foyRows } = await pool.query(
          `SELECT id, model_name, category, color_code, color_name FROM paper_stock WHERE show_in_booking=true ORDER BY category, model_name, color_name`
        )
        itemList = foyRows.map((r: { id: number; category: string; model_name: string; color_code: string; color_name: string }) =>
          `[F${r.id}] ฝอย${r.category}·${r.model_name} ${r.color_code} ${r.color_name}`).join('\n')
        ocrPrompt = `นี่คือฟอร์มนับสต็อคกระดาษฝอย (แผ่นที่ 2) มีช่องสี่เหลี่ยมสำหรับเขียนจำนวน
กรุณาอ่านตัวเลขในช่องสี่เหลี่ยมสำหรับแต่ละรายการ

รายการฝอย:
${itemList}

ตอบเป็น JSON เท่านั้น:
{ "foy_quantities": { "ID": จำนวน }, "warnings": [{ "id": ID, "name": "ชื่อ", "reason": "สาเหตุ" }] }

กฎ: foy_quantities ใช้ ID ตัวเลขจาก F เช่น "12": 50, ถ้าช่องว่างไม่ต้องใส่, ถ้าไม่แน่ใจใส่ warnings`
      }

      const ocrApiRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 2000,
          messages: [{
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mimeTypeStock, data: base64Stock } },
              { type: 'text', text: ocrPrompt },
            ],
          }],
        }),
      })
      const ocrData = await ocrApiRes.json()
      if (ocrData?.type === 'error' || ocrData?.error) {
        const errMsg = ocrData?.error?.message ?? JSON.stringify(ocrData)
        return reply(replyToken, [{ type: 'text', text: `⚠️ Claude API error:\n${errMsg}` }])
      }
      const rawText = ocrData?.content?.[0]?.text ?? ''
      const jsonMatch = rawText.match(/\{[\s\S]*\}/)
      if (jsonMatch) ocrRaw = JSON.parse(jsonMatch[0])
    } catch (e) {
      console.error('[stock-ocr] error:', e)
      return reply(replyToken, [{ type: 'text', text: `⚠️ เกิดข้อผิดพลาดในการอ่านฟอร์ม\n${String(e)}` }])
    }

    // ── Page 1: บันทึก quantities → รอรูปหน้า 2 ──────────────────────────────
    if (page === 1) {
      await pool.query(`
        UPDATE stock_snapshots SET quantities=$1 WHERE snapshot_no=$2
      `, [JSON.stringify(ocrRaw.quantities ?? {}), snap_no])

      // เปลี่ยน state รอรูปหน้า 2
      await setInputState(userId, { type: 'stock_image_wait', snap_no, page: 2 })

      const count = Object.values(ocrRaw.quantities ?? {}).filter(v => v > 0).length
      const warns = (ocrRaw.warnings ?? []).length
      return reply(replyToken, [{
        type: 'text',
        text: `📸 อ่านแผ่น 1 ได้ ${count} รายการ${warns > 0 ? ` (⚠️ ไม่แน่ใจ ${warns} รายการ)` : ''}\n\nกรุณาส่งรูปแผ่น 2 (ฝอย) ต่อได้เลยครับ`,
      }])
    }

    // ── Page 2: รวม foy_quantities + warnings จาก page 1 → แสดง Flex ────────
    // ดึง quantities จาก page 1 ที่บันทึกไว้แล้ว
    const { rows: snapRows2 } = await pool.query(`SELECT quantities, ocr_warnings FROM stock_snapshots WHERE snapshot_no=$1`, [snap_no])
    const prevQuantities = snapRows2[0]?.quantities ?? {}
    const prevWarnings:   { id: number; name: string; reason?: string }[] = snapRows2[0]?.ocr_warnings ?? []

    const allWarnings = [...prevWarnings, ...(ocrRaw.warnings ?? [])]

    await pool.query(`
      UPDATE stock_snapshots
      SET foy_quantities=$1, ocr_warnings=$2, source_image_id=$3
      WHERE snapshot_no=$4
    `, [
      JSON.stringify(ocrRaw.foy_quantities ?? {}),
      JSON.stringify(allWarnings),
      messageId,
      snap_no,
    ])

    await setInputState(userId, null)

    const totalItems =
      Object.values(prevQuantities as Record<string, number>).filter(v => v > 0).length +
      Object.values(ocrRaw.foy_quantities ?? {}).filter(v => v > 0).length
    const warnCount = allWarnings.length
    const formUrl = `${BASE_URL}/stock-form?snap=${snap_no}`

    return reply(replyToken, [{
      type: 'flex',
      altText: `📸 อ่านสต็อคได้ ${totalItems} รายการ${warnCount > 0 ? ` (⚠️ ${warnCount})` : ''}`,
      contents: {
        type: 'bubble', size: 'micro',
        header: {
          type: 'box', layout: 'horizontal', alignItems: 'center',
          backgroundColor: '#9b9484', paddingAll: '8px',
          contents: [
            { type: 'text', text: '📸 อ่านฟอร์มแล้ว', color: '#ffffff', weight: 'bold', size: 'sm', flex: 1 },
            { type: 'text', text: snap_no, color: '#f5f5f4', size: 'xxs', align: 'end', flex: 0 },
          ],
        },
        body: {
          type: 'box', layout: 'vertical', paddingAll: '6px', spacing: 'xs',
          backgroundColor: '#F5EED8',
          contents: [
            {
              type: 'text',
              text: `อ่านได้ ${totalItems} รายการ` + (warnCount > 0 ? ` · ⚠️ ไม่แน่ใจ ${warnCount}` : ''),
              size: 'xs', color: warnCount > 0 ? '#a05000' : '#333333', wrap: true,
            },
            {
              type: 'box', layout: 'horizontal', spacing: 'xs', marginTop: '6px',
              contents: [
                {
                  type: 'box', layout: 'vertical', flex: 2,
                  backgroundColor: '#5a7a5a', cornerRadius: '4px', paddingAll: '5px',
                  action: { type: 'postback', data: `STOCK_CONFIRM:${snap_no}` },
                  contents: [{ type: 'text', text: '✅ ยืนยัน', color: '#ffffff', align: 'center', size: 'xs', weight: 'bold' }],
                },
                {
                  type: 'box', layout: 'vertical', flex: 2,
                  backgroundColor: '#7a6a5a', cornerRadius: '4px', paddingAll: '5px',
                  action: { type: 'uri', uri: formUrl },
                  contents: [{ type: 'text', text: '✏️ แก้ไข', color: '#ffffff', align: 'center', size: 'xs', weight: 'bold' }],
                },
                {
                  type: 'box', layout: 'vertical', flex: 1,
                  backgroundColor: '#8a6060', cornerRadius: '4px', paddingAll: '5px',
                  action: { type: 'postback', data: `STOCK_CANCEL:${snap_no}` },
                  contents: [{ type: 'text', text: '✕', color: '#ffffff', align: 'center', size: 'xs', weight: 'bold' }],
                },
              ],
            },
          ],
        },
      },
    }])
  }

  // ── Text-based pre-filter: ถ้า user ส่งข้อความที่บ่งชี้ว่าไม่ใช่สลิปมาด้วยในชุดเดียวกัน → เงียบ
  if (skipSlipScan) return

  // Download image from LINE Content API
  const imgRes = await fetch(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  if (!imgRes.ok) return // ไม่ reply ถ้าดาวน์โหลดรูปไม่ได้ (อาจเป็นรูปทั่วไป)

  if (!process.env.ANTHROPIC_API_KEY) {
    return reply(replyToken, [{ type: 'text', text: '⚠️ ไม่สามารถสแกนสลิปได้ (ไม่มี ANTHROPIC_API_KEY)' }])
  }

  const buffer  = await imgRes.arrayBuffer()
  const base64  = Buffer.from(buffer).toString('base64')
  const mimeType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0]

  // Scan with Claude Vision
  let scanResult: { amount?: number; account_name?: string; date?: string; error?: string } = {}
  let rawText = ''
  try {
    const apiRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 300,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
            { type: 'text', text: 'นี่คือสลิปโอนเงิน กรุณาอ่านและตอบเป็น JSON เท่านั้น ไม่ต้องอธิบาย:\n{"amount": ตัวเลขยอดโอน (ไม่มีสัญลักษณ์ เช่น 22254.10), "account_name": "ชื่อบัญชีผู้รับ (เฉพาะชื่อ ไม่ต้องมีธนาคาร)", "date": "YYYY-MM-DD (วันที่โอนในรูปแบบ Gregorian)"}\nถ้าไม่ใช่สลิปโอนเงินหรืออ่านไม่ได้ให้ตอบ: {"error": "not a slip"}' }
          ]
        }]
      })
    })
    const apiData = await apiRes.json()
    console.log('[slip-scan] status:', apiRes.status, 'body:', JSON.stringify(apiData).slice(0, 400))
    // Handle Anthropic error response
    if (apiData?.type === 'error' || apiData?.error) {
      const errMsg = apiData?.error?.message ?? apiData?.message ?? JSON.stringify(apiData)
      return reply(replyToken, [{ type: 'text', text: `⚠️ Claude API error:\n${errMsg}` }])
    }
    rawText = apiData?.content?.[0]?.text ?? ''
    console.log('[slip-scan] raw text:', rawText)
    const jsonMatch = rawText.match(/\{[\s\S]*\}/)
    if (jsonMatch) scanResult = JSON.parse(jsonMatch[0])
  } catch (e) {
    console.error('[slip-scan] error:', e)
    return reply(replyToken, [{ type: 'text', text: `⚠️ เกิดข้อผิดพลาดในการสแกนสลิป\n${String(e)}` }])
  }

  if (scanResult.error) {
    return // ไม่ใช่สลิป — ไม่ตอบ (รูปทั่วไป)
  }
  if (!scanResult.amount) {
    return reply(replyToken, [{ type: 'text', text: '🔍 รับรูปแล้ว แต่ไม่พบยอดเงินในสลิป\nลองส่งรูปใหม่ที่ชัดขึ้นได้เลยครับ' }])
  }

  // Determine category
  const category = scanResult.account_name ? categorizeByAccount(scanResult.account_name) : null

  // Find branch: ค้นจาก line_group_id ที่บันทึกไว้ก่อน (ไม่พึ่ง group API),
  // fallback ไป getGroupName ถ้ายังไม่เคยบันทึก
  let branchId: number | null = null
  if (source?.type === 'group' && source.groupId) {
    const { rows: direct } = await pool.query(
      'SELECT id FROM branches WHERE line_group_id=$1 LIMIT 1', [source.groupId]
    )
    if (direct[0]) {
      branchId = direct[0].id
    } else {
      const groupName = await getGroupName(source.groupId)
      if (groupName) {
        const branch = await findBranchByGroupName(groupName)
        if (branch) {
          branchId = branch.id
          saveGroupId(branch.id, source.groupId)
        }
      }
    }
  } else {
    // DM เท่านั้น: fallback ไปดูทะเบียน LINE user
    const ub = await getBranchFromLineUser(userId)
    if (ub) branchId = ub.branch_id
  }

  // Save slip as pending_confirm — ใช้วันที่ส่งสลิปใน LINE (event timestamp) เสมอ ไม่ใช้วันที่ในสลิป
  const ts = eventTimestamp ?? Date.now()
  const today = new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })

  const { rows: [slip] } = await pool.query(`
    INSERT INTO slips (branch_id, category, amount, account_name, slip_date, status, line_image_id)
    VALUES ($1, $2, $3, $4, $5, 'pending_confirm', $6)
    RETURNING id, amount, account_name, slip_date, created_at
  `, [
    branchId,
    category ?? 'other',
    scanResult.amount,
    scanResult.account_name ?? null,
    today,
    messageId,
  ])

  return reply(replyToken, [slipConfirmCard(slip)])
  } catch (e) {
    console.error('[handleImage] error:', e)
    return reply(replyToken, [{ type: 'text', text: `⚠️ เกิดข้อผิดพลาดในการสแกนสลิป\n${String(e)}` }])
  }
}

// ── Webhook entry ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const body = await req.text()
  const sig  = req.headers.get('x-line-signature') ?? ''
  if (!verifySignature(body, sig))
    return NextResponse.json({ error: 'invalid signature' }, { status: 403 })

  const { events = [] } = JSON.parse(body)

  // ── Text-based pre-filter: scan text events ในชุดเดียวกัน ────────────────────
  // ถ้า user ส่ง text ที่มีคีย์เวิร์ดบ่งชี้ว่าไม่ใช่สลิป → ข้ามการสแกนรูปของ user นั้น
  const NON_SLIP_KEYWORDS = ['ใบจอง', 'จองสินค้า', 'booking', 'ใบกำกับ', 'ใบแจ้งหนี้', 'invoice', 'ใบเสร็จ']
  const skipSlipUsers = new Set<string>()
  for (const ev of events as Record<string, unknown>[]) {
    if (ev.type === 'message') {
      const msg = ev.message as Record<string, unknown>
      if (msg?.type === 'text') {
        const text = String(msg.text ?? '').toLowerCase()
        const uid  = (ev.source as Record<string, string>)?.userId
        if (uid && NON_SLIP_KEYWORDS.some(kw => text.includes(kw.toLowerCase()))) {
          skipSlipUsers.add(uid)
        }
      }
    }
  }

  await Promise.all(events.map(async (ev: Record<string, unknown>) => {
    const source      = ev.source as Record<string, string>
    const userId      = source?.userId ?? ''
    const replyToken  = ev.replyToken as string

    // ── DEBUG: log every incoming event ──────────────────────────────────────
    const _msg = ev.message as Record<string, unknown> | undefined
    console.log('[LINE event]', JSON.stringify({
      type:    ev.type,
      src:     source?.type,
      groupId: source?.groupId ?? null,
      userId:  userId.slice(0, 10),
      text:    _msg?.type === 'text' ? String(_msg.text).slice(0, 80) : (_msg?.type ?? null),
    }))

    // Auto-register กลุ่ม "ออกใบจอง" (รองรับมีเว้นวรรคหรือไม่ก็ได้)
    if (source?.type === 'group' && source.groupId) {
      const gName = await getGroupName(source.groupId).catch(() => null)
      const normalized = (gName ?? '').replace(/\s+/g, '')
      if (normalized === 'ออกใบจอง') {
        await ensureTable()
        await setSetting('order_notify_group_id', source.groupId).catch(() => {})
        console.log('[LINE] registered order_notify_group_id:', source.groupId, 'from group:', gName)
      }
    }

    try {
      if (ev.type === 'postback') {
        const data = (ev.postback as Record<string, string>)?.data ?? ''
        const params = (ev.postback as { params?: Record<string, string> })?.params
        await handlePostback(data, userId, replyToken, source, params)
      } else if (ev.type === 'message') {
        const msg = ev.message as Record<string, unknown>
        if (msg?.type === 'text')  await handleText(msg.text as string, userId, replyToken, source)
        if (msg?.type === 'location') await handleLocation(Number(msg.latitude), Number(msg.longitude), userId, replyToken)
        if (msg?.type === 'image') await handleImage(msg.id as string, userId, replyToken, source, ev.timestamp as number, skipSlipUsers.has(userId))
      }
    } catch (e) {
      console.error('[webhook] unhandled error for event', ev.type, e)
      // replyToken อาจหมดอายุแล้ว — ใช้ push แทนเพื่อแจ้ง error
      const pushTo = source?.groupId ?? source?.userId ?? userId
      if (pushTo) {
        try { await push(pushTo, [{ type: 'text', text: `⚠️ เกิดข้อผิดพลาด\n${String(e)}` }]) } catch {}
      }
    }
  }))

  return NextResponse.json({ ok: true })
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'LINE webhook active',
    env: {
      PROMPTPAY_ID:              !!process.env.PROMPTPAY_ID,
      PROMPTPAY_ID_length:       process.env.PROMPTPAY_ID?.length ?? 0,
      ANTHROPIC_API_KEY:         !!process.env.ANTHROPIC_API_KEY,
      LINE_CHANNEL_ACCESS_TOKEN: !!process.env.LINE_CHANNEL_ACCESS_TOKEN,
      LINE_CHANNEL_SECRET:       !!process.env.LINE_CHANNEL_SECRET,
      RAILWAY_PUBLIC_DOMAIN:     process.env.RAILWAY_PUBLIC_DOMAIN ?? '(not set)',
    }
  })
}
