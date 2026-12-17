import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import {
  BRAND, ORDER_URL, loadFoy, priceText, colorText, widthText, SHIPPING_TEXT, HOWTO_TEXT, welcomeText, knowledge,
} from '@/lib/line-bots/foy-data'
import {
  CATALOG_IMG, BROCHURE_IMG, CLOSED_TEXT, loadStores, findStores, mentionsClosed, asksBranch, asksList, storeCard, listText, storesKnowledge,
} from '@/lib/line-bots/foy-branches'

// ── บอท LINE OA "กระดาษฝอยไทย" (แบรนด์ CFdesign) ───────────────────────────
// แยกจากบอท OA ร้านหลัก (/api/line) 100% ใช้รหัสของตัวเอง:
//   LINE_FOY_CHANNEL_SECRET, LINE_FOY_CHANNEL_ACCESS_TOKEN
// ตอบแชท 1:1 ตลอด 24 ชม.: ปุ่ม/คำสำคัญ → ตอบทันที, อื่น ๆ → AI (ข้อมูลร้านเท่านั้น)
// ขอคุยกับคน → บอทเงียบแชทนั้น 1 ชม. + แจ้ง LINE ส่วนตัวแอดมินผ่านบอท OA ร้านหลัก
// ไม่เก็บข้อความแชทของลูกค้า เก็บแค่สถานะหยุดบอทและจำนวนครั้งที่ใช้ AI

const SECRET = process.env.LINE_FOY_CHANNEL_SECRET ?? ''
const TOKEN = process.env.LINE_FOY_CHANNEL_ACCESS_TOKEN ?? ''
const PAUSE_MINUTES = 60
const AI_PER_HOUR = 20

const QUICK = {
  items: [
    { type: 'action', action: { type: 'message', label: '💰 ราคา', text: 'ราคา' } },
    { type: 'action', action: { type: 'message', label: '🎨 แคตตาล็อกสี', text: 'แคตตาล็อก' } },
    { type: 'action', action: { type: 'message', label: '🌈 รายชื่อสี', text: 'สี' } },
    { type: 'action', action: { type: 'message', label: '✂️ ขนาดเส้น', text: 'ขนาดเส้น' } },
    { type: 'action', action: { type: 'message', label: '🚚 ค่าส่ง', text: 'ค่าส่ง' } },
    { type: 'action', action: { type: 'message', label: '🛒 วิธีสั่ง', text: 'วิธีสั่ง' } },
    { type: 'action', action: { type: 'message', label: '📍 สาขา', text: 'สาขา' } },
    { type: 'action', action: { type: 'message', label: '💬 คุยกับพนักงาน', text: 'คุยกับพนักงาน' } },
  ],
}
const ORDER_BUTTON = {
  type: 'template', altText: `เลือกสีและสั่งซื้อ: ${ORDER_URL}`,
  template: {
    type: 'buttons', text: 'เลือกสี ขนาดเส้น และสั่งซื้อออนไลน์ได้เลยค่ะ',
    actions: [{ type: 'uri', label: 'เลือกสี / สั่งซื้อ', uri: ORDER_URL }],
  },
  quickReply: QUICK,
}
const text = (t: string) => ({ type: 'text', text: t.slice(0, 4900) })
const image = (url: string) => ({ type: 'image', originalContentUrl: url, previewImageUrl: url })

async function reply(replyToken: string, messages: object[]) {
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ replyToken, messages: messages.slice(0, 5) }),
  })
  if (!res.ok) console.error('[line-foy reply]', res.status, (await res.text().catch(() => '')).slice(0, 300))
}

// ── สถานะต่อลูกค้า ───────────────────────────────────────────────────────────
let tableReady: Promise<unknown> | null = null
function ensureTable() {
  if (!tableReady) tableReady = pool.query(`CREATE TABLE IF NOT EXISTS line_foy_users (
    user_id TEXT PRIMARY KEY,
    paused_until TIMESTAMPTZ,
    ai_window_start TIMESTAMPTZ,
    ai_count INT NOT NULL DEFAULT 0,
    last_notify TIMESTAMPTZ
  )`).catch(e => { tableReady = null; throw e })
  return tableReady
}
async function isPaused(userId: string) {
  const { rows } = await pool.query(`SELECT 1 FROM line_foy_users WHERE user_id=$1 AND paused_until > NOW()`, [userId])
  return !!rows[0]
}
// คืน true ถ้ายังใช้ AI ได้ (และนับเพิ่ม 1)
async function takeAiQuota(userId: string) {
  const { rows } = await pool.query(
    `INSERT INTO line_foy_users (user_id, ai_window_start, ai_count) VALUES ($1, NOW(), 1)
     ON CONFLICT (user_id) DO UPDATE SET
       ai_count = CASE WHEN line_foy_users.ai_window_start IS NULL OR line_foy_users.ai_window_start < NOW() - INTERVAL '1 hour' THEN 1 ELSE line_foy_users.ai_count + 1 END,
       ai_window_start = CASE WHEN line_foy_users.ai_window_start IS NULL OR line_foy_users.ai_window_start < NOW() - INTERVAL '1 hour' THEN NOW() ELSE line_foy_users.ai_window_start END
     RETURNING ai_count`, [userId])
  return rows[0].ai_count <= AI_PER_HOUR
}

// ── ส่งต่อพนักงาน ─────────────────────────────────────────────────────────────
async function handoff(userId: string, replyToken: string, reason: string) {
  const { rows } = await pool.query(
    `INSERT INTO line_foy_users (user_id, paused_until) VALUES ($1, NOW() + make_interval(mins => $2))
     ON CONFLICT (user_id) DO UPDATE SET paused_until = NOW() + make_interval(mins => $2)
     RETURNING (last_notify IS NULL OR last_notify < NOW() - INTERVAL '1 hour') AS should_notify`, [userId, PAUSE_MINUTES])
  await reply(replyToken, [text('ส่งต่อให้แอดมินแล้วนะคะ รอสักครู่ค่ะ 🙏\n(ระหว่างนี้ผู้ช่วยอัตโนมัติจะหยุดตอบแชทนี้ชั่วคราว)')])
  if (rows[0]?.should_notify) {
    await pool.query(`UPDATE line_foy_users SET last_notify=NOW() WHERE user_id=$1`, [userId])
    await notifyAdmin(userId, reason)
  }
}

// แจ้งเตือนเข้า LINE ส่วนตัวแอดมิน ผ่านบอท OA ร้านหลัก (1 ข้อความ ไม่แจ้งซ้ำลูกค้าเดิมภายใน 1 ชม.)
async function notifyAdmin(userId: string, reason: string) {
  const mainToken = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!mainToken) return
  try {
    let name = 'ลูกค้า'
    const p = await fetch(`https://api.line.me/v2/bot/profile/${userId}`, { headers: { Authorization: `Bearer ${TOKEN}` } })
    if (p.ok) name = (await p.json()).displayName ?? name
    const { rows } = await pool.query(
      `SELECT DISTINCT line_user_id FROM branch_phones WHERE is_admin=true AND line_user_id IS NOT NULL LIMIT 2`)
    for (const r of rows) {
      await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mainToken}` },
        body: JSON.stringify({ to: r.line_user_id, messages: [text(
          `💬 ลูกค้ารอคุยใน LINE กระดาษฝอยไทย\nชื่อ: ${name}\nเรื่อง: ${reason.slice(0, 120)}\n\nเปิดแอป LINE OA เพื่อตอบได้เลย (ผู้ช่วยอัตโนมัติหยุดตอบแชทนี้ 1 ชม.)`)] }),
      })
    }
  } catch (e) { console.error('[line-foy notify]', e) }
}

// ── คำสำคัญ ──────────────────────────────────────────────────────────────────
const HANDOFF_EXACT = ['คุยกับพนักงาน', 'พนักงาน', 'แอดมิน', 'admin', 'คุยกับคน', 'ติดต่อแอดมิน']
const HANDOFF_WORDS = ['ราคาส่ง', 'ขายส่ง', 'สั่งเยอะ', 'จำนวนมาก', 'สีพิเศษ', 'สั่งทำ', 'สั่งผลิต', 'ตัวแทน', 'คืนสินค้า', 'ของเสีย', 'เคลม', 'ยกเลิก']
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

const CATALOG_WORDS = ['แคตตาล็อก', 'แคตตาล็อค', 'แคตาล็อก', 'แคทตาล็อก', 'catalog', 'ชาร์ตสี', 'ชาร์จสี', 'ขอดูสี', 'ดูรูปสี', 'รูปสี', 'ตัวอย่างสี']
const BROCHURE_WORDS = ['โบรชัวร์', 'โบชัวร์', 'brochure', 'รายละเอียดสินค้า']

async function keywordReply(t: string): Promise<object[] | null> {
  const k = norm(t)
  if (BROCHURE_WORDS.some(w => k.includes(w)))
    return [image(BROCHURE_IMG), image(CATALOG_IMG), text('📖 โบรชัวร์และแคตตาล็อกสี กระดาษฝอยไทย CFdesign ค่ะ\nราคาและสีที่มีในสต็อกล่าสุด ดูได้จากปุ่มเลือกสีด้านล่างค่ะ'), ORDER_BUTTON]
  if (CATALOG_WORDS.some(w => k.includes(w)))
    return [image(CATALOG_IMG), text('🎨 แคตตาล็อกสี กระดาษฝอยไทย CFdesign ค่ะ\nราคาและสีที่มีในสต็อกล่าสุด ดูได้จากปุ่มเลือกสีด้านล่างค่ะ'), ORDER_BUTTON]

  // สาขา / หน้าร้าน (ข้อมูลจากตารางหน้าร้าน ในหน้า สาขาและตัวแทน)
  const about = asksBranch(t) || k.replace(/\s/g, '').length <= 12 // ถามเรื่องสาขา หรือพิมพ์แค่ชื่อสาขาสั้น ๆ
  const stores = await loadStores()
  const hits = findStores(t, stores)
  if (hits.length && about) return [...hits.map(s => text(storeCard(s))), ORDER_BUTTON]
  if (mentionsClosed(t) && about) return [text(CLOSED_TEXT), ORDER_BUTTON]
  if (asksList(t) && stores.length) return [text(listText(stores)), ORDER_BUTTON]
  if (['ราคา', 'ราคาเท่าไหร่', 'ราคาเท่าไร', 'ราคาฝอย', 'price'].includes(k)) return [text(priceText(await loadFoy())), ORDER_BUTTON]
  if (['สี', 'มีสีอะไรบ้าง', 'สีอะไรบ้าง', 'ดูสี', 'สีทั้งหมด'].includes(k)) return [text(colorText(await loadFoy())), ORDER_BUTTON]
  if (['ขนาดเส้น', 'เส้น', 'ตีฟู', 'ความฟู', 'ขนาด'].includes(k)) return [text(widthText(await loadFoy())), ORDER_BUTTON]
  if (['ค่าส่ง', 'ส่งฟรี', 'ค่าขนส่ง'].includes(k)) return [text(SHIPPING_TEXT), ORDER_BUTTON]
  if (['วิธีสั่ง', 'สั่งซื้อ', 'สั่ง', 'สั่งยังไง', 'สั่งของ', 'สั่งซื้อยังไง'].includes(k)) return [text(HOWTO_TEXT), ORDER_BUTTON]
  if (['เมนู', 'menu', 'สวัสดี', 'สวัสดีค่ะ', 'สวัสดีครับ', 'hello', 'hi'].includes(k)) return [text(welcomeText(await loadFoy())), ORDER_BUTTON]
  return null
}

// ── AI ตอบคำถามอื่น (ข้อมูลร้านเท่านั้น) ────────────────────────────────────
async function aiReply(question: string): Promise<{ answer: string; handoff: boolean; catalog: boolean } | null> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) return null
  const system = `คุณคือ "ผู้ช่วยอัตโนมัติ" ของ ${BRAND} ตอบลูกค้าใน LINE เป็นภาษาไทย สุภาพ เป็นมิตร ลงท้ายด้วย "ค่ะ"
กฎ:
- ใช้เฉพาะข้อมูลร้านด้านล่างเท่านั้น ห้ามเดา ห้ามแต่งราคา สี ส่วนลด ระยะเวลาส่ง หรือเงื่อนไขที่ไม่มีในข้อมูล
- ถ้าคำถามต้องคำนวณ (เช่น ใช้กี่กิโลกับกล่องกี่ใบ) ให้คำนวณจากข้อมูลความฟูอย่างระมัดระวัง และบอกว่าเป็นค่าประมาณ
- ถ้าไม่มีข้อมูลพอ ไม่แน่ใจ ลูกค้าถามราคาส่ง สั่งจำนวนมาก สีพิเศษ ปัญหาออเดอร์ หรืออยากคุยกับคน ให้ขึ้นต้นคำตอบด้วย [HANDOFF] แล้วตอบสั้น ๆ ว่าจะส่งต่อให้แอดมิน
- ตอบสั้น ไม่เกิน 6 บรรทัด ข้อความธรรมดา ห้ามใช้ markdown (ห้าม ** หรือ #) ใช้อีโมจิได้เล็กน้อย
- ชวนกดปุ่ม "เลือกสี / สั่งซื้อ" เมื่อเหมาะสม
- ห้ามขอข้อมูลส่วนตัว เลขบัญชี หรือให้โอนเงินเข้าบัญชีใด ๆ
- ถ้าลูกค้าขอดูรูปสี ตัวอย่างสี หรือแคตตาล็อก ให้ขึ้นต้นคำตอบด้วย [CATALOG] (ระบบจะส่งรูปแคตตาล็อกสีให้)
- ถามเรื่องสาขา ตอบเฉพาะสาขาที่ลูกค้าถาม จากรายชื่อหน้าร้านด้านล่างเท่านั้น ถ้าสาขาที่ถามไม่อยู่ในรายชื่อ ให้ตอบว่าสาขานั้นปิดหน้าร้านแล้ว เปลี่ยนเป็นขายออนไลน์ สั่งตรงกับโกดังสาย 4 ได้เลย
ข้อมูลร้าน:
${knowledge(await loadFoy())}

${storesKnowledge(await loadStores())}`
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 500, system, messages: [{ role: 'user', content: question.slice(0, 1000) }] }),
    })
    const d = await res.json()
    let answer: string = d?.content?.[0]?.text ?? ''
    if (!answer) return null
    const isHandoff = answer.includes('[HANDOFF]')
    const catalog = answer.includes('[CATALOG]')
    answer = answer.replace('[HANDOFF]', '').replace('[CATALOG]', '').replace(/\*\*/g, '').replace(/^#+\s*/gm, '').trim()
    return { answer, handoff: isHandoff, catalog }
  } catch (e) {
    console.error('[line-foy ai]', e)
    return null
  }
}

// ── จัดการแต่ละเหตุการณ์ ──────────────────────────────────────────────────────
type LineEvent = { type: string; replyToken?: string; source?: { type: string; userId?: string }; message?: { type: string; text?: string } }

async function handle(ev: LineEvent) {
  const userId = ev.source?.userId
  const replyToken = ev.replyToken
  if (!userId || !replyToken) return
  if (ev.source?.type !== 'user') return // ตอบเฉพาะแชท 1:1 ไม่ตอบในกลุ่ม

  if (ev.type === 'follow') return reply(replyToken, [text(welcomeText(await loadFoy())), ORDER_BUTTON])
  if (ev.type !== 'message' || !ev.message) return
  if (await isPaused(userId)) return // แอดมินกำลังดูแลแชทนี้

  const m = ev.message
  if (m.type === 'sticker') return reply(replyToken, [{ ...text('ยินดีช่วยเลือกกระดาษฝอยค่ะ 🎀 กดปุ่มด้านล่าง หรือพิมพ์ถามได้เลยค่ะ'), quickReply: QUICK }])
  if (m.type !== 'text') return handoff(userId, replyToken, `ลูกค้าส่ง${m.type === 'image' ? 'รูป' : 'ไฟล์/ข้อความแบบอื่น'}มา`)

  const t = m.text ?? ''
  const k = norm(t)
  if (HANDOFF_EXACT.includes(k) || HANDOFF_WORDS.some(w => k.includes(w))) return handoff(userId, replyToken, t)

  const kw = await keywordReply(t)
  if (kw) return reply(replyToken, kw)

  if (!(await takeAiQuota(userId))) return handoff(userId, replyToken, `ถามหลายข้อ (เกิน ${AI_PER_HOUR} ข้อความ/ชม.): ${t}`)
  const ai = await aiReply(t)
  if (!ai) return reply(replyToken, [{ ...text('ขออภัยค่ะ ตอนนี้ตอบคำถามนี้ไม่ได้ กดปุ่มด้านล่าง หรือพิมพ์ "คุยกับพนักงาน" ได้เลยค่ะ'), quickReply: QUICK }])
  if (ai.handoff) return handoff(userId, replyToken, t)
  return reply(replyToken, ai.catalog ? [image(CATALOG_IMG), text(ai.answer), ORDER_BUTTON] : [text(ai.answer), ORDER_BUTTON])
}

export async function POST(req: NextRequest) {
  const body = await req.text()
  if (!SECRET || !TOKEN) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  // ตรวจว่าข้อความมาจาก LINE จริง
  const sig = req.headers.get('x-line-signature') ?? ''
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64')
  const a = Buffer.from(sig), b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return NextResponse.json({ error: 'invalid signature' }, { status: 403 })

  let events: LineEvent[] = []
  try { events = JSON.parse(body).events ?? [] } catch { /* ignore */ }
  if (events.length === 0) return NextResponse.json({ ok: true }) // ปุ่ม Verify ของ LINE
  try { await ensureTable() } catch (e) { console.error('[line-foy table]', e); return NextResponse.json({ ok: true }) }
  for (const ev of events) {
    try { await handle(ev) } catch (e) { console.error('[line-foy]', e) }
  }
  return NextResponse.json({ ok: true })
}

// LINE กดปุ่ม Verify จะส่ง events ว่าง — ตอบ 200 ได้
export async function GET() {
  return NextResponse.json({ ok: true, bot: 'line-foy', configured: !!(SECRET && TOKEN) })
}
