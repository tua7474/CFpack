import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import {
  BRAND, ORDER_URL, loadFoy, priceText, colorText, widthText, SHIPPING_TEXT, HOWTO_TEXT, welcomeText, knowledge, findCodes, stockText,
} from '@/lib/line-bots/foy-data'
import {
  CATALOG_IMG, BROCHURE_IMG, CLOSED_TEXT, loadStores, findStores, mentionsClosed, asksBranch, isListRequest, isNearQuestion, isJustName,
  storeCard, listText, storesKnowledge, nearestStores, storeFacts, nearText,
} from '@/lib/line-bots/foy-branches'
import {
  ensureFoyTables, botEnabled, touchUser, extendPause, markCardSent, politeness, botLink, DEFAULT_PRONOUN, type Pronoun,
} from '@/lib/line-bots/foy-state'

// ── บอท LINE OA "กระดาษฝอยไทย" (แบรนด์ CFdesign) ───────────────────────────
// แยกจากบอท OA ร้านหลัก (/api/line) 100% ใช้รหัสของตัวเอง:
//   LINE_FOY_CHANNEL_SECRET, LINE_FOY_CHANNEL_ACCESS_TOKEN
// บอทเรียกตัวเองว่า "CF" · ตอบสลับเพศกับลูกค้า (ลูกค้าลงท้าย ค่ะ → ตอบ ครับ, ลูกค้าลงท้าย ครับ → ตอบ ค่ะ, ไม่รู้ → ครับ)
// ปุ่ม/คำสำคัญ → ตอบทันที (ไม่ใช้ AI) · อื่น ๆ → AI (ข้อมูลร้านเท่านั้น)
// ส่งต่อแอดมิน → บอทเงียบแชทนั้น 1 ชม. (ลูกค้าพิมพ์ต่อ → เงียบต่อ) + แจ้ง LINE แอดมิน พร้อมลิงก์ปิด/เปิดบอท
// เปิด/ปิดบอททั้งหมด หรือรายลูกค้า ได้ที่หน้า /foy-bot (แอดมิน) — ลูกค้าไม่เห็น
// ไม่เก็บข้อความแชทของลูกค้า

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
    { type: 'action', action: { type: 'location', label: '📍 หาสาขาใกล้ฉัน' } },
    { type: 'action', action: { type: 'message', label: '🏪 รายชื่อสาขา', text: 'สาขา' } },
    { type: 'action', action: { type: 'message', label: '💬 คุยกับพนักงาน', text: 'คุยกับพนักงาน' } },
  ],
}

// การ์ดสั่งซื้อ: พื้นเบจเหมือนเว็บ ปุ่มขาวไม่มีกรอบ ตัวหนังสือส้ม
function orderCard() {
  return {
    type: 'flex',
    altText: `ไม่ต้องรอพนักงาน สั่งเองได้เลยค่ะ: ${ORDER_URL}`,
    contents: {
      type: 'bubble', size: 'kilo',
      body: {
        type: 'box', layout: 'vertical', backgroundColor: '#E2DECA', paddingAll: '16px', spacing: 'md',
        contents: [
          { type: 'text', text: 'ไม่ต้องรอพนักงาน สั่งเองได้เลยค่ะ', size: 'sm', color: '#292524', wrap: true },
          {
            type: 'box', layout: 'vertical', backgroundColor: '#FFFFFF', cornerRadius: '6px', paddingAll: '12px',
            action: { type: 'uri', label: 'เลือกสี / สั่งซื้อ', uri: ORDER_URL },
            contents: [{ type: 'text', text: 'เลือกสี / สั่งซื้อ', color: '#F5841F', weight: 'bold', align: 'center', size: 'md' }],
          },
        ],
      },
    },
  }
}
// ตัวแทนการ์ดในรายการข้อความ: CARD = ส่งถ้าไม่ได้ส่งใน 30 นาที, FORCE = ส่งเสมอ (ลูกค้าถามเรื่องสั่งซื้อ/ราคา/สี)
const CARD = { __card: 'auto' } as const
const FORCE = { __card: 'force' } as const
type Msg = Record<string, unknown>

const text = (t: string): Msg => ({ type: 'text', text: t.slice(0, 4900) })
const image = (url: string): Msg => ({ type: 'image', originalContentUrl: url, previewImageUrl: url })

// เปลี่ยนคำลงท้ายทุกข้อความ (text / altText) ตามเพศที่ต้องตอบ
function polish(v: unknown, p: Pronoun): unknown {
  if (Array.isArray(v)) return v.map(x => polish(x, p))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[k] = (k === 'text' || k === 'altText') && typeof x === 'string' ? politeness(x, p) : polish(x, p)
    return o
  }
  return v
}

type Ctx = { userId: string; replyToken: string; p: Pronoun; cardRecent: boolean }

async function reply(ctx: Ctx, list: Msg[]) {
  let sentCard = false
  const out: Msg[] = []
  for (const m of list) {
    if (m.__card) {
      if (m.__card === 'force' || !ctx.cardRecent) { out.push(orderCard()); sentCard = true }
      continue
    }
    out.push(m)
  }
  const msgs = out.slice(0, 5)
  if (!msgs.length) return
  msgs[msgs.length - 1] = { ...msgs[msgs.length - 1], quickReply: QUICK } // ปุ่มกลมอยู่ท้ายข้อความสุดท้ายเสมอ
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ replyToken: ctx.replyToken, messages: polish(msgs, ctx.p) }),
  })
  if (!res.ok) console.error('[line-foy reply]', res.status, (await res.text().catch(() => '')).slice(0, 300))
  else if (sentCard) await markCardSent(ctx.userId).catch(() => {})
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
async function handoff(ctx: Ctx, reason: string) {
  const { rows } = await pool.query(
    `INSERT INTO line_foy_users (user_id, paused_until) VALUES ($1, NOW() + make_interval(mins => $2))
     ON CONFLICT (user_id) DO UPDATE SET paused_until = NOW() + make_interval(mins => $2)
     RETURNING (last_notify IS NULL OR last_notify < NOW() - INTERVAL '1 hour') AS should_notify, display_name`, [ctx.userId, PAUSE_MINUTES])
  await reply(ctx, [text('CF ส่งต่อให้แอดมินแล้วนะคะ รอสักครู่ค่ะ 🙏')])
  if (rows[0]?.should_notify) {
    await pool.query(`UPDATE line_foy_users SET last_notify=NOW() WHERE user_id=$1`, [ctx.userId])
    await notifyAdmin(ctx.userId, rows[0].display_name ?? 'ลูกค้า', reason)
  }
}

// แจ้งเตือนเข้า LINE ส่วนตัวแอดมิน ผ่านบอท OA ร้านหลัก (1 ข้อความต่อแอดมิน ไม่แจ้งซ้ำลูกค้าเดิมภายใน 1 ชม.)
async function notifyAdmin(userId: string, name: string, reason: string) {
  const mainToken = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!mainToken) return
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT line_user_id FROM branch_phones WHERE is_admin=true AND line_user_id IS NOT NULL LIMIT 2`)
    const msg = `💬 ลูกค้ารอคุยใน LINE กระดาษฝอยไทย\nชื่อ: ${name}\nเรื่อง: ${reason.slice(0, 120)}\n\nบอทเงียบแชทนี้ 1 ชม. (ลูกค้าพิมพ์ต่อ บอทเงียบต่อ)\n⏸ ปิดบอทแชทนี้จนกว่าจะเปิดกลับ:\n${botLink(userId, 'off')}\n▶️ เปิดบอทกลับ:\n${botLink(userId, 'on')}`
    for (const r of rows) {
      await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mainToken}` },
        body: JSON.stringify({ to: r.line_user_id, messages: [text(msg)] }),
      })
    }
  } catch (e) { console.error('[line-foy notify]', e) }
}

// ── คำสำคัญ ──────────────────────────────────────────────────────────────────
const HANDOFF_EXACT = ['คุยกับพนักงาน', 'พนักงาน', 'แอดมิน', 'admin', 'คุยกับคน', 'ติดต่อแอดมิน']
const HANDOFF_WORDS = [
  'ราคาส่ง', 'ขายส่ง', 'สั่งเยอะ', 'จำนวนมาก', 'สีพิเศษ', 'สั่งทำ', 'สั่งผลิต', 'ตัวแทน', 'คืนสินค้า', 'ของเสีย', 'เคลม', 'ยกเลิก',
  // เรื่องเงิน/เอกสาร/การจัดส่งของลูกค้าจริง → ให้แอดมินดูแล
  'บัญชี', 'โอนแล้ว', 'โอนเงิน', 'โอนให้', 'สลิป', 'จ่ายแล้ว', 'ชำระแล้ว', 'บิล', 'ใบกำกับ', 'ใบเสร็จ', 'ใบเสนอ', 'tax id', 'taxid', 'เลขผู้เสียภาษี', 'เลขภาษี',
  'เลขพัสดุ', 'เลขแทร็ค', 'tracking', 'ของถึง', 'ยังไม่ได้ของ', 'ได้รับของ', 'ส่งของยัง',
  // คุยต่อจากเรื่องเดิม (บอทมองไม่เห็นข้อความก่อนหน้า)
  'ตามที่คุย', 'ตามที่แจ้ง', 'ที่สั่งไว้', 'ที่คุยไว้', 'ออเดอร์ที่', 'เมื่อกี้',
]
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
const squash = (s: string) => s.toLowerCase().replace(/[\s!~.,]+/g, '')

// คำขอบคุณ / รับทราบ สั้น ๆ → ตอบสำเร็จรูป ไม่ใช้ AI ไม่แนบการ์ด
const ACK_RE = /^(ขอบคุณ|ขอบใจ|thank|thx|ty|ok|okay|โอเค|โอเคร|ได้|รับทราบ|เข้าใจแล้ว|เรียบร้อย|ดีค่ะ|ดีครับ)(มาก|มากๆ|นะ|จ้า|จ้ะ|ค่ะ|คะ|ครับ|คับ|ค่า|ka|krub|you|s|เลย|แล้ว|ๆ)*$/u
function isAck(t: string) {
  const k = squash(t).replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')
  if (!k) return /\p{Extended_Pictographic}/u.test(t) // อีโมจิล้วน เช่น 👍 🙏
  return k.length <= 20 && ACK_RE.test(k)
}

const CATALOG_WORDS = ['แคตตาล็อก', 'แคตตาล็อค', 'แคตาล็อก', 'แคทตาล็อก', 'catalog', 'ชาร์ตสี', 'ชาร์จสี', 'ขอดูสี', 'ดูรูปสี', 'รูปสี', 'ตัวอย่างสี']
const BROCHURE_WORDS = ['โบรชัวร์', 'โบชัวร์', 'brochure', 'รายละเอียดสินค้า']
const NOTE = 'ราคาและสีที่มีในสต็อกล่าสุด ดูได้จากปุ่มเลือกสีด้านล่างค่ะ'

async function keywordReply(t: string): Promise<Msg[] | null> {
  // ตัดคำลงท้ายออกก่อนเทียบคำสั่ง เช่น "ราคาเท่าไหร่คะ" = "ราคาเท่าไหร่" (ตอบได้ทันที ไม่ต้องใช้ AI)
  const k = norm(t).replace(/\s*(นะ)?(ค่ะ|คะ|ค่า|ครับ|คับ|จ้า|จ้ะ)[\s!?~.]*$/u, '').trim()
  if (BROCHURE_WORDS.some(w => k.includes(w)))
    return [image(BROCHURE_IMG), image(CATALOG_IMG), text(`📖 โบรชัวร์และแคตตาล็อกสี กระดาษฝอยไทย CFdesign ค่ะ\n${NOTE}`), FORCE]
  if (CATALOG_WORDS.some(w => k.includes(w)))
    return [image(CATALOG_IMG), text(`🎨 แคตตาล็อกสี กระดาษฝอยไทย CFdesign ค่ะ\n${NOTE}`), FORCE]

  // ลูกค้าพิมพ์รหัสสี เช่น "521 มีไหม" → บอกระดับสต็อก (ไม่ใช้ AI)
  if (/\d{3}/.test(t) && (/มี|เหลือ|หมด|สต็อก|สต๊อก|ไหม|มั้ย|ยัง|ได้ไหม/.test(t) || squash(t).length <= 12)) {
    const rows = await loadFoy()
    const codes = findCodes(t, rows)
    const st = codes.length ? stockText(codes, rows) : null
    if (st) return [text(st), FORCE]
  }

  // สาขา / หน้าร้าน: กรณีที่ไม่ต้องใช้ AI (ข้อมูลจากตาราง 🏪 หน้าร้าน ในหน้า สาขาและตัวแทน)
  const stores = await loadStores()
  const hits = findStores(t, stores)
  if (hits.length && isJustName(t)) return [...hits.map(s => text(storeCard(s))), CARD]   // พิมพ์แค่ชื่อสาขา → ข้อมูลครบ
  if (!hits.length && mentionsClosed(t) && (asksBranch(t) || isJustName(t))) return [text(CLOSED_TEXT), FORCE]
  if (!hits.length && isListRequest(t) && stores.length) return [text(listText(stores)), CARD] // ขอรายชื่อทั้งหมดจริง ๆ

  if (['ราคา', 'ราคาเท่าไหร่', 'ราคาเท่าไร', 'ราคาฝอย', 'price'].includes(k)) return [text(priceText(await loadFoy())), FORCE]
  if (['สี', 'มีสีอะไรบ้าง', 'สีอะไรบ้าง', 'ดูสี', 'สีทั้งหมด'].includes(k)) return [text(colorText(await loadFoy())), FORCE]
  if (['ขนาดเส้น', 'เส้น', 'ตีฟู', 'ความฟู', 'ขนาด'].includes(k)) return [text(widthText(await loadFoy())), CARD]
  if (['ค่าส่ง', 'ส่งฟรี', 'ค่าขนส่ง'].includes(k)) return [text(SHIPPING_TEXT), CARD]
  if (['วิธีสั่ง', 'สั่งซื้อ', 'สั่ง', 'สั่งยังไง', 'สั่งของ', 'สั่งซื้อยังไง'].includes(k)) return [text(HOWTO_TEXT), FORCE]
  if (['เมนู', 'menu', 'สวัสดี', 'สวัสดีค่ะ', 'สวัสดีครับ', 'hello', 'hi'].includes(k)) return [text(welcomeText(await loadFoy())), FORCE]
  return null
}

// ── เรียก AI (Claude Haiku) ─────────────────────────────────────────────────
async function claude(system: string, user: string, maxTokens = 500): Promise<string | null> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) return null
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user.slice(0, 1000) }] }),
    })
    const d = await res.json()
    return d?.content?.[0]?.text ?? null
  } catch (e) {
    console.error('[line-foy claude]', e)
    return null
  }
}
const tidy = (a: string) => a.replace(/\*\*/g, '').replace(/^#+\s*/gm, '').trim()

const persona = (p: Pronoun) => `คุณคือ "CF" ผู้ช่วยอัตโนมัติของ ${BRAND} (หน้าร้าน CFpack ทุกสาขาเป็นตัวแทนขายกระดาษฝอย ราคาเดียวกัน) ตอบลูกค้าใน LINE ภาษาไทย สุภาพ เป็นกันเอง เหมือนแอดมินพิมพ์ตอบ ข้อความธรรมดา ห้ามใช้ markdown
- เรียกแทนตัวเองว่า "CF" เท่านั้น ลงท้ายประโยคด้วย "${p}"${p === 'ค่ะ' ? ' (คำถามลงท้าย "คะ")' : ''}
- ชื่อคนที่อยู่ในข้อความคือชื่อลูกค้า ห้ามใช้เป็นชื่อตัวเอง ถ้าจะเรียกลูกค้า ให้เรียก "คุณ" + ชื่อ
- คุณมองไม่เห็นข้อความก่อนหน้าของแชท ถ้าข้อความดูเป็นการคุยต่อจากเรื่องเดิม (เช่น รับทราบ, ตามที่คุยไว้, เรื่องออเดอร์/การจ่ายเงินของลูกค้า) ห้ามเดา`

type Stores = Awaited<ReturnType<typeof loadStores>>

// ถามเรื่องสาขาที่ระบุชื่อ → ตอบเฉพาะสิ่งที่ถาม
async function aiAboutStores(question: string, hits: Stores, p: Pronoun) {
  const a = await claude(`${persona(p)}
กฎ:
- ตอบเฉพาะสิ่งที่ลูกค้าถามเท่านั้น เช่น ถามเวลาเปิด ตอบแค่เวลาเปิด ถามเบอร์ ตอบแค่เบอร์กับ LINE ถามที่อยู่ ตอบคำบอกทาง + ลิงก์แผนที่
- ใช้ข้อมูลด้านล่างเท่านั้น ห้ามแต่ง ถ้าไม่มีข้อมูลที่ถาม ให้บอกว่าไม่มีข้อมูล แนะนำโทรถามสาขาตามเบอร์
- ตอบสั้น 1–4 บรรทัด
ข้อมูลสาขา:
${hits.map(s => storeFacts(s)).join('\n')}`, question, 300)
  return a ? tidy(a) : null
}

// ถามหาสาขาใกล้จากชื่อย่าน → AI ประเมินพิกัดย่าน แล้วระบบคำนวณระยะทางไปทุกสาขา
async function aiNearStores(question: string, stores: Stores, p: Pronoun) {
  const g = await claude(`หาพิกัดโดยประมาณของสถานที่/ย่านที่ลูกค้าบอกว่าอยู่ (ในประเทศไทย) ตอบเป็น JSON บรรทัดเดียวเท่านั้น รูปแบบ {"place":"ชื่อย่าน","lat":13.8,"lng":100.6,"confident":true}
ถ้าข้อความไม่มีสถานที่ หรือไม่แน่ใจว่าอยู่ตรงไหน ให้ตอบ {"confident":false}`, question, 120)
  let geo: { place?: string; lat?: number; lng?: number; confident?: boolean } = {}
  try { geo = JSON.parse((g ?? '').match(/\{[\s\S]*\}/)?.[0] ?? '{}') } catch { /* ignore */ }
  const ok = geo.confident === true && typeof geo.lat === 'number' && typeof geo.lng === 'number'
    && geo.lat > 5 && geo.lat < 21 && geo.lng > 97 && geo.lng < 106
  if (!ok) return null
  const near = await nearestStores(geo.lat!, geo.lng!, stores, 2)
  if (!near.length) return null
  const a = await claude(`${persona(p)}
ลูกค้าอยู่แถว "${geo.place ?? ''}" ระบบคำนวณสาขาที่ใกล้ที่สุดให้แล้วตามด้านล่าง (เรียงจากใกล้ไปไกล)
กฎ:
- แนะนำสาขาที่ใกล้ที่สุดก่อน บอกระยะประมาณ เวลาเปิด–ปิด เบอร์ และลิงก์แผนที่ ถ้ามีสาขาที่ 2 พูดถึงสั้น ๆ
- ถ้าลูกค้าถามเรื่องอื่นด้วย ตอบเฉพาะที่ถาม
- บอกว่าระยะเป็นเส้นตรงโดยประมาณ
- ถ้าสาขาใกล้สุดไกลเกิน 15 กม. แนะนำว่าสั่งออนไลน์ส่งถึงบ้านได้ ครบ 10 กก. ส่งฟรี
- ห้ามพูดถึงสาขาอื่นนอกจากที่ให้ไว้ ห้ามแต่งข้อมูล ตอบไม่เกิน 7 บรรทัด
สาขาใกล้ลูกค้า:
${near.map(n => storeFacts(n.store, n.km)).join('\n')}`, question, 400)
  return a ? tidy(a) : nearText(near)
}

// ── AI ตอบคำถามอื่น (ข้อมูลร้านเท่านั้น) ────────────────────────────────────
async function aiReply(question: string, p: Pronoun): Promise<{ answer: string; handoff: boolean; catalog: boolean } | null> {
  const system = `${persona(p)}
กฎ:
- ใช้เฉพาะข้อมูลร้านด้านล่างเท่านั้น ห้ามเดา ห้ามแต่งราคา สี ส่วนลด ระยะเวลาส่ง หรือเงื่อนไขที่ไม่มีในข้อมูล
- ไม่มีข้อมูลสต็อกในนี้ ถ้าลูกค้าถามว่าสีไหนมีของ ให้บอกให้พิมพ์รหัสสี (เช่น "521 มีไหม") หรือดูสถานะในหน้าสั่งซื้อ
- ถ้าคำถามต้องคำนวณ (เช่น ใช้กี่กิโลกับกล่องกี่ใบ) ให้คำนวณจากข้อมูลความฟูอย่างระมัดระวัง และบอกว่าเป็นค่าประมาณ
- ถ้าไม่มีข้อมูลพอ ไม่แน่ใจ ข้อความดูเป็นการคุยต่อจากเรื่องเดิม ลูกค้าถามราคาส่ง สั่งจำนวนมาก สีพิเศษ ปัญหาออเดอร์ การจ่ายเงิน เอกสาร หรืออยากคุยกับคน ให้ขึ้นต้นคำตอบด้วย [HANDOFF] แล้วตอบสั้น ๆ ว่าจะส่งต่อให้แอดมิน
- ตอบสั้น ไม่เกิน 6 บรรทัด ใช้อีโมจิได้เล็กน้อย
- ห้ามขอข้อมูลส่วนตัว เลขบัญชี หรือให้โอนเงินเข้าบัญชีใด ๆ
- ถ้าลูกค้าขอดูรูปสี ตัวอย่างสี หรือแคตตาล็อก ให้ขึ้นต้นคำตอบด้วย [CATALOG] (ระบบจะส่งรูปแคตตาล็อกสีให้)
- ถามเรื่องสาขา ตอบเฉพาะสาขาและเฉพาะเรื่องที่ลูกค้าถาม จากรายชื่อหน้าร้านด้านล่างเท่านั้น ห้ามส่งรายชื่อทุกสาขา ถ้าสาขาที่ถามไม่อยู่ในรายชื่อ ให้ตอบว่าสาขานั้นปิดหน้าร้านแล้ว เปลี่ยนเป็นขายออนไลน์ สั่งตรงกับโกดังสาย 4 ได้เลย
- ถ้าลูกค้าอยากหาสาขาใกล้แต่ไม่ได้บอกว่าอยู่ที่ไหน ให้ชวนกดปุ่ม "📍 หาสาขาใกล้ฉัน" เพื่อส่งตำแหน่ง
ข้อมูลร้าน:
${knowledge(await loadFoy())}

${storesKnowledge(await loadStores())}`
  let answer = await claude(system, question, 500)
  if (!answer) return null
  const isHandoff = answer.includes('[HANDOFF]')
  const catalog = answer.includes('[CATALOG]')
  answer = tidy(answer.replace('[HANDOFF]', '').replace('[CATALOG]', ''))
  return { answer, handoff: isHandoff, catalog }
}

// ── จัดการแต่ละเหตุการณ์ ──────────────────────────────────────────────────────
type LineEvent = { type: string; replyToken?: string; source?: { type: string; userId?: string }; message?: { type: string; text?: string; latitude?: number; longitude?: number } }

async function handle(ev: LineEvent) {
  const userId = ev.source?.userId
  const replyToken = ev.replyToken
  if (!userId || !replyToken) return
  if (ev.source?.type !== 'user') return // ตอบเฉพาะแชท 1:1 ไม่ตอบในกลุ่ม
  if (ev.type !== 'follow' && (ev.type !== 'message' || !ev.message)) return

  const m = ev.message
  const t = m?.type === 'text' ? (m.text ?? '') : null
  const st = await touchUser(userId, t, TOKEN)
  if (!(await botEnabled())) return                          // แอดมินปิดบอททั้งหมด
  if (st.bot_off) return                                     // แอดมินปิดบอทแชทนี้
  if (st.paused) { await extendPause(userId, PAUSE_MINUTES); return } // แอดมินกำลังดูแล ลูกค้ายังพิมพ์ต่อ → เงียบต่อ

  const ctx: Ctx = { userId, replyToken, p: st.pronoun || DEFAULT_PRONOUN, cardRecent: st.card_recent }

  if (ev.type === 'follow') return reply(ctx, [text(welcomeText(await loadFoy())), FORCE])
  if (!m) return
  if (m.type === 'sticker') return reply(ctx, [text('ยินดีช่วยเลือกกระดาษฝอยค่ะ 🎀 กดปุ่มด้านล่าง หรือพิมพ์ถาม CF ได้เลยค่ะ')])
  if (m.type === 'location' && typeof m.latitude === 'number' && typeof m.longitude === 'number') {
    // ลูกค้าแชร์ตำแหน่ง → หาสาขาใกล้จากพิกัดจริง (ไม่ใช้ AI)
    const near = await nearestStores(m.latitude, m.longitude, await loadStores(), 2)
    return reply(ctx, [text(nearText(near)), CARD])
  }
  if (t === null) return handoff(ctx, `ลูกค้าส่ง${m.type === 'image' ? 'รูป' : 'ไฟล์/ข้อความแบบอื่น'}มา`)

  const k = norm(t)
  if (HANDOFF_EXACT.includes(k) || HANDOFF_WORDS.some(w => k.includes(w))) return handoff(ctx, t)
  if (isAck(t)) return reply(ctx, [text('ยินดีค่ะ 😊 มีอะไรเพิ่มเติม พิมพ์ถาม CF ได้เลยนะคะ')])

  const kw = await keywordReply(t)
  if (kw) return reply(ctx, kw)

  if (!(await takeAiQuota(userId))) return handoff(ctx, `ถามหลายข้อ (เกิน ${AI_PER_HOUR} ข้อความ/ชม.): ${t}`)

  // คำถามเรื่องสาขาที่ต้องคิด → AI ตอบเฉพาะที่ถาม / หาสาขาใกล้
  const stores = await loadStores()
  const hits = findStores(t, stores)
  if (hits.length) {
    const a = await aiAboutStores(t, hits, ctx.p)
    return reply(ctx, a ? [text(a), CARD] : [...hits.map(s => text(storeCard(s))), CARD])
  }
  if (isNearQuestion(t)) {
    const a = await aiNearStores(t, stores, ctx.p)
    if (a) return reply(ctx, [text(a), CARD])
    return reply(ctx, [text('อยากให้ CF ช่วยหาสาขาใกล้ที่สุดใช่ไหมคะ 📍\nกดปุ่ม "📍 หาสาขาใกล้ฉัน" ด้านล่างเพื่อส่งตำแหน่ง หรือพิมพ์ชื่อย่าน/เขตที่อยู่มาได้เลยค่ะ')])
  }

  const ai = await aiReply(t, ctx.p)
  if (!ai) return reply(ctx, [text('ขออภัยค่ะ ตอนนี้ CF ตอบคำถามนี้ไม่ได้ กดปุ่มด้านล่าง หรือพิมพ์ "คุยกับพนักงาน" ได้เลยค่ะ')])
  if (ai.handoff) return handoff(ctx, t)
  return reply(ctx, ai.catalog ? [image(CATALOG_IMG), text(ai.answer), CARD] : [text(ai.answer), CARD])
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
  try { await ensureFoyTables() } catch (e) { console.error('[line-foy table]', e); return NextResponse.json({ ok: true }) }
  for (const ev of events) {
    try { await handle(ev) } catch (e) { console.error('[line-foy]', e) }
  }
  return NextResponse.json({ ok: true })
}

// LINE กดปุ่ม Verify จะส่ง events ว่าง — ตอบ 200 ได้
export async function GET() {
  return NextResponse.json({ ok: true, bot: 'line-foy', configured: !!(SECRET && TOKEN) })
}
