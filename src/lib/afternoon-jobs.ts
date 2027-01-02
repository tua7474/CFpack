// ── งานรอบบ่าย (ลงงานทางไลน์) + สรุปรอบวิ่งรายสัปดาห์ ─────────────────────────
// พิมพ์ในไลน์:  รอบบ่าย/รับกระดาษสาย5/มาส่งหน้าร้าน   (ลงวันอื่น: รอบบ่าย 31/12/รับ…/ส่ง…)
// ระยะ = โกดัง → จุดที่ 1 → … → กลับโกดัง (เส้นตรง × 1.3) คำนวณจากพิกัดที่จำไว้
// กดเลือกรถ/เปลี่ยนวัน/ยกเลิก ได้เฉพาะ คนขับ 2 คน ผู้จัดการรถ 2 คน และแอดมิน
// ไม่แตะตารางเดิม (delivery_trips / delivery_trip_stops) — ใช้ตารางใหม่ afternoon_places, afternoon_jobs
import pool from '@/lib/db'
import { haversineKm } from '@/lib/route-optimizer'
import { truckName } from '@/lib/trucks'
import { bkkToday, dayLabel, ROAD_FACTOR } from '@/lib/truck-queue'

export type PmStop = { kind: 'รับ' | 'ส่ง'; name: string; key: string }
export type PmJob = {
  id: number; job_date: string; stops: PmStop[]; distance_km: number | null
  truck_no: number | null; status: 'need_coords' | 'open' | 'assigned' | 'cancelled'
  created_by_name: string | null; assigned_by_name: string | null
}
type Pt = { lat: number; lng: number }

// ── ตาราง ──────────────────────────────────────────────────────────────────────
let schemaReady = false
export async function ensurePmSchema() {
  if (schemaReady) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS afternoon_places (
      id          SERIAL PRIMARY KEY,
      name        VARCHAR(200) NOT NULL,
      name_key    VARCHAR(200) NOT NULL UNIQUE,
      lat         DOUBLE PRECISION,
      lng         DOUBLE PRECISION,
      created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
    )`)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS afternoon_jobs (
      id                SERIAL PRIMARY KEY,
      job_date          DATE NOT NULL,
      stops             JSONB NOT NULL DEFAULT '[]',
      distance_km       NUMERIC(7,1),
      truck_no          SMALLINT CHECK (truck_no IN (1, 2)),
      status            VARCHAR(20) NOT NULL DEFAULT 'open'
                          CHECK (status IN ('need_coords','open','assigned','cancelled')),
      raw_text          TEXT,
      created_by        VARCHAR(100),
      created_by_name   VARCHAR(200),
      assigned_by       VARCHAR(100),
      assigned_by_name  VARCHAR(200),
      assigned_at       TIMESTAMP,
      group_id          VARCHAR(100),
      created_at        TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMP NOT NULL DEFAULT NOW()
    )`)
  await pool.query(`CREATE INDEX IF NOT EXISTS afternoon_jobs_date_idx ON afternoon_jobs (job_date)`)
  schemaReady = true
}

// ── ตัวช่วย ────────────────────────────────────────────────────────────────────
export function nameKey(s: string) { return s.toLowerCase().replace(/\s+/g, '') }
const branchKey = (s: string) => nameKey(s).replace(/^สาขา/, '')
function addDays(ymd: string, n: number) {
  const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10)
}
const ymdOf = (v: unknown) => v instanceof Date
  ? new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  : String(v).slice(0, 10)
const km1 = (n: number) => Math.round(n * 10) / 10
export const fmtKm = (n: number | null | undefined) => n == null ? '–' : km1(Number(n)).toLocaleString('th-TH')

// ── อ่านข้อความ "รอบบ่าย/…" ────────────────────────────────────────────────────
// คืน null = ไม่ใช่ข้อความรอบบ่าย (บอทเงียบ)
export type ParseResult =
  | { ok: true; date: string; stops: PmStop[] }
  | { ok: false; error: string }
export function parsePmText(text: string, today = bkkToday()): ParseResult | null {
  const s = text.replace(/[\u200B\u200C\u200D\uFEFF]/g, '').trim()
  if (!s.startsWith('รอบบ่าย')) return null
  const rest = s.slice('รอบบ่าย'.length)
  // ต้องมี / หรือขึ้นบรรทัดใหม่ต่อท้าย ("รอบบ่าย" เฉย ๆ หรือ "รอบบ่ายนี้ …" = ไม่ใช่คำสั่ง)
  if (!/^\s*[\/\n]|^\s*\d{1,2}\s*[\/\-.]\s*\d{1,2}/.test(rest)) return null
  const segs = rest.split(/[\/\n]/).map(x => x.trim()).filter(Boolean)

  // วันที่ (ถ้ามี): 31/12 · 31/12/69 · 31/12/2569 · 31-12 · 31.12
  let date = today
  let d: number | null = null, m: number | null = null, y: number | null = null
  if (segs[0] && /^\d{1,2}[\-.]\d{1,2}([\-.]\d{2,4})?$/.test(segs[0])) {
    const p = segs.shift()!.split(/[\-.]/).map(Number); d = p[0]; m = p[1]; y = p[2] ?? null
  } else if (segs.length >= 2 && /^\d{1,2}$/.test(segs[0]) && /^\d{1,2}$/.test(segs[1])) {
    d = Number(segs.shift()); m = Number(segs.shift())
    if (segs[0] && /^\d{2,4}$/.test(segs[0])) y = Number(segs.shift())
  }
  if (d != null && m != null) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return { ok: false, error: 'วันที่ไม่ถูกต้อง ตัวอย่าง: รอบบ่าย 31/12/รับ…/ส่ง…' }
    const ty = Number(today.slice(0, 4))
    let year: number
    if (y == null) {
      year = ty
      const cand = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      const diff = (Date.parse(cand) - Date.parse(today)) / 86400000
      if (diff > 180) year--
      else if (diff < -180) year++
    } else if (y >= 2400) year = y - 543
    else if (y >= 1900) year = y
    else year = y >= 50 ? 2500 + y - 543 : 2000 + y      // 69 = พ.ศ. 2569 · 27 = ค.ศ. 2027
    date = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const chk = new Date(date + 'T00:00:00Z')
    if (isNaN(chk.getTime()) || chk.getUTCDate() !== d) return { ok: false, error: 'วันที่ไม่ถูกต้อง ตัวอย่าง: รอบบ่าย 31/12/รับ…/ส่ง…' }
  }

  const stops: PmStop[] = []
  for (const seg of segs) {
    const mm = seg.match(/^(มารับ|ไปรับ|รับ|มาส่ง|ไปส่ง|ส่ง)\s*(.*)$/)
    if (!mm) return { ok: false, error: `ไม่เข้าใจ "${seg}"\nแต่ละจุดต้องขึ้นต้นด้วย รับ หรือ ส่ง` }
    const name = mm[2].trim()
    if (!name) return { ok: false, error: `ใส่ชื่อสถานที่ต่อท้าย "${mm[1]}" ด้วยครับ` }
    stops.push({ kind: mm[1].includes('รับ') ? 'รับ' : 'ส่ง', name, key: nameKey(name) })
  }
  const need: string[] = []
  if (!stops.some(x => x.kind === 'รับ')) need.push('รับ…')
  if (!stops.some(x => x.kind === 'ส่ง')) need.push('ส่ง…')
  if (need.length) return { ok: false, error: `ข้อมูลยังไม่ครบ ขาด ${need.join(' และ ')}\nตัวอย่าง: รอบบ่าย/รับกระดาษสาย5/มาส่งหน้าร้าน` }
  if (stops.length > 10) return { ok: false, error: 'ใส่ได้ไม่เกิน 10 จุดต่องาน' }
  return { ok: true, date, stops }
}

// ── พิกัด ──────────────────────────────────────────────────────────────────────
export async function getWarehouse(): Promise<Pt | null> {
  const { rows } = await pool.query(`SELECT key, value FROM system_settings WHERE key IN ('warehouse_lat','warehouse_lng')`).catch(() => ({ rows: [] as { key: string; value: string }[] }))
  const m = Object.fromEntries(rows.map((r: { key: string; value: string }) => [r.key, r.value]))
  const lat = parseFloat(m.warehouse_lat), lng = parseFloat(m.warehouse_lng)
  return isFinite(lat) && isFinite(lng) ? { lat, lng } : null
}

// หาพิกัดของชื่อสถานที่: ที่จำไว้ของรอบบ่ายก่อน แล้วค่อยดูชื่อสาขา (ใช้พิกัดสาขา ไม่แก้ข้อมูลสาขา)
async function coordsFor(keys: string[]): Promise<Map<string, Pt>> {
  const out = new Map<string, Pt>()
  if (!keys.length) return out
  const { rows: pl } = await pool.query(
    `SELECT name_key, lat, lng FROM afternoon_places WHERE name_key = ANY($1) AND lat IS NOT NULL AND lng IS NOT NULL`, [keys])
  for (const r of pl) out.set(r.name_key, { lat: Number(r.lat), lng: Number(r.lng) })
  const left = keys.filter(k => !out.has(k))
  if (left.length) {
    const { rows: br } = await pool.query(`SELECT name, lat::float AS lat, lng::float AS lng FROM branches WHERE lat IS NOT NULL AND lng IS NOT NULL`).catch(() => ({ rows: [] as { name: string; lat: number; lng: number }[] }))
    for (const k of left) {
      const b = br.find((x: { name: string }) => branchKey(x.name) === k.replace(/^สาขา/, ''))
      if (b) out.set(k, { lat: b.lat, lng: b.lng })
    }
  }
  return out
}

export async function missingPlaces(stops: PmStop[]): Promise<PmStop[]> {
  const have = await coordsFor([...new Set(stops.map(s => s.key))])
  const seen = new Set<string>()
  return stops.filter(s => !have.has(s.key) && !seen.has(s.key) && seen.add(s.key))
}

export async function calcJobKm(stops: PmStop[]): Promise<number | null> {
  const wh = await getWarehouse()
  if (!wh) return null
  const have = await coordsFor([...new Set(stops.map(s => s.key))])
  const pts: Pt[] = [wh]
  for (const s of stops) { const p = have.get(s.key); if (!p) return null; pts.push(p) }
  pts.push(wh)
  let sum = 0
  for (let i = 1; i < pts.length; i++) sum += haversineKm(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng)
  return km1(sum * ROAD_FACTOR)
}

export async function savePlace(name: string, lat: number, lng: number) {
  await ensurePmSchema()
  await pool.query(`
    INSERT INTO afternoon_places (name, name_key, lat, lng) VALUES ($1, $2, $3, $4)
    ON CONFLICT (name_key) DO UPDATE SET lat=EXCLUDED.lat, lng=EXCLUDED.lng, updated_at=NOW()`,
    [name.trim(), nameKey(name), lat, lng])
}

function validPt(lat: number, lng: number): Pt | null {
  return isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat, lng } : null
}
function coordsInText(s: string): Pt | null {
  const t = decodeURIComponent(s.replace(/\+/g, ' '))
  const pats = [
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /[?&](?:q|query|ll|center|destination|daddr)=(?:loc:)?\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
    /\/(?:place|search|dir\/[^/]*)\/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  ]
  for (const p of pats) { const m = t.match(p); if (m) { const v = validPt(+m[1], +m[2]); if (v) return v } }
  return null
}
// อ่านพิกัดจากข้อความ: "13.75,100.50" หรือ ลิงก์ Google Maps (ลิงก์ย่อ maps.app.goo.gl จะตามลิงก์ให้)
export async function parseCoordsInput(text: string): Promise<{ pt: Pt | null; isLink: boolean }> {
  const s = text.trim()
  const plain = s.match(/^(-?\d{1,3}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)$/)
  if (plain) return { pt: validPt(+plain[1], +plain[2]), isLink: false }
  const url = s.match(/https?:\/\/\S+/)?.[0]
  if (!url || !/google\.|goo\.gl|maps\./i.test(url)) return { pt: null, isLink: false }
  let cur = url
  for (let i = 0; i < 5; i++) {
    const p = coordsInText(cur)
    if (p) return { pt: p, isLink: true }
    try {
      const res = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(6000) })
      const loc = res.headers.get('location')
      if (loc) { cur = new URL(loc, cur).toString(); continue }
      if (res.ok) {
        const html = (await res.text()).slice(0, 200000)
        const p2 = coordsInText(html.match(/https:\/\/www\.google\.[^"'\s]*\/maps\/[^"'\s]+/)?.[0] ?? '') ?? coordsInText(html)
        return { pt: p2, isLink: true }
      }
    } catch { /* ignore */ }
    break
  }
  return { pt: null, isLink: true }
}

// ── งาน ─────────────────────────────────────────────────────────────────────────
function rowToJob(r: Record<string, unknown>): PmJob {
  return {
    id: Number(r.id), job_date: ymdOf(r.job_date), stops: (r.stops as PmStop[]) ?? [],
    distance_km: r.distance_km == null ? null : Number(r.distance_km),
    truck_no: r.truck_no == null ? null : Number(r.truck_no), status: r.status as PmJob['status'],
    created_by_name: (r.created_by_name as string) ?? null, assigned_by_name: (r.assigned_by_name as string) ?? null,
  }
}
export async function getJob(id: number): Promise<PmJob | null> {
  await ensurePmSchema()
  const { rows } = await pool.query(`SELECT * FROM afternoon_jobs WHERE id=$1`, [id])
  return rows[0] ? rowToJob(rows[0]) : null
}

export async function createJob(p: { date: string; stops: PmStop[]; raw: string; userId: string; userName: string | null; groupId?: string | null }) {
  await ensurePmSchema()
  const missing = await missingPlaces(p.stops)
  const km = missing.length ? null : await calcJobKm(p.stops)
  const { rows } = await pool.query(`
    INSERT INTO afternoon_jobs (job_date, stops, distance_km, status, raw_text, created_by, created_by_name, group_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [p.date, JSON.stringify(p.stops), km, missing.length ? 'need_coords' : 'open', p.raw, p.userId, p.userName, p.groupId ?? null])
  return { job: rowToJob(rows[0]), missing }
}

// เรียกหลังบันทึกพิกัด: ถ้าครบแล้วคำนวณระยะ เปลี่ยนเป็นรอคนรับ
export async function refreshJob(id: number): Promise<{ job: PmJob | null; missing: PmStop[] }> {
  const job = await getJob(id)
  if (!job) return { job: null, missing: [] }
  const missing = await missingPlaces(job.stops)
  if (!missing.length) {
    const km = await calcJobKm(job.stops)
    const status = job.status === 'need_coords' ? 'open' : job.status
    await pool.query(`UPDATE afternoon_jobs SET distance_km=$2, status=$3, updated_at=NOW() WHERE id=$1`, [id, km, status])
  }
  return { job: await getJob(id), missing }
}

export async function assignJob(id: number, truck: number, by: string, byName: string | null) {
  await pool.query(`
    UPDATE afternoon_jobs SET truck_no=$2, status='assigned', assigned_by=$3, assigned_by_name=$4, assigned_at=NOW(), updated_at=NOW()
    WHERE id=$1 AND status IN ('open','assigned')`, [id, truck, by, byName])
  return getJob(id)
}
export async function setJobDate(id: number, date: string) {
  await pool.query(`UPDATE afternoon_jobs SET job_date=$2, updated_at=NOW() WHERE id=$1 AND status<>'cancelled'`, [id, date])
  return getJob(id)
}
export async function cancelJob(id: number, by: string, byName: string | null) {
  await pool.query(`UPDATE afternoon_jobs SET status='cancelled', assigned_by=$2, assigned_by_name=$3, updated_at=NOW() WHERE id=$1`, [id, by, byName])
  return getJob(id)
}

// ── สิทธิ์กด: คนขับ 2 · ผู้จัดการรถ 2 · แอดมิน ──────────────────────────────────
export type PmManager = { id: string; name: string }
export async function getPmManagers(): Promise<PmManager[]> {
  const { rows } = await pool.query(`SELECT value FROM system_settings WHERE key='pm_manager_line_ids'`).catch(() => ({ rows: [] as { value: string }[] }))
  try { const v = JSON.parse(rows[0]?.value ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
export async function setPmManagers(list: PmManager[]) {
  await pool.query(`INSERT INTO system_settings (key, value) VALUES ('pm_manager_line_ids', $1)
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(list.slice(-2))])
}
// เพิ่มผู้จัดการ (เกิน 2 คน → คนที่ลงไว้นานสุดหลุด)
export async function addPmManager(m: PmManager): Promise<{ list: PmManager[]; replaced: PmManager | null; already: boolean }> {
  const list = await getPmManagers()
  if (list.some(x => x.id === m.id)) return { list, replaced: null, already: true }
  const next = [...list, m]
  const replaced = next.length > 2 ? next.shift()! : null
  await setPmManagers(next)
  return { list: next, replaced, already: false }
}
export async function lineAdmin(userId: string): Promise<boolean> {
  if (!userId) return false
  const { rows } = await pool.query(`SELECT 1 FROM branch_phones WHERE line_user_id=$1 AND is_admin=true LIMIT 1`, [userId]).catch(() => ({ rows: [] }))
  return rows.length > 0
}
export async function canDispatch(userId: string): Promise<boolean> {
  if (!userId) return false
  const { rows } = await pool.query(`SELECT value FROM system_settings WHERE key IN ('driver_line_id_truck_1','driver_line_id_truck_2')`).catch(() => ({ rows: [] as { value: string }[] }))
  if (rows.some((r: { value: string }) => r.value === userId)) return true
  if ((await getPmManagers()).some(m => m.id === userId)) return true
  return lineAdmin(userId)
}

// ── ระยะที่วิ่งไปแล้วในวันนั้น (รอบวิ่งเดิม + งานบ่ายที่รับแล้ว) ──────────────────
export async function dayKm(date: string, excludeJobId?: number): Promise<{ 1: number; 2: number; morning: { 1: number; 2: number } }> {
  await ensurePmSchema()
  const out = { 1: 0, 2: 0, morning: { 1: 0, 2: 0 } }
  const { rows: tr } = await pool.query(`
    SELECT truck_no, round, COALESCE(SUM(COALESCE(total_distance_km, total_distance_calc, 0)),0)::float AS km
    FROM delivery_trips WHERE trip_date=$1 AND status<>'cancelled' GROUP BY truck_no, round`, [date]).catch(() => ({ rows: [] }))
  for (const r of tr as { truck_no: number; round: string; km: number }[]) {
    const t = Number(r.truck_no) as 1 | 2
    if (t !== 1 && t !== 2) continue
    out[t] += r.km
    if (r.round === 'เช้า') out.morning[t] += r.km
  }
  const { rows: jb } = await pool.query(`
    SELECT truck_no, COALESCE(SUM(distance_km),0)::float AS km FROM afternoon_jobs
    WHERE job_date=$1 AND status='assigned' AND id<>$2 GROUP BY truck_no`, [date, excludeJobId ?? 0])
  for (const r of jb as { truck_no: number; km: number }[]) { const t = Number(r.truck_no) as 1 | 2; if (t === 1 || t === 2) out[t] += r.km }
  out[1] = km1(out[1]); out[2] = km1(out[2])
  return out
}
const recommend = (k: { 1: number; 2: number }) => k[1] === k[2] ? null : (k[1] < k[2] ? 1 : 2)

// ── การ์ดไลน์ (โทนอ่อนกว่าการ์ดรอบเช้า · ตัวบางทั้งหมด) ────────────────────────
const PM_HEAD = '#e4ddcd', PM_HEAD_TX = '#6b6457', PM_BG = '#fcfaf5', PM_TX = '#5f594d', PM_SUB = '#a39c8d', PM_LINE = '#ece6d8'
const tag = (kind: 'รับ' | 'ส่ง') => ({
  type: 'box', layout: 'vertical', flex: 0, cornerRadius: '4px', paddingStart: '6px', paddingEnd: '6px', paddingTop: '1px', paddingBottom: '1px',
  backgroundColor: kind === 'รับ' ? '#eef3ea' : '#f7eee8',
  contents: [{ type: 'text', text: kind, size: 'xxs', color: kind === 'รับ' ? '#6e8a63' : '#9a6c55' }],
})
const header = (title: string, right: string) => ({
  type: 'box', layout: 'horizontal', alignItems: 'center', backgroundColor: PM_HEAD, paddingAll: '10px', spacing: 'sm',
  contents: [
    { type: 'text', text: title, color: PM_HEAD_TX, size: 'sm', flex: 3 },
    { type: 'text', text: right, color: PM_HEAD_TX, size: 'xxs', flex: 3, align: 'end' },
  ],
})
const txt = (text: string, o: Record<string, unknown> = {}) => ({ type: 'text', text, size: 'xxs', color: PM_SUB, wrap: true, ...o })
export const routeText = (stops: PmStop[]) => stops.map(s => `${s.kind} ${s.name}`).join(' → ')

export function buildJobCard(job: PmJob, km: { 1: number; 2: number }) {
  const rec = recommend(km)
  const btn = (label: string, data: string, active: boolean, action?: object) => ({
    type: 'box', layout: 'vertical', flex: 1, cornerRadius: '6px', paddingAll: '7px',
    backgroundColor: active ? '#ebe4d3' : '#ffffff', borderWidth: '1px', borderColor: active ? '#cfc6b2' : PM_LINE,
    action: action ?? { type: 'postback', data, displayText: label },
    contents: [{ type: 'text', text: label, size: 'xs', color: PM_TX, align: 'center', wrap: true }],
  })
  const body: object[] = [
    ...job.stops.map((s, i) => ({
      type: 'box', layout: 'horizontal', spacing: 'sm', alignItems: 'center', margin: i ? 'xs' : 'none',
      contents: [tag(s.kind), { type: 'text', text: s.name, size: 'sm', color: PM_TX, wrap: true, flex: 1 }],
    })),
    { type: 'separator', margin: 'md', color: PM_LINE },
    txt(job.distance_km != null ? `ระยะประมาณ ${fmtKm(job.distance_km)} กม. · โกดัง → ทุกจุด → กลับโกดัง` : 'ยังคำนวณระยะไม่ได้ (รอพิกัด)', { margin: 'sm' }),
    txt(`วันนี้วิ่งแล้ว · ${truckName(1)} ${fmtKm(km[1])} กม. · ${truckName(2)} ${fmtKm(km[2])} กม.`),
  ]
  if (job.status === 'cancelled') {
    body.push(txt(`✕ ยกเลิกงานแล้ว${job.assigned_by_name ? ' · โดย ' + job.assigned_by_name : ''}`, { color: '#b07a6a', margin: 'sm' }))
  } else if (job.status === 'assigned' && job.truck_no) {
    body.push(txt(`✅ ${truckName(job.truck_no)} รับงานแล้ว${job.assigned_by_name ? ' · กดโดย ' + job.assigned_by_name : ''}`, { color: '#6e8a63', size: 'xs', margin: 'sm' }))
  } else if (job.status === 'need_coords') {
    body.push(txt('⏳ รอพิกัดสถานที่ให้ครบก่อน', { color: '#b07a6a', margin: 'sm' }))
  } else if (rec) {
    body.push(txt(`👉 แนะนำ ${truckName(rec)} (วันนี้วิ่งน้อยกว่า)`, { color: PM_TX, size: 'xs', margin: 'sm' }))
  }
  if (job.status !== 'cancelled') {
    if (job.status !== 'need_coords') {
      body.push({ type: 'box', layout: 'horizontal', spacing: 'sm', margin: 'md', contents: [
        btn(truckName(1), `PMJ_T:${job.id}:1`, job.status === 'assigned' && job.truck_no === 1),
        btn(truckName(2), `PMJ_T:${job.id}:2`, job.status === 'assigned' && job.truck_no === 2),
      ] })
    }
    body.push({ type: 'box', layout: 'horizontal', spacing: 'sm', margin: 'sm', contents: [
      btn('📅 เปลี่ยนวันที่', '', false, { type: 'datetimepicker', label: 'เปลี่ยนวันที่', data: `PMJ_D:${job.id}`, mode: 'date', initial: job.job_date }),
      btn('✕ ยกเลิกงาน', `PMJ_X:${job.id}`, false),
    ] })
    body.push(txt('กดได้เฉพาะคนขับ ผู้จัดการ และแอดมิน', { margin: 'sm', align: 'center' }))
  }
  return {
    type: 'flex', altText: `🌤 งานรอบบ่าย ${dayLabel(job.job_date)} · ${routeText(job.stops)}`.slice(0, 390),
    contents: {
      type: 'bubble', size: 'kilo',
      header: header(`🌤 งานรอบบ่าย #${job.id}`, dayLabel(job.job_date)),
      body: { type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'none', backgroundColor: PM_BG, contents: body },
    },
  }
}

// การ์ด "จองรถบ่าย": งานบ่ายวันนี้ของแต่ละคัน + งานที่ยังไม่มีคนรับ + คำแนะนำ
export async function buildPmOverviewCard(today = bkkToday()) {
  await ensurePmSchema()
  const km = await dayKm(today)
  const { rows } = await pool.query(`
    SELECT * FROM afternoon_jobs
    WHERE status<>'cancelled' AND (job_date=$1 OR (status IN ('open','need_coords') AND job_date BETWEEN $2 AND $3))
    ORDER BY job_date, id`, [today, addDays(today, -7), addDays(today, 7)])
  const jobs = rows.map(rowToJob)
  const rec = recommend(km)
  const body: object[] = []
  for (const t of [1, 2] as const) {
    const mine = jobs.filter(j => j.job_date === today && j.status === 'assigned' && j.truck_no === t)
    body.push({ type: 'box', layout: 'vertical', margin: t === 1 ? 'none' : 'md', cornerRadius: '6px', paddingAll: '8px', backgroundColor: '#ffffff', borderWidth: '1px', borderColor: PM_LINE, contents: [
      { type: 'box', layout: 'horizontal', contents: [
        { type: 'text', text: truckName(t), size: 'sm', color: PM_TX, flex: 3 },
        { type: 'text', text: `${fmtKm(km[t])} กม.`, size: 'xs', color: PM_SUB, flex: 2, align: 'end' },
      ] },
      txt(`เช้า ${fmtKm(km.morning[t])} กม. · บ่าย ${mine.length} งาน`),
      ...mine.map(j => txt(`• ${routeText(j.stops)} (${fmtKm(j.distance_km)} กม.)`, { color: PM_TX, action: { type: 'postback', data: `PMJ_S:${j.id}` } })),
    ] })
  }
  const open = jobs.filter(j => j.status === 'open' || j.status === 'need_coords').slice(0, 6)
  body.push(txt(open.length ? `ยังไม่มีคนรับ ${open.length} งาน (กดเพื่อเปิดการ์ด)` : 'ไม่มีงานที่รอคนรับ', { margin: 'md', color: PM_TX, size: 'xs' }))
  for (const j of open) {
    body.push({ type: 'box', layout: 'vertical', margin: 'xs', cornerRadius: '4px', paddingAll: '6px', backgroundColor: '#f6f2e8',
      action: { type: 'postback', data: `PMJ_S:${j.id}`, displayText: `เปิดงานรอบบ่าย #${j.id}` },
      contents: [txt(`${dayLabel(j.job_date)} · ${routeText(j.stops)}${j.distance_km != null ? ` · ${fmtKm(j.distance_km)} กม.` : ''}`, { color: PM_TX })] })
  }
  if (rec) body.push(txt(`👉 งานบ่ายถัดไป แนะนำ ${truckName(rec)} (วันนี้วิ่งน้อยกว่า)`, { margin: 'md', color: PM_TX, size: 'xs' }))
  body.push({ type: 'separator', margin: 'md', color: PM_LINE })
  body.push(txt('ลงงาน: รอบบ่าย/รับ…/ส่ง…\nลงวันอื่น: รอบบ่าย 31/12/รับ…/ส่ง…\nหลายจุด: รอบบ่าย/รับ A/รับ B/ส่ง C', { margin: 'sm' }))
  return {
    type: 'flex', altText: `🌤 จองรถบ่าย ${dayLabel(today)}`,
    contents: {
      type: 'bubble', size: 'kilo',
      header: header('🌤 จองรถบ่าย', dayLabel(today)),
      body: { type: 'box', layout: 'vertical', paddingAll: '10px', spacing: 'none', backgroundColor: PM_BG, contents: body },
    },
  }
}

export function askCoordsMessage(name: string, left: number) {
  return {
    type: 'text',
    text: `📍 ยังไม่มีพิกัด "${name}"${left > 1 ? ` (เหลือ ${left} ที่)` : ''}\nกรุณาแชร์ตำแหน่ง หรือวางลิงก์ Google Maps\n(ส่งโดยคนที่ลงงานนี้ · พิมพ์ "ยกเลิก" เพื่อยกเลิกงาน)`,
    quickReply: { items: [
      { type: 'action', action: { type: 'location', label: '📍 แชร์ตำแหน่ง' } },
      { type: 'action', action: { type: 'message', label: 'ยกเลิก', text: 'ยกเลิก' } },
    ] },
  }
}

// ── สรุปรอบวิ่ง (หน้าจัดส่ง) ────────────────────────────────────────────────────
type Cell = { trips: number; pool: number; km: number }
export type RunSummary = {
  from: string; to: string
  trucks: { truck_no: number; name: string; morning: Cell; afternoon: Cell; total: Cell }[]
  unassigned: number; noKm: number
}
export async function runSummary(from: string, to: string): Promise<RunSummary> {
  await ensurePmSchema()
  const zero = (): Cell => ({ trips: 0, pool: 0, km: 0 })
  const t: Record<number, { morning: Cell; afternoon: Cell }> = { 1: { morning: zero(), afternoon: zero() }, 2: { morning: zero(), afternoon: zero() } }
  let noKm = 0
  const { rows: tr } = await pool.query(`
    SELECT t.truck_no, t.round,
      COALESCE(t.total_distance_km, t.total_distance_calc)::float AS km,
      (SELECT COUNT(*) FROM delivery_trip_stops s WHERE s.trip_id=t.id AND s.delivery_type='รอพ่วง' AND s.status<>'skipped')::int AS pool,
      (SELECT COUNT(*) FROM delivery_trip_stops s WHERE s.trip_id=t.id)::int AS n
    FROM delivery_trips t
    WHERE t.trip_date BETWEEN $1 AND $2 AND t.status<>'cancelled'`, [from, to]).catch(() => ({ rows: [] }))
  for (const r of tr as { truck_no: number; round: string; km: number | null; pool: number; n: number }[]) {
    const x = t[Number(r.truck_no)]; if (!x || r.n === 0) continue
    const c = r.round === 'บ่าย' ? x.afternoon : x.morning
    c.trips++; c.pool += r.pool; c.km += r.km ?? 0
    if (r.km == null) noKm++
  }
  const { rows: jb } = await pool.query(`
    SELECT truck_no, status, distance_km::float AS km FROM afternoon_jobs
    WHERE job_date BETWEEN $1 AND $2 AND status<>'cancelled'`, [from, to])
  let unassigned = 0
  for (const r of jb as { truck_no: number | null; status: string; km: number | null }[]) {
    if (r.status !== 'assigned' || !t[Number(r.truck_no)]) { unassigned++; continue }
    const c = t[Number(r.truck_no)].afternoon
    c.trips++; c.km += r.km ?? 0
    if (r.km == null) noKm++
  }
  return {
    from, to, unassigned, noKm,
    trucks: [1, 2].map(no => {
      const { morning, afternoon } = t[no]
      morning.km = km1(morning.km); afternoon.km = km1(afternoon.km)
      return { truck_no: no, name: truckName(no), morning, afternoon,
        total: { trips: morning.trips + afternoon.trips, pool: morning.pool + afternoon.pool, km: km1(morning.km + afternoon.km) } }
    }),
  }
}

// ── หน้าจัดส่ง: รายการงานบ่าย + สถานที่ ─────────────────────────────────────────
export async function listJobs(from: string, to: string) {
  await ensurePmSchema()
  const { rows } = await pool.query(`SELECT * FROM afternoon_jobs WHERE job_date BETWEEN $1 AND $2 ORDER BY job_date, id`, [from, to])
  return rows.map(rowToJob)
}
export async function listPlaces() {
  await ensurePmSchema()
  const { rows } = await pool.query(`SELECT id, name, lat, lng FROM afternoon_places ORDER BY name`)
  return rows as { id: number; name: string; lat: number | null; lng: number | null }[]
}
// แก้ชื่อ/พิกัดสถานที่ → อัปเดตชื่อในงานที่ใช้ที่นี้ และคำนวณระยะใหม่ (งานที่ยังไม่ยกเลิก)
export async function updatePlace(id: number, name: string, lat: number | null, lng: number | null): Promise<{ ok: boolean; error?: string }> {
  await ensurePmSchema()
  const { rows } = await pool.query(`SELECT name_key FROM afternoon_places WHERE id=$1`, [id])
  if (!rows[0]) return { ok: false, error: 'ไม่พบสถานที่' }
  const oldKey: string = rows[0].name_key, newKey = nameKey(name)
  if (!newKey) return { ok: false, error: 'ใส่ชื่อ' }
  if (newKey !== oldKey) {
    const { rows: dup } = await pool.query(`SELECT 1 FROM afternoon_places WHERE name_key=$1 AND id<>$2`, [newKey, id])
    if (dup.length) return { ok: false, error: 'มีชื่อนี้อยู่แล้ว' }
  }
  const pt = lat != null && lng != null ? validPt(lat, lng) : null
  if ((lat != null || lng != null) && !pt) return { ok: false, error: 'พิกัดไม่ถูกต้อง' }
  await pool.query(`UPDATE afternoon_places SET name=$2, name_key=$3, lat=$4, lng=$5, updated_at=NOW() WHERE id=$1`,
    [id, name.trim(), newKey, pt?.lat ?? null, pt?.lng ?? null])
  const { rows: jobs } = await pool.query(`SELECT id, stops FROM afternoon_jobs WHERE status<>'cancelled'`)
  for (const j of jobs as { id: number; stops: PmStop[] }[]) {
    if (!j.stops.some(s => s.key === oldKey || s.key === newKey)) continue
    const stops = j.stops.map(s => s.key === oldKey ? { ...s, name: name.trim(), key: newKey } : s)
    await pool.query(`UPDATE afternoon_jobs SET stops=$2, updated_at=NOW() WHERE id=$1`, [j.id, JSON.stringify(stops)])
    const miss = await missingPlaces(stops)
    const km = miss.length ? null : await calcJobKm(stops)
    await pool.query(`UPDATE afternoon_jobs SET distance_km=$2,
      status = CASE WHEN status='need_coords' AND $3 THEN 'open' WHEN status='open' AND NOT $3 THEN 'need_coords' ELSE status END
      WHERE id=$1`, [j.id, km, miss.length === 0])
  }
  return { ok: true }
}
