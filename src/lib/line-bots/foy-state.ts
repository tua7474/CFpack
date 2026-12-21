import crypto from 'crypto'
import pool from '@/lib/db'
import { signLink } from '@/lib/auth'

// ── สถานะบอทกระดาษฝอย: สวิตช์รวม + สถานะต่อลูกค้า ───────────────────────────
// เก็บแค่ user id, ชื่อ LINE, เวลาทักล่าสุด, คำลงท้าย และสถานะหยุดบอท — ไม่เก็บข้อความแชท

export type Pronoun = 'ครับ' | 'ค่ะ'
export const DEFAULT_PRONOUN: Pronoun = 'ครับ'
export const APP_URL = (process.env.APP_URL || 'https://cf-production-6234.up.railway.app').replace(/\/$/, '')

let ready: Promise<void> | null = null
export function ensureFoyTables() {
  if (!ready) ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS line_foy_users (
      user_id TEXT PRIMARY KEY,
      paused_until TIMESTAMPTZ,
      ai_window_start TIMESTAMPTZ,
      ai_count INT NOT NULL DEFAULT 0,
      last_notify TIMESTAMPTZ
    )`)
    await pool.query(`ALTER TABLE line_foy_users
      ADD COLUMN IF NOT EXISTS display_name TEXT,
      ADD COLUMN IF NOT EXISTS name_checked_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS pronoun TEXT,
      ADD COLUMN IF NOT EXISTS card_sent_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS bot_off BOOLEAN NOT NULL DEFAULT FALSE`)
    await pool.query(`CREATE TABLE IF NOT EXISTS line_foy_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)
  })().catch(e => { ready = null; throw e })
  return ready
}

// ── สวิตช์รวม เปิด/ปิดบอททั้งหมด ──
export async function botEnabled() {
  await ensureFoyTables()
  const { rows } = await pool.query(`SELECT value FROM line_foy_settings WHERE key='enabled'`)
  return rows[0]?.value !== 'off'
}
export async function setBotEnabled(on: boolean) {
  await ensureFoyTables()
  await pool.query(`INSERT INTO line_foy_settings (key, value) VALUES ('enabled', $1)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [on ? 'on' : 'off'])
}

// ── คำลงท้ายของลูกค้า → บอทตอบสลับเพศ (ลูกค้าผู้หญิง → ครับ, ลูกค้าผู้ชาย → ค่ะ) ──
export function detectPronoun(text: string): Pronoun | null {
  // "ค่า" เจอในคำว่า "ค่าส่ง" ได้ เลยนับเฉพาะตอนลงท้ายข้อความ
  const female = /(ค่ะ|คะ)/.test(text) || /(ค่า|คร่า|จ้า|จ้ะ)[\s!~.]*$/u.test(text)
  const male = /(ครับ|คับ|ครัช|คร้าบ|ฮับ)/.test(text)
  if (female && !male) return 'ครับ'
  if (male && !female) return 'ค่ะ'
  return null
}

// เปลี่ยนคำลงท้ายในข้อความของบอทให้ตรงกับที่ต้องตอบ (ข้อความตั้งต้นเขียนด้วย ค่ะ/คะ)
export function politeness(text: string, p: Pronoun) {
  if (p === 'ครับ') {
    return text.replace(/นะคะ/g, 'นะครับ').replace(/ค่ะ/g, 'ครับ').replace(/คะ(?=[\s?!.,~)]|$|\p{Extended_Pictographic})/gu, 'ครับ')
  }
  return text.replace(/(ไหม|มั้ย|หรือเปล่า|ไหน|อะไร|ยังไง|เท่าไร|เท่าไหร่|กี่)ครับ/g, '$1คะ').replace(/นะครับ/g, 'นะคะ').replace(/ครับ/g, 'ค่ะ')
}

export type FoyUser = {
  paused: boolean; bot_off: boolean; pronoun: Pronoun; card_recent: boolean
}

// บันทึกการทักล่าสุด + คำลงท้าย แล้วคืนสถานะ (ดึงชื่อ LINE ใหม่ทุก 7 วัน)
export async function touchUser(userId: string, text: string | null, token: string): Promise<FoyUser> {
  await ensureFoyTables()
  const detected = text ? detectPronoun(text) : null
  const { rows } = await pool.query(
    `INSERT INTO line_foy_users (user_id, last_seen, pronoun) VALUES ($1, NOW(), $2)
     ON CONFLICT (user_id) DO UPDATE SET last_seen = NOW(), pronoun = COALESCE($2, line_foy_users.pronoun)
     RETURNING paused_until > NOW() AS paused, bot_off, pronoun,
       (card_sent_at > NOW() - INTERVAL '30 minutes') AS card_recent,
       (display_name IS NULL OR name_checked_at IS NULL OR name_checked_at < NOW() - INTERVAL '7 days') AS need_name`,
    [userId, detected])
  const r = rows[0]
  if (r.need_name && token) {
    try {
      const res = await fetch(`https://api.line.me/v2/bot/profile/${userId}`, { headers: { Authorization: `Bearer ${token}` } })
      const name = res.ok ? ((await res.json()).displayName as string | undefined) ?? null : null
      await pool.query(`UPDATE line_foy_users SET display_name = COALESCE($2, display_name), name_checked_at = NOW() WHERE user_id=$1`, [userId, name])
    } catch { /* ไม่เป็นไร */ }
  }
  return { paused: !!r.paused, bot_off: !!r.bot_off, pronoun: (r.pronoun as Pronoun) || DEFAULT_PRONOUN, card_recent: !!r.card_recent }
}

// ลูกค้ายังพิมพ์ต่อระหว่างแอดมินดูแล → เงียบต่ออีก 1 ชม. นับจากข้อความล่าสุด
export async function extendPause(userId: string, minutes: number) {
  await pool.query(`UPDATE line_foy_users SET paused_until = GREATEST(paused_until, NOW() + make_interval(mins => $2)) WHERE user_id=$1`, [userId, minutes])
}
export async function markCardSent(userId: string) {
  await pool.query(`UPDATE line_foy_users SET card_sent_at = NOW() WHERE user_id=$1`, [userId])
}

// ปิดบอทแชทนี้ (จนกว่าจะเปิดกลับ) / เปิดบอทกลับ
export async function setUserBot(userId: string, off: boolean) {
  await ensureFoyTables()
  await pool.query(
    `INSERT INTO line_foy_users (user_id, bot_off) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET bot_off = $2, paused_until = CASE WHEN $2 THEN line_foy_users.paused_until ELSE NULL END`,
    [userId, off])
}

export async function recentUsers(limit = 60) {
  await ensureFoyTables()
  const { rows } = await pool.query(
    `SELECT user_id, display_name, last_seen, bot_off, paused_until, (paused_until > NOW()) AS paused, pronoun
     FROM line_foy_users WHERE last_seen IS NOT NULL ORDER BY last_seen DESC LIMIT $1`, [limit])
  return rows as { user_id: string; display_name: string | null; last_seen: string; bot_off: boolean; paused_until: string | null; paused: boolean; pronoun: string | null }[]
}

// ── ลิงก์ปิด/เปิดบอท ที่แนบในแจ้งเตือนเข้า LINE แอดมิน (มีลายเซ็น อายุ 7 วัน) ──
export function botLink(userId: string, action: 'off' | 'on') {
  const exp = Math.floor(Date.now() / 1000) + 7 * 86400
  const sig = signLink(`foybot:${userId}:${action}:${exp}`)
  return `${APP_URL}/bot-link?u=${encodeURIComponent(userId)}&a=${action}&e=${exp}&s=${sig}`
}
export function verifyBotLink(userId: string, action: string, exp: number, sig: string) {
  if (!userId || (action !== 'off' && action !== 'on') || !Number.isFinite(exp) || exp < Date.now() / 1000) return false
  const expect = Buffer.from(signLink(`foybot:${userId}:${action}:${exp}`))
  const got = Buffer.from(sig || '')
  return expect.length === got.length && crypto.timingSafeEqual(expect, got)
}
