import pool from '@/lib/db'

// ── หน้าร้าน (ข้อมูลสำหรับลูกค้า) ─────────────────────────────────────────────
// ตารางแยกจาก branches (ระบบใบจอง/สต็อก) เพื่อไม่ให้กระทบระบบเดิม
// แอดมินแก้ได้ในหน้า "สาขาและตัวแทน" · บอท LINE กระดาษฝอยไทยอ่านไปตอบลูกค้า

export type Storefront = {
  id: number
  name: string
  keywords: string       // คำที่ลูกค้าอาจพิมพ์ คั่นด้วย , (ใช้จับชื่อสาขา)
  phone: string
  line_id: string
  hours_weekday: string
  hours_sat: string
  hours_sun: string
  parking: string
  directions: string
  map_url: string
  active: boolean
  sort_order: number
}

export const STOREFRONT_FIELDS = ['name', 'keywords', 'phone', 'line_id', 'hours_weekday', 'hours_sat', 'hours_sun', 'parking', 'directions', 'map_url'] as const

// ข้อมูลตั้งต้น จากโบรชัวร์กล่อง CFpack 2026 (ใส่ให้ครั้งแรกครั้งเดียว หลังจากนั้นแก้ในหน้าเว็บ)
// [ชื่อ, คำค้น, เบอร์, LINE, จ–ศ, เสาร์, อาทิตย์, ที่จอด, คำบอกทาง, ชื่อในตาราง branches (คัดลอกลิงก์แผนที่)]
const SEED: [string, string, string, string, string, string, string, string, string, string | null][] = [
  ['พุทธมณฑลสาย4', 'สาย4,สาย 4,พุทธมณฑลสาย4,พุทธมณฑล สาย 4', '0909705312', 'cfpack', '8:00–20:00', '8:00–20:00', '10:00–20:00', 'มอไซค์ 10 · รถเก๋ง 10 · กระบะ 3', 'เลยหมู่บ้านมณเฑียรทองเพียง 4 ห้อง ริมถนนใหญ่', 'สาย4'],
  ['มาเจริญ', 'มาเจริญ,เพชรเกษม81,เพชรเกษม 81', '0822966876', 'joo866', '8:00–20:00', '8:00–20:00', '10:00–20:00', 'มอไซค์ 20 · รถเก๋ง 20 · กระบะ 9', 'ข้ามแยกเลียบคลองภาษีเจริญฝั่งเหนือ อยู่ขวามือ', 'มาเจริญ'],
  ['พระราม4', 'พระราม4,พระราม 4', '0929156362', '@hop.shop', '8:00–17:30', '8:00–17:30', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 1 · กระบะ 0', 'หัวมุมแยกพระราม4 ตัดมหานคร', 'พระราม4'],
  ['กรุงธนบุรี 1/1', 'กรุงธนบุรี,วงเวียนใหญ่,BTSวงเวียนใหญ่', '0820419668', 'cfpackBTS', '9:00–19:00', '9:00–18:00', '13:00–18:00', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 0', 'BTS วงเวียนใหญ่ ทางออก 3 บันไดตรงป้ายรถเมล์', 'กรุงธนบุรี'],
  ['สนามบินน้ำ', 'สนามบินน้ำ,นนทบุรี', '0970290821', 'cfpacknont', '9:00–20:00', '9:00–17:00', '13:00–20:00', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 0', 'สามแยกสนามบินน้ำ อยู่ติดกับสำนักงานประปานนทบุรี', 'สนามบินน้ำ'],
  ['มหาชัย', 'มหาชัย,สมุทรสาคร', '0924851067', 'cfpack_mhc', '8:00–18:00', '8:00–17:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 0', 'อยู่ตรงสี่แยกเทศบาลเมืองสมุทรสาคร', 'มหาชัย'],
  ['ตลาดรังสิต', 'รังสิต,ตลาดรังสิต', '0835514944', '@cfpackrs', '8:00–19:00', '8:00–17:00', '13:00–19:00', 'มอไซค์ 10 · รถเก๋ง 4 · กระบะ 2', 'อยู่ในตลาดรังสิต ติดกับลานจอดรถรายเดือน 3', 'รังสิต'],
  ['เพชรเกษม 23', 'เพชรเกษม23,เพชรเกษม 23', '0800763941', 'cfpackpks23', '9:30–18:30', '9:30–16:30', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 1', 'เลย รพ.พญาไท3 มา 2 ป้ายรถเมล์ ก่อนถึงซอยเพชรเกษม23', 'เพชรเกษม23'],
  ['สุขสวัสดิ์ 31/1', 'สุขสวัสดิ์,สุขสวัสดิ์31,สุขสวัสดิ์ 31', '0955215555', 'uthumma', '9:30–16:00', '9:30–16:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 1', 'ริมถนนใหญ่ ปากซอย 31/1 เลยแยกประชาอุทิศ ซอยแรกซ้ายมือ', 'สุขสวัสดิ์31/1'],
  ['อุดมสุข', 'อุดมสุข,สุขุมวิท103,สุขุมวิท 103', '0881209669', '@cfpackuds', '9:00–19:00', '9:00–17:00', '13:00–17:00', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 1', 'จากถนนศรีนครินทร์ 450 ม. อยู่ขวามือตรงข้ามซอย 60', 'อุดมสุข'],
  ['ตลาดสาย 2', 'สาย2,สาย 2,ตลาดสาย2,พุทธมณฑลสาย2', '0984435842', 'CFpacksai2', '8:00–20:00', '8:00–20:00', '8:00–18:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'ก่อนถึงตลาดสาย2 เพียง 100 เมตร', 'สาย2'],
  ['บางใหญ่บ้านบัวทอง', 'บางใหญ่,บ้านบัวทอง,บัวทอง', '0656213641', 'CFpackbbt', '8:00–20:00', '8:00–20:00', '8:00–18:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'อยู่ริมถนนใหญ่ ก่อนถึงหมู่บ้านบ้านบัวทอง', 'บางใหญ่'],
  ['ท่าฉลอม', 'ท่าฉลอม', '0896698768', 'CFpackTCL', '8:00–18:00', '8:00–18:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 3 · กระบะ 1', 'เลย ธ.กรุงเทพมา 6 ห้อง ติดเซเว่น ก่อนถึงโรงพยาบาลนครท่าฉลอม', 'ท่าฉลอม'],
  ['ม.รามคำแหง 2', 'ราม2,ม.ราม2,รามคำแหง2,รามคำแหง 2,ม.รามคำแหง', '0806846811, 0926378182', 'CFpackMRU2', '9:00–19:00', '9:00–18:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'อยู่ตรงข้ามตลาดนัมเบอร์วัน ใต้อพาร์ทเมนท์ ติดกับกิฟฟารีน', 'ม.ราม2'],
  ['คลองโยง', 'คลองโยง', '0947651778', 'CFpackKY', '8:00–19:00', '8:00–18:00', '10:00–18:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'หน้าหมู่บ้านอาภากร 3 เลยมา 3 ห้อง ติดกับสมหวังเงินสั่งได้', 'คลองโยง'],
  ['อ่อนนุช', 'อ่อนนุช,สวนหลวง', '0909694887', '@CFpackONNUT', '9:00–19:00', '9:00–17:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'ตรงข้ามตลาดเอี่ยมสมบัติ บนถนนศรีนครินทร์ ก่อนถึงแยกสวนหลวง', 'อ่อนนุช'],
  ['เอกชัยกอล์ฟ', 'เอกชัยกอล์ฟ,เอกชัย กอล์ฟ', '0658421997', '@jinner24', '8:00–20:00', '8:00–17:00', '13:00–20:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'ร้านอยู่หลังเซเว่น เอกชัยกอล์ฟ', 'เอกชัยกอล์ฟ'],
  ['ไมอามี่บางปู', 'บางปู,ไมอามี่,ไมอามี่บางปู,สมุทรปราการ', '0991614528', 'CFpackBANGPU', '9:00–19:00', '9:00–19:00', '9:00–19:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'อยู่ในไมอามี่ เบย์ไซด์ บางปู หลังเซเว่น ในร้านมี J&T', null],
  ['สวนผัก', 'สวนผัก,สวนผัก32', '0955249601', '@486cnram', '8:30–19:00', '8:30–19:00', 'หยุด', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'อยู่ตรงข้ามร้านหมูเจริญ และลานจอดรถตลาดกรุงนนท์', 'สวนผัก32'],
  ['ศรีนครินทร์', 'ศรีนครินทร์,แกรนด์ ปตท,Grand PTT', '0909687365', '090-968-7365', '8:00–18:00', '8:00–18:00', '8:00–18:00', 'มอไซค์ 10 · รถเก๋ง 2 · กระบะ 1', 'อยู่ในโครงการ Grand PTT Park Mall ใกล้ ๆ ไทวัสดุ', 'ศรีนครินทร์'],
  ['ขายกล่องสำเพ็ง', 'สำเพ็ง,ท่าดินแดง,boxzone', '0893928915', '@boxzone', 'ขายออนไลน์ ตอบ 24 ชม.', 'ขายออนไลน์ ตอบ 24 ชม.', 'ขายออนไลน์ ตอบ 24 ชม.', '', 'ร้านออนไลน์ (ย้ายจากสำเพ็งมาอยู่ที่ถนนท่าดินแดง)', null],
]

let ready: Promise<void> | null = null

export function ensureStorefronts() {
  if (!ready) ready = (async () => {
    const { rows } = await pool.query(`SELECT to_regclass('public.storefronts') AS t`)
    const existed = !!rows[0]?.t
    await pool.query(`CREATE TABLE IF NOT EXISTS storefronts (
      id            SERIAL PRIMARY KEY,
      name          TEXT NOT NULL,
      keywords      TEXT NOT NULL DEFAULT '',
      phone         TEXT NOT NULL DEFAULT '',
      line_id       TEXT NOT NULL DEFAULT '',
      hours_weekday TEXT NOT NULL DEFAULT '',
      hours_sat     TEXT NOT NULL DEFAULT '',
      hours_sun     TEXT NOT NULL DEFAULT '',
      parking       TEXT NOT NULL DEFAULT '',
      directions    TEXT NOT NULL DEFAULT '',
      map_url       TEXT NOT NULL DEFAULT '',
      active        BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order    INT NOT NULL DEFAULT 0,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`)
    if (existed) return
    // ใส่ข้อมูลตั้งต้นครั้งแรกครั้งเดียว (ตารางเพิ่งสร้าง) + คัดลอกลิงก์แผนที่จากตารางสาขาเดิม (อ่านอย่างเดียว)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows: n } = await client.query(`SELECT COUNT(*)::int AS c FROM storefronts`)
      if (n[0].c === 0) {
        for (let i = 0; i < SEED.length; i++) {
          const [name, kw, phone, line, wd, sat, sun, park, dir, branchName] = SEED[i]
          await client.query(
            `INSERT INTO storefronts (name, keywords, phone, line_id, hours_weekday, hours_sat, hours_sun, parking, directions, map_url, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
               COALESCE((SELECT map_url FROM branches WHERE name = $10 AND map_url IS NOT NULL LIMIT 1), ''), $11)`,
            [name, kw, phone, line, wd, sat, sun, park, dir, branchName ?? '', (i + 1) * 10])
        }
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
  })().catch(e => { ready = null; throw e })
  return ready
}

export async function listStorefronts(onlyActive = false): Promise<Storefront[]> {
  await ensureStorefronts()
  const { rows } = await pool.query(
    `SELECT id, name, keywords, phone, line_id, hours_weekday, hours_sat, hours_sun, parking, directions, map_url, active, sort_order
     FROM storefronts ${onlyActive ? 'WHERE active' : ''} ORDER BY sort_order, id`)
  return rows
}
