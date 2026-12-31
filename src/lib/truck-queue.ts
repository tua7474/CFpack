// ── คิวรถ (จองรถ) ─────────────────────────────────────────────────────────────
// รอบเช้า จันทร์–เสาร์ รถ 2 คัน (ชื่อรถอยู่ที่ src/lib/trucks.ts) · จองล่วงหน้าได้ 7 วัน · ปิดจองเที่ยงวันก่อนหน้า
// เต็มคัน (main) : ยอดก่อนแวต ≥ 25,000 → เป็นสาขาหลักของรอบ (1 รอบ = 1 สาขาหลัก)
// รอพ่วง (pool)  : ยอดก่อนแวต ≥ 5,000
//   - พ่วงรอบสาขาหลัก : ยอดพ่วงรวมไม่เกิน pool_cap (ตั้งต้น 10,000) · อ้อมไม่เกิน 15 กม.
//   - กลุ่มรวมพ่วง    : ไม่เกิน 5 สาขา · อ้อมไม่เกิน 15 กม. · รถออกเมื่อยอดรวม ≥ 25,000
// ระยะ = เส้นตรง × 1.3 จากพิกัดสาขา (branches.lat/lng) และโกดัง (system_settings warehouse_lat/lng)
// ใบจองที่อยู่ในคิว → พักบิลอัตโนมัติ จนกว่าจุดส่งนั้นจะถูกกด "ส่งแล้ว" (วันเริ่มคิดเงิน = วันส่ง)
import pool from '@/lib/db'
import { haversineKm } from '@/lib/route-optimizer'
import { truckName } from '@/lib/trucks'

export type QueueType = 'full' | 'pool'
export const FULL_MIN = 25000
export const POOL_MIN = 5000
export const POOL_CAP_DEFAULT = 10000
export const POOL_MAX_BRANCHES = 5
export const MAX_DETOUR_KM = 15
export const ROAD_FACTOR = 1.3
export const QUEUE_HOLD_PREFIX = 'รอส่งตามคิวรถ'
const DAYS_AHEAD = 7
const TRUCKS = [1, 2] as const
const THAI_DOW = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.']
const THAI_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

// ── schema ──────────────────────────────────────────────────────────────────────
let schemaReady = false
export async function ensureQueueSchema() {
  if (schemaReady) return
  await pool.query(`ALTER TABLE delivery_trips ADD COLUMN IF NOT EXISTS queue_type VARCHAR(10)`).catch(() => {})
  await pool.query(`ALTER TABLE delivery_trips ADD COLUMN IF NOT EXISTS main_branch_id INT`).catch(() => {})
  await pool.query(`ALTER TABLE delivery_trips ADD COLUMN IF NOT EXISTS pool_cap DECIMAL(12,2) NOT NULL DEFAULT ${POOL_CAP_DEFAULT}`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS trip_id INT`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS queue_type VARCHAR(10)`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS queue_date DATE`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS queue_truck SMALLINT`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS queue_note TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS is_on_hold BOOLEAN NOT NULL DEFAULT false`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS hold_reason TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS hold_at TIMESTAMPTZ`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS hold_by TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE booking_orders ADD COLUMN IF NOT EXISTS billing_start_date DATE`).catch(() => {})
  await pool.query(`
    CREATE TABLE IF NOT EXISTS booking_order_hold_log (
      id SERIAL PRIMARY KEY, order_no TEXT NOT NULL, action TEXT NOT NULL, reason TEXT,
      acted_by TEXT, billing_start_date DATE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`).catch(() => {})
  schemaReady = true
}

// ── วันที่ (เวลาไทย) ───────────────────────────────────────────────────────────
function bkkNow(now = new Date()) { return new Date(now.getTime() + 7 * 3600_000) }   // ใช้ getUTC* = เวลาไทย
export function bkkToday(now = new Date()): string { return bkkNow(now).toISOString().slice(0, 10) }
function addDays(ymd: string, n: number): string {
  const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10)
}
export function dayLabel(ymd: string): string {
  const d = new Date(ymd + 'T00:00:00Z')
  return `${THAI_DOW[d.getUTCDay()]} ${d.getUTCDate()} ${THAI_MON[d.getUTCMonth()]}`
}
export function slotLabel(ymd: string, truck: number) { return `รอบเช้า ${dayLabel(ymd)} · ${truckName(truck)}` }

// วันที่จองได้: พรุ่งนี้ถึง 7 วัน ไม่รวมวันอาทิตย์ · ปิดจองเที่ยงวันก่อนหน้า
export function queueDays(now = new Date()): { date: string; label: string; closed: boolean }[] {
  const today = bkkToday(now)
  const bn = bkkNow(now)
  const afterNoon = bn.getUTCHours() >= 12
  const out: { date: string; label: string; closed: boolean }[] = []
  for (let i = 1; i <= DAYS_AHEAD; i++) {
    const date = addDays(today, i)
    if (new Date(date + 'T00:00:00Z').getUTCDay() === 0) continue
    out.push({ date, label: dayLabel(date), closed: i === 1 && afterNoon })
  }
  return out
}

// ยอดก่อนแวต: ช่องโนแวต + ช่องรวมแวต ÷ 1.07
export function preVatOf(o: { nv_total?: unknown; v_total?: unknown; total_amount?: unknown }): number {
  const nv = Number(o.nv_total ?? 0) || 0
  const v  = Number(o.v_total ?? 0) || 0
  if (nv || v) return Math.round((nv + v / 1.07) * 100) / 100
  return Math.round((Number(o.total_amount ?? 0) / 1.07) * 100) / 100
}

// ── ข้อมูลรอบ ──────────────────────────────────────────────────────────────────
type Pt = { lat: number; lng: number }
type StopRow = { id: number; stop_order: number; branch_id: number; branch_name: string; delivery_type: string; order_nos: string[]; status: string; lat: number | null; lng: number | null }
type OrderAmt = { order_no: string; branch_id: number | null; amount: number }
type TripRow = {
  id: number; truck_no: number; trip_date: string; status: string
  queue_type: string | null; main_branch_id: number | null; pool_cap: number
  stops: StopRow[]; orders: OrderAmt[]
}

async function warehousePt(): Promise<Pt | null> {
  const { rows } = await pool.query(`SELECT key, value FROM system_settings WHERE key IN ('warehouse_lat','warehouse_lng')`).catch(() => ({ rows: [] as { key: string; value: string }[] }))
  const m = Object.fromEntries(rows.map((r: { key: string; value: string }) => [r.key, r.value]))
  const lat = parseFloat(m.warehouse_lat), lng = parseFloat(m.warehouse_lng)
  return isFinite(lat) && isFinite(lng) ? { lat, lng } : null
}
async function branchPt(branchId: number): Promise<{ name: string; pt: Pt | null } | null> {
  const { rows } = await pool.query(`SELECT name, lat::float AS lat, lng::float AS lng FROM branches WHERE id = $1`, [branchId])
  if (!rows[0]) return null
  const { lat, lng } = rows[0]
  return { name: rows[0].name, pt: lat != null && lng != null ? { lat, lng } : null }
}

async function loadTrips(dates: string[], excludeOrderNo?: string | null): Promise<Map<string, TripRow>> {
  const map = new Map<string, TripRow>()
  if (!dates.length) return map
  const { rows: trips } = await pool.query(`
    SELECT id, truck_no, to_char(trip_date, 'YYYY-MM-DD') AS trip_date, status, queue_type, main_branch_id, pool_cap::float AS pool_cap
      FROM delivery_trips
     WHERE trip_date = ANY($1::date[]) AND round = 'เช้า' AND status != 'cancelled'
     ORDER BY id`, [dates])
  if (!trips.length) return map
  const ids = trips.map((t: { id: number }) => t.id)
  const { rows: stops } = await pool.query(`
    SELECT s.id, s.trip_id, s.stop_order, s.branch_id, s.branch_name, s.delivery_type, s.order_nos, s.status,
           b.lat::float AS lat, b.lng::float AS lng
      FROM delivery_trip_stops s LEFT JOIN branches b ON b.id = s.branch_id
     WHERE s.trip_id = ANY($1::int[]) ORDER BY s.trip_id, s.stop_order, s.id`, [ids])
  const { rows: orders } = await pool.query(`
    SELECT order_no, branch_id, trip_id, nv_total, v_total, total_amount
      FROM booking_orders WHERE trip_id = ANY($1::int[]) AND status != 'cancelled'`, [ids])
  for (const t of trips) {
    const key = `${t.trip_date}|${t.truck_no}`
    if (map.has(key)) continue   // ใช้รอบแรกของช่องนั้น
    map.set(key, {
      ...t, pool_cap: Number(t.pool_cap ?? POOL_CAP_DEFAULT),
      stops: stops.filter((s: { trip_id: number }) => s.trip_id === t.id),
      orders: orders.filter((o: { trip_id: number; order_no: string }) => o.trip_id === t.id && o.order_no !== excludeOrderNo)
        .map((o: { order_no: string; branch_id: number | null; nv_total: unknown; v_total: unknown; total_amount: unknown }) =>
          ({ order_no: o.order_no, branch_id: o.branch_id, amount: preVatOf(o) })),
    })
  }
  return map
}

const roadKm = (a: Pt, b: Pt) => haversineKm(a.lat, a.lng, b.lat, b.lng) * ROAD_FACTOR

// ระยะอ้อมเพิ่ม เมื่อแทรกสาขา c เข้าเส้นทาง โกดัง → จุดส่ง → โกดัง
// afterFirst = ต้องส่งหลังสาขาหลัก (จุดแรก) · คืน null ถ้าพิกัดไม่ครบ
function detourKm(depot: Pt | null, route: (Pt | null)[], c: Pt | null, afterFirst: boolean): { km: number; pos: number } | null {
  if (!depot || !c || route.some(p => !p)) return null
  const pts = route as Pt[]
  let best = Infinity, bestPos = pts.length
  const startPos = afterFirst && pts.length ? 1 : 0
  for (let pos = startPos; pos <= pts.length; pos++) {
    const prev = pos === 0 ? depot : pts[pos - 1]
    const next = pos === pts.length ? depot : pts[pos]
    const extra = roadKm(prev, c) + roadKm(c, next) - roadKm(prev, next)
    if (extra < best) { best = extra; bestPos = pos }
  }
  return { km: Math.max(0, Math.round(best * 10) / 10), pos: bestPos }
}

// ── มุมมองคิวของสาขา (ใช้ทั้งการ์ดไลน์และหน้าใบจอง) ──────────────────────────────
export type SlotView = {
  truck: number; selectable: boolean
  state: 'free' | 'main' | 'pool' | 'admin' | 'closed'
  title: string; sub: string; mine: boolean
}
export type DayView = { date: string; label: string; closed: boolean; slots: SlotView[] }

export async function getQueueView(branchId: number, type: QueueType, excludeOrderNo?: string | null): Promise<{ days: DayView[]; branchName: string; noCoords: boolean }> {
  await ensureQueueSchema()
  const days = queueDays()
  const trips = await loadTrips(days.map(d => d.date), excludeOrderNo)
  const depot = await warehousePt()
  const me = await branchPt(branchId)
  const myPt = me?.pt ?? null
  const fmt = (n: number) => Math.round(n).toLocaleString('th-TH')
  const out: DayView[] = days.map(d => ({
    date: d.date, label: d.label, closed: d.closed,
    slots: TRUCKS.map(truck => {
      const t = trips.get(`${d.date}|${truck}`)
      const activeStops = t ? t.stops.filter(s => s.status === 'pending') : []
      const mine = !!t && t.stops.some(s => s.branch_id === branchId)
      if (d.closed) return { truck, selectable: false, state: 'closed' as const, title: 'ปิดจองแล้ว', sub: '', mine }
      if (!t) {
        return type === 'full'
          ? { truck, selectable: true, state: 'free' as const, title: 'ว่าง', sub: 'จองเต็มคันได้', mine: false }
          : { truck, selectable: true, state: 'free' as const, title: 'ว่าง', sub: `เริ่มรวมพ่วง 1/${POOL_MAX_BRANCHES}`, mine: false }
      }
      if (!t.queue_type) return { truck, selectable: false, state: 'admin' as const, title: 'แอดมินจัดรอบแล้ว', sub: '', mine }
      const poolSum = t.orders.filter(o => o.branch_id !== t.main_branch_id || t.queue_type === 'pool').reduce((s, o) => s + o.amount, 0)
      if (t.queue_type === 'main') {
        const mainName = t.stops.find(s => s.branch_id === t.main_branch_id)?.branch_name ?? 'สาขาหลัก'
        if (type === 'full') return { truck, selectable: false, state: 'main' as const, title: 'เต็มคันแล้ว', sub: mainName, mine }
        const remain = Math.max(0, t.pool_cap - t.orders.filter(o => o.branch_id !== t.main_branch_id).reduce((s, o) => s + o.amount, 0))
        if (t.main_branch_id === branchId) return { truck, selectable: false, state: 'main' as const, title: 'สาขานี้เป็นสาขาหลัก', sub: '', mine: true }
        if (remain < POOL_MIN && !mine) return { truck, selectable: false, state: 'main' as const, title: 'พ่วงเต็มแล้ว', sub: mainName, mine }
        const dt = mine ? { km: 0, pos: 0 } : detourKm(depot, activeStops.map(s => s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : null), myPt, true)
        if (dt && dt.km > MAX_DETOUR_KM) return { truck, selectable: false, state: 'main' as const, title: 'ไม่ผ่านเส้นทาง', sub: `อ้อม ~${dt.km} กม.`, mine }
        return { truck, selectable: true, state: 'main' as const, title: `พ่วง ${mainName}`,
          sub: `${dt ? (mine ? 'อยู่ในรอบแล้ว' : `อ้อม ~${dt.km} กม.`) : 'ไม่มีพิกัด'} · เหลือ ฿${fmt(remain)}`, mine }
      }
      // รอบรวมพ่วง
      const branches = new Set(t.stops.map(s => s.branch_id))
      if (type === 'full') return { truck, selectable: false, state: 'pool' as const, title: 'มีรอบรวมพ่วงแล้ว', sub: `${branches.size}/${POOL_MAX_BRANCHES} สาขา`, mine }
      if (!mine && branches.size >= POOL_MAX_BRANCHES) return { truck, selectable: false, state: 'pool' as const, title: 'รวมพ่วงครบ 5 สาขา', sub: '', mine }
      const dt = mine ? { km: 0, pos: 0 } : detourKm(depot, activeStops.map(s => s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : null), myPt, false)
      if (dt && dt.km > MAX_DETOUR_KM) return { truck, selectable: false, state: 'pool' as const, title: 'ไม่ผ่านเส้นทาง', sub: `อ้อม ~${dt.km} กม.`, mine }
      return { truck, selectable: true, state: 'pool' as const,
        title: `รวมพ่วง ${branches.size}/${POOL_MAX_BRANCHES} สาขา`, sub: `฿${fmt(poolSum)}/${fmt(FULL_MIN)}${mine ? ' · อยู่ในรอบแล้ว' : dt ? ` · อ้อม ~${dt.km} กม.` : ''}`, mine }
    }),
  }))
  return { days: out, branchName: me?.name ?? '', noCoords: !myPt || !depot }
}

// ── จอง / ย้าย / คืนคิว ─────────────────────────────────────────────────────────
export type QueueReq = { date: string; truck: number; type: QueueType }
type ReserveResult = { ok: true; label: string } | { ok: false; message: string }

async function holdText(date: string, truck: number) { return `${QUEUE_HOLD_PREFIX}: ${slotLabel(date, truck)}` }

// ตรวจว่าจองได้ไหม (ไม่เขียนข้อมูล)
export async function checkReserve(branchId: number, req: QueueReq, amount: number, orderNo?: string | null): Promise<ReserveResult> {
  await ensureQueueSchema()
  const day = queueDays().find(d => d.date === req.date)
  if (!day) return { ok: false, message: 'วันที่เลือกจองไม่ได้ (จองได้ จันทร์–เสาร์ ภายใน 7 วัน)' }
  if (day.closed) return { ok: false, message: `รอบ ${slotLabel(req.date, req.truck)} ปิดจองแล้ว (ปิดเที่ยงวันก่อนหน้า)` }
  if (!TRUCKS.includes(req.truck as 1 | 2)) return { ok: false, message: 'เลือกรถไม่ถูกต้อง' }
  if (req.type === 'full' && amount < FULL_MIN) return { ok: false, message: `เต็มคันต้องมียอดก่อนแวตอย่างน้อย ฿${FULL_MIN.toLocaleString('th-TH')} (ตอนนี้ ฿${Math.round(amount).toLocaleString('th-TH')})` }
  if (req.type === 'pool' && amount < POOL_MIN) return { ok: false, message: `รอพ่วงต้องมียอดก่อนแวตอย่างน้อย ฿${POOL_MIN.toLocaleString('th-TH')} (ตอนนี้ ฿${Math.round(amount).toLocaleString('th-TH')})` }
  const view = await getQueueView(branchId, req.type, orderNo)
  const slot = view.days.find(d => d.date === req.date)?.slots.find(s => s.truck === req.truck)
  if (!slot || !slot.selectable) return { ok: false, message: `รอบ ${slotLabel(req.date, req.truck)} เลือกไม่ได้แล้ว (${slot?.title ?? 'ไม่พบรอบ'}) กรุณาเลือกรอบใหม่` }
  if (req.type === 'pool' && slot.state === 'main') {
    const trips = await loadTrips([req.date], orderNo)
    const t = trips.get(`${req.date}|${req.truck}`)
    if (t) {
      const used = t.orders.filter(o => o.branch_id !== t.main_branch_id).reduce((s, o) => s + o.amount, 0)
      if (used + amount > t.pool_cap) return { ok: false, message: `ยอดพ่วงเกิน (รอบนี้พ่วงได้อีก ฿${Math.max(0, Math.round(t.pool_cap - used)).toLocaleString('th-TH')}) กรุณาเลือกรอบอื่น` }
    }
  }
  return { ok: true, label: slotLabel(req.date, req.truck) }
}

// คิวเดียวทั้งระบบ (แอป cf รันเครื่องเดียว) — กันสองสาขากดจองช่องเดียวกันพร้อมกัน
let lockChain: Promise<unknown> = Promise.resolve()
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lockChain.then(fn, fn)
  lockChain = run.catch(() => {})
  return run
}

// เอาใบจองออกจากจุดส่งเดิม (ไม่แตะพักบิล) · รอบที่ว่างแล้วถูกยกเลิก · สาขาหลักออก → กลายเป็นรอบรวมพ่วง
async function detachOrder(orderNo: string) {
  const { rows } = await pool.query(`SELECT trip_id FROM booking_orders WHERE order_no = $1`, [orderNo])
  const tripId: number | null = rows[0]?.trip_id ?? null
  if (!tripId) return
  const { rows: stops } = await pool.query(
    `SELECT id, order_nos, status, branch_id FROM delivery_trip_stops WHERE trip_id = $1 AND $2 = ANY(order_nos)`, [tripId, orderNo])
  for (const s of stops) {
    if (s.status !== 'pending') continue   // จุดที่ส่งแล้ว/ข้ามแล้ว เก็บไว้เป็นประวัติ
    const left = (s.order_nos as string[]).filter(n => n !== orderNo)
    if (left.length) await pool.query(`UPDATE delivery_trip_stops SET order_nos = $1 WHERE id = $2`, [left, s.id])
    else await pool.query(`DELETE FROM delivery_trip_stops WHERE id = $1`, [s.id])
  }
  await pool.query(`UPDATE booking_orders SET trip_id = NULL WHERE order_no = $1`, [orderNo])
  const { rows: trip } = await pool.query(`SELECT id, queue_type, main_branch_id, status FROM delivery_trips WHERE id = $1`, [tripId])
  const t = trip[0]
  if (!t || !t.queue_type || t.status !== 'pending') return
  const { rows: remain } = await pool.query(`SELECT branch_id, delivery_type FROM delivery_trip_stops WHERE trip_id = $1`, [tripId])
  if (!remain.length) { await pool.query(`UPDATE delivery_trips SET status = 'cancelled' WHERE id = $1`, [tripId]); return }
  if (t.queue_type === 'main' && !remain.some((r: { branch_id: number }) => r.branch_id === t.main_branch_id)) {
    // สาขาหลักยกเลิก → รอบนั้นกลายเป็นรอบรวมพ่วง
    await pool.query(`UPDATE delivery_trips SET queue_type = 'pool', main_branch_id = NULL WHERE id = $1`, [tripId])
  }
}

async function renumber(tripId: number) {
  const { rows } = await pool.query(`SELECT id FROM delivery_trip_stops WHERE trip_id = $1 ORDER BY stop_order, id`, [tripId])
  for (let i = 0; i < rows.length; i++) await pool.query(`UPDATE delivery_trip_stops SET stop_order = $1 WHERE id = $2`, [i + 1, rows[i].id])
}

// ใส่ใบจองเข้าช่อง (ไม่ตรวจเงื่อนไข — เรียกหลัง checkReserve ภายใต้ lock)
async function attachOrder(orderNo: string, branchId: number, req: QueueReq, note: string | null) {
  const trips = await loadTrips([req.date], orderNo)
  let t = trips.get(`${req.date}|${req.truck}`)
  let tripId: number
  if (!t) {
    const { rows } = await pool.query(`
      INSERT INTO delivery_trips (truck_no, trip_date, round, created_by, queue_type, main_branch_id, pool_cap)
      VALUES ($1, $2, 'เช้า', 'จองรถ', $3, $4, $5) RETURNING id`,
      [req.truck, req.date, req.type === 'full' ? 'main' : 'pool', req.type === 'full' ? branchId : null, POOL_CAP_DEFAULT])
    tripId = rows[0].id
    t = undefined
  } else {
    tripId = t.id
    if (req.type === 'full' && t.queue_type === 'pool' && t.stops.length === 0) {
      await pool.query(`UPDATE delivery_trips SET queue_type = 'main', main_branch_id = $1 WHERE id = $2`, [branchId, tripId])
    }
  }
  const me = await branchPt(branchId)
  const existing = t?.stops.find(s => s.branch_id === branchId && s.status === 'pending')
  if (existing) {
    await pool.query(`UPDATE delivery_trip_stops SET order_nos = array_append(order_nos, $1) WHERE id = $2 AND NOT ($1 = ANY(order_nos))`, [orderNo, existing.id])
    if (req.type === 'full') await pool.query(`UPDATE delivery_trip_stops SET delivery_type = 'ส่งตรง' WHERE id = $1`, [existing.id])
  } else {
    const active = (t?.stops ?? []).filter(s => s.status === 'pending')
    let pos = active.length
    if (req.type === 'full') pos = 0
    else {
      const dt = detourKm(await warehousePt(), active.map(s => s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : null), me?.pt ?? null, t?.queue_type === 'main')
      if (dt) pos = dt.pos
    }
    // ขยับลำดับจุดที่อยู่หลังตำแหน่งที่แทรก
    const after = active.slice(pos)
    for (const s of after) await pool.query(`UPDATE delivery_trip_stops SET stop_order = stop_order + 1 WHERE id = $1`, [s.id])
    const order = pos < active.length ? active[pos].stop_order : (active.length ? Math.max(...active.map(s => s.stop_order)) + 1 : 1)
    await pool.query(`
      INSERT INTO delivery_trip_stops (trip_id, stop_order, branch_id, branch_name, delivery_type, order_nos)
      VALUES ($1, $2, $3, $4, $5, $6)`,
      [tripId, order, branchId, me?.name ?? '', req.type === 'full' ? 'ส่งตรง' : 'รอพ่วง', [orderNo]])
    await renumber(tripId)
  }
  await pool.query(`
    UPDATE booking_orders
       SET trip_id = $1, queue_type = $2, queue_date = $3, queue_truck = $4,
           is_on_hold = true, hold_reason = $5, hold_at = COALESCE(hold_at, NOW()), hold_by = COALESCE(hold_by, 'จองรถ'),
           billing_start_date = NULL, queue_note = COALESCE($6, queue_note), updated_at = NOW()
     WHERE order_no = $7`,
    [tripId, req.type, req.date, req.truck, await holdText(req.date, req.truck), note, orderNo])
  return tripId
}

// ดึงแซงคิว: เมื่อมีสาขาหลักจองรอบนี้ → ดึงใบรอพ่วงที่อยู่วันเดียวกันหรือหลังกว่า และวิ่งผ่าน เข้ามาพ่วง
async function pullPoolInto(tripId: number) {
  const { rows: tr } = await pool.query(`SELECT id, truck_no, to_char(trip_date,'YYYY-MM-DD') AS d, queue_type, main_branch_id, pool_cap::float AS cap FROM delivery_trips WHERE id = $1`, [tripId])
  const T = tr[0]
  if (!T || T.queue_type !== 'main') return
  const depot = await warehousePt()
  const { rows: cands } = await pool.query(`
    SELECT o.order_no, o.branch_id, o.nv_total, o.v_total, o.total_amount, o.trip_id, b.lat::float AS lat, b.lng::float AS lng
      FROM booking_orders o
      JOIN delivery_trips t ON t.id = o.trip_id
      LEFT JOIN branches b ON b.id = o.branch_id
     WHERE o.queue_type = 'pool' AND o.status != 'cancelled' AND o.trip_id != $1
       AND t.status = 'pending' AND t.trip_date >= $2::date AND o.branch_id IS NOT NULL AND o.branch_id != $3
     ORDER BY o.created_at ASC`, [tripId, T.d, T.main_branch_id])
  for (const c of cands) {
    if (c.lat == null || c.lng == null || !depot) continue   // ไม่มีพิกัด → ไม่ดึงอัตโนมัติ
    const trips = await loadTrips([T.d])
    const cur = trips.get(`${T.d}|${T.truck_no}`)
    if (!cur || cur.id !== tripId) return
    const used = cur.orders.filter(o => o.branch_id !== cur.main_branch_id).reduce((s, o) => s + o.amount, 0)
    const amt = preVatOf(c)
    if (used + amt > cur.pool_cap) continue
    const active = cur.stops.filter(s => s.status === 'pending')
    const dt = detourKm(depot, active.map(s => s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : null), { lat: c.lat, lng: c.lng }, true)
    if (!dt || dt.km > MAX_DETOUR_KM) continue
    await detachOrder(c.order_no)
    await attachOrder(c.order_no, c.branch_id, { date: T.d, truck: T.truck_no, type: 'pool' },
      `🚚 ใบจอง ${c.order_no} ถูกเลื่อนไปพ่วง ${slotLabel(T.d, T.truck_no)}`)
  }
}

// จอง/ย้ายคิวของใบจอง (เรียกหลังบันทึกใบจองแล้ว)
export async function reserveQueue(orderNo: string, req: QueueReq): Promise<ReserveResult> {
  await ensureQueueSchema()
  return withLock(async () => {
    const { rows } = await pool.query(
      `SELECT order_no, branch_id, nv_total, v_total, total_amount, trip_id, to_char(queue_date, 'YYYY-MM-DD') AS qd, queue_truck, queue_type, status
         FROM booking_orders WHERE order_no = $1`, [orderNo])
    const o = rows[0]
    if (!o) return { ok: false, message: 'ไม่พบใบจอง' }
    if (!o.branch_id) return { ok: false, message: 'ใบจองนี้ไม่มีสาขา จองคิวรถไม่ได้' }
    const amount = preVatOf(o)
    const chk = await checkReserve(o.branch_id, req, amount, orderNo)
    if (!chk.ok) return chk
    const sameSlot = !!o.trip_id && o.queue_type === req.type && Number(o.queue_truck) === req.truck && o.qd === req.date
    if (!sameSlot) {
      await detachOrder(orderNo)
      const tripId = await attachOrder(orderNo, o.branch_id, req, null)
      if (req.type === 'full') await pullPoolInto(tripId)
    }
    return { ok: true, label: chk.label }
  })
}

// เอาใบจองออกจากคิว (เปลี่ยนจัดส่ง / ยกเลิก) · ถ้าพักบิลเพราะคิวรถ → ปลดพักบิล
export async function releaseQueue(orderNo: string, opts: { unhold: boolean }) {
  await ensureQueueSchema()
  await withLock(async () => {
    await detachOrder(orderNo)
    await pool.query(`
      UPDATE booking_orders SET queue_type = NULL, queue_date = NULL, queue_truck = NULL,
        is_on_hold = CASE WHEN $2 AND hold_reason LIKE $3 THEN false ELSE is_on_hold END,
        hold_reason = CASE WHEN $2 AND hold_reason LIKE $3 THEN NULL ELSE hold_reason END
      WHERE order_no = $1`, [orderNo, opts.unhold, QUEUE_HOLD_PREFIX + '%'])
  })
}

// ── จุดส่ง: ส่งแล้ว / ส่งไม่สำเร็จ ───────────────────────────────────────────────
export async function onStopDelivered(stopId: number) {
  await ensureQueueSchema()
  const { rows } = await pool.query(`SELECT trip_id, order_nos FROM delivery_trip_stops WHERE id = $1`, [stopId])
  if (!rows[0]) return
  const today = bkkToday()
  const { rows: orders } = await pool.query(
    `SELECT order_no FROM booking_orders WHERE order_no = ANY($1::text[]) AND trip_id = $2 AND is_on_hold = true AND hold_reason LIKE $3`,
    [rows[0].order_nos, rows[0].trip_id, QUEUE_HOLD_PREFIX + '%'])
  for (const o of orders) {
    await pool.query(`
      UPDATE booking_orders SET is_on_hold = false, hold_reason = NULL, billing_start_date = $1, updated_at = NOW()
       WHERE order_no = $2`, [today, o.order_no])
    await pool.query(`INSERT INTO booking_order_hold_log (order_no, action, reason, acted_by, billing_start_date) VALUES ($1, 'resume', 'ส่งตามคิวรถแล้ว', 'คิวรถ', $2)`, [o.order_no, today])
  }
}

// ส่งไม่สำเร็จ → พักบิลต่อ และหารอบถัดไปให้อัตโนมัติ
export async function onStopFailed(stopId: number) {
  await ensureQueueSchema()
  const { rows } = await pool.query(
    `SELECT s.trip_id, s.order_nos, to_char(t.trip_date, 'YYYY-MM-DD') AS d
       FROM delivery_trip_stops s JOIN delivery_trips t ON t.id = s.trip_id WHERE s.id = $1`, [stopId])
  if (!rows[0]) return
  const { rows: orders } = await pool.query(
    `SELECT order_no, branch_id, queue_type FROM booking_orders WHERE order_no = ANY($1::text[]) AND trip_id = $2 AND status != 'cancelled'`,
    [rows[0].order_nos, rows[0].trip_id])
  for (const o of orders) {
    await pool.query(`UPDATE booking_orders SET trip_id = NULL WHERE order_no = $1`, [o.order_no])
    // หารอบที่ "หลัง" วันที่ส่งไม่สำเร็จเท่านั้น
    await requeue(o.order_no, o.branch_id, (o.queue_type === 'full' ? 'full' : 'pool'), 'ส่งไม่สำเร็จ', rows[0].d)
  }
}

async function requeue(orderNo: string, branchId: number | null, type: QueueType, reason: string, afterDate?: string) {
  if (!branchId) return
  const { rows } = await pool.query(`SELECT nv_total, v_total, total_amount FROM booking_orders WHERE order_no = $1`, [orderNo])
  const amount = rows[0] ? preVatOf(rows[0]) : 0
  const view = await getQueueView(branchId, type, orderNo)
  // รอพ่วง: เลือกพ่วงรอบสาขาหลักก่อน → รอบรวมพ่วง → ช่องว่าง (วันที่เร็วสุด)
  const order: SlotView['state'][] = type === 'pool' ? ['main', 'pool', 'free'] : ['free']
  for (const st of order) {
    for (const d of view.days) {
      if (afterDate && d.date <= afterDate) continue
      for (const s of d.slots) {
        if (!s.selectable || s.state !== st) continue
        const req: QueueReq = { date: d.date, truck: s.truck, type }
        const chk = await checkReserve(branchId, req, amount, orderNo)
        if (!chk.ok) continue
        await withLock(async () => {
          await detachOrder(orderNo)
          const tripId = await attachOrder(orderNo, branchId, req, `🚚 ${reason} — ใบจอง ${orderNo} ย้ายไป ${slotLabel(d.date, s.truck)}`)
          if (type === 'full') await pullPoolInto(tripId)
        })
        return
      }
    }
  }
  await pool.query(`UPDATE booking_orders SET queue_note = $1, queue_date = NULL, queue_truck = NULL WHERE order_no = $2`,
    [`🚚 ${reason} — ใบจอง ${orderNo} ยังไม่มีรอบว่าง กรุณาพิมพ์ "จองรถ" เลือกรอบใหม่`, orderNo])
}

// ข้อความแจ้งสาขา (แสดงบนการ์ดครั้งเดียวแล้วลบ)
export async function takeQueueNotes(branchId: number): Promise<string[]> {
  await ensureQueueSchema()
  const { rows } = await pool.query(`
    WITH x AS (SELECT order_no, queue_note FROM booking_orders WHERE branch_id = $1 AND queue_note IS NOT NULL)
    UPDATE booking_orders b SET queue_note = NULL FROM x WHERE b.order_no = x.order_no
    RETURNING x.queue_note AS note`, [branchId])
  return rows.map((r: { note: string }) => r.note).filter(Boolean)
}
