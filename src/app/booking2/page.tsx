'use client'

import { Fragment, useState, useEffect, useCallback, Suspense, useRef } from 'react'
import { truckName } from '@/lib/trucks'
import { flushSync } from 'react-dom'
import Link from 'next/link'
import { useSearchParams, useRouter } from 'next/navigation'

// ── Types ─────────────────────────────────────────────────────────────────────

type PriorityLevel = 'critical' | 'important'

interface CatalogProduct {
  id: number
  group_name: string
  product_name: string
  price: string | null
  stock_qty: string | null
  priority: string | null
  section_order: number
  section_name: string
  is_vat_included: boolean
  subgroup_order: number
  subgroup_name: string
}

type SubgroupColor = 'gray' | 'light' | 'orange' | 'teal' | 'maroon'

type SectionRow =
  | { type: 'subgroup'; name: string; color: SubgroupColor }
  | { type: 'product'; product: CatalogProduct }
  | { type: 'foy_cat'; category: string }
  | { type: 'foy_item'; category: string; model_name: string; qty: number; amount: number }

interface Section {
  order: number
  name: string
  is_vat_included: boolean
  rows: SectionRow[]
}

// ── Sub-group colors ──────────────────────────────────────────────────────────
// key = "section_order-subgroup_order"

const SUBGROUP_COLOR: Record<string, SubgroupColor> = {
  // S2 — กล่อง Thank You, กล่องผลไม้ 5 ชั้น, กล่องเอกสาร, กล่อง 5 ชั้น, [กระดาษฝอย=5], ถุงใส่กระดาษฝอย
  '2-1': 'light',  '2-2': 'gray',   '2-3': 'gray',   '2-4': 'gray',
  '2-6': 'light',
  // S3 — ซอง PP, ซองเมทาลิค, ซอง PP สี, ซองน้ำตาล, ซองขยายข้าง, ซองจ่าหน้า, ซองบับเบิล, ซองPPกันกระแทก, ฟิล์มยืด
  '3-1': 'gray',   '3-2': 'gray',   '3-3': 'gray',   '3-4': 'gray',
  '3-5': 'light',  '3-6': 'gray',   '3-7': 'gray',   '3-8': 'orange',  '3-9': 'light',
  // S4 — บับเบิล, บับเบิลสี, บับเบิลบาง 35g, โฟมบาง 2 มิล, ตัวตัดเทป, เทป OPP แกนดำ, เทประวังแตก, เทป OPP แกนส้ม, เทป Thank You, ถุงหิ้วบริการ, ลาเบล 10x15, สติกเกอร์ระวังแตก
  '4-1': 'light',  '4-2': 'light',  '4-3': 'light',  '4-4': 'gray',   '4-5': 'light',
  '4-6': 'gray',   '4-7': 'orange', '4-8': 'orange', '4-9': 'gray',   '4-10': 'orange',
  '4-11': 'gray',
  // S5 — ถุงแก้วฝากาว 60M/100P, ถุงซิปรูด, ซองใสปะหน้า, กระบอก, ฝาปิดกระบอก, สายรัด PP, กระดาษห่อ, เชือก, กระดาษพิมพ์สลิป, ปากกาเขียน PP
  '5-1': 'gray',   '5-2': 'gray',   '5-3': 'gray',   '5-4': 'light',  '5-5': 'teal',
  '5-6': 'gray',   '5-7': 'gray',   '5-8': 'orange', '5-9': 'orange', '5-10': 'gray',
  // S6 — AIR BAG (m.), ซองกันกระแทก, Air bag (m.), MINI AIR BAG ม้วนเปล่า, AIRLOCK, MINI AIR เครื่องเป่า, สติกเกอร์ระวังแตก, เครื่อง/สติกเกอร์/เคส, เบิกฟรี
  '6-1': 'orange', '6-2': 'gray',   '6-3': 'orange', '6-4': 'orange', '6-5': 'orange',
  '6-6': 'orange', '6-7': 'orange', '6-8': 'orange', '6-9': 'teal',
}

const SUBGROUP_BG: Record<SubgroupColor, string> = {
  gray:   'bg-[#9b9484] text-white border-gray-500',
  light:  'bg-[#9b9484] text-white border-gray-500',
  orange: 'bg-[#9b9484] text-white border-gray-500',
  teal:   'bg-[#9b9484] text-white border-gray-500',
  maroon: 'bg-[#9b9484] text-white border-gray-500',
}

// subgroups that can toggle between no-VAT (orange) and VAT (gray)
// บับเบิล: ราคาในระบบเป็น excl-VAT แล้ว → โนแวต = ใช้ราคาเดิม, รวมแวต = ×1.07
const SWITCHABLE_SUBGROUP_NAMES = new Set([
  'ซองใสปะหน้า', 'ฝาปิดกระบอก', 'ถุงหิ้วบริการ', 'เชือก',
  'ซองPPกันกระแทก', 'บับเบิล', 'บับเบิลสี', 'บับเบิลบาง 35g',
])

// ── กระดาษฝอย groups — link to /booking-foy ──────────────────────────────────
// ทุก model จาก paper_stock จะมี group_name='กระดาษฝอย' และ subgroup_name='กระดาษฝอย'
const FOY_SUBGROUP_NAMES = new Set(['กระดาษฝอย'])
const FOY_GROUP_NAMES    = new Set(['กระดาษฝอย'])

const FOY_CATS_ORDER = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก']
const FOY_CAT_BG: Record<string, string> = {
  '2 มิล':   '#9b9484',
  '4 มิล':   '#9b9484',
  '1.5 มิล': '#9b9484',
  'ฝอยหยัก': '#9b9484',
}

const FOY_ITEM_BG: Record<string, string> = {
  '2 มิล':   '#FCF3CF',
  '4 มิล':   '#FAE5D3',
  '1.5 มิล': '#FADBD8',
  'ฝอยหยัก': '#FBDEF0',
}

// ── Column widths ─────────────────────────────────────────────────────────────

const COL_NAME  = 82
const COL_PRICE = 54
const COL_QTY   = 44
const COL_TOTAL = 62
const ROW_NUM_W = 24
const TABLE_W        = ROW_NUM_W + 6 * (COL_NAME + COL_PRICE + COL_QTY + COL_TOTAL)
const INFO_PANEL_ROWS = 13  // 3 sig + 2 coupon + 2 total + 3 date/source + 3 branch/vehicle

// ── A4 landscape dimensions ───────────────────────────────────────────────────
// 1 CSS mm = 96/25.4 px (CSS reference pixel)
const A4_W_PX       = 297 * (96 / 25.4)          // ≈ 1122.5 CSS px
const A4_PAD_PX     = 8   * (96 / 25.4)          // 8 mm padding each side ≈ 30.2 px
const CONTENT_SCALE = (A4_W_PX - A4_PAD_PX * 2) / TABLE_W  // ≈ 0.72

// ── Draft helpers ─────────────────────────────────────────────────────────────

const DRAFT_KEY = 'cf_draft_booking2'

function loadDraft(): Record<number, number> {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') } catch { return {} }
}
function saveDraft(e: Record<number, number>) {
  localStorage.setItem(DRAFT_KEY, JSON.stringify(e))
  touchDraft()
}

// ── ยอดค้างที่ยังไม่ได้บันทึก — เก็บไว้จนกว่าจะกดบันทึก แยกตามสาขา ─────────────
// cf_draft_ctx = 'new:<branch_id>' (ใบใหม่ของสาขานั้น) หรือ 'edit:<order_no>' (โหมดแก้ไข)
// เปลี่ยนสาขา → ยอดค้างของสาขาเดิมถูกพักไว้ใน cf_stash_new:<id> แล้วดึงของสาขาใหม่กลับมา
const CTX_KEY       = 'cf_draft_ctx'
const TS_KEY        = 'cf_draft_ts'
const FOY_DRAFT_KEY = 'cf_foy_draft'   // ยอดฝอยที่กรอกค้างในหน้าฝอย แต่ยังไม่ได้กดจอง
const FOY_KEYS      = ['cf_foy_result', 'cf_foy_items', 'cf_foy_priorities']
const DRAFT_KEYS    = [DRAFT_KEY, ...FOY_KEYS, 'cf_product_priorities', FOY_DRAFT_KEY, TS_KEY]

function touchDraft() {
  try { localStorage.setItem(TS_KEY, String(Date.now())) } catch { /* ignore */ }
}
function clearDraftKeys() {
  try {
    for (const k of DRAFT_KEYS) localStorage.removeItem(k)
    localStorage.removeItem('cf_foy_pending')
  } catch { /* ignore */ }
}
function switchDraftCtx(ctx: string) {
  try {
    const cur = localStorage.getItem(CTX_KEY)
    if (cur === ctx) return
    if (cur === null) {
      // ครั้งแรกหลังอัปเดตระบบ: ยอดฝอยเก่าอาจค้างมาจากโหมดแก้ไข → ล้างเฉพาะฝอย เก็บยอดกล่องไว้
      for (const k of [...FOY_KEYS, FOY_DRAFT_KEY, 'cf_foy_pending']) localStorage.removeItem(k)
      localStorage.setItem(CTX_KEY, ctx)
      return
    }
    if (cur.startsWith('new:')) {
      const stash: Record<string, string> = {}
      for (const k of DRAFT_KEYS) { const v = localStorage.getItem(k); if (v !== null) stash[k] = v }
      if (Object.keys(stash).length > 0) localStorage.setItem(`cf_stash_${cur}`, JSON.stringify(stash))
    }
    clearDraftKeys()
    if (ctx.startsWith('new:')) {
      const raw = localStorage.getItem(`cf_stash_${ctx}`)
      if (raw) {
        for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) localStorage.setItem(k, v)
        localStorage.removeItem(`cf_stash_${ctx}`)
      }
    }
    localStorage.setItem(CTX_KEY, ctx)
  } catch { /* ignore */ }
}
function hasQty(o: Record<string, number> | null | undefined) {
  return !!o && Object.values(o).some(v => Number(v) > 0)
}
function readJson<T>(k: string): T | null {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : null } catch { return null }
}

// ── Build sections (insert subgroup headers) ──────────────────────────────────

function buildSections(products: CatalogProduct[]): Section[] {
  const map = new Map<number, Section>()
  for (const p of products) {
    if (!map.has(p.section_order)) {
      map.set(p.section_order, {
        order: p.section_order,
        name: p.section_name,
        is_vat_included: p.is_vat_included,
        rows: [],
      })
    }
    const sec = map.get(p.section_order)!
    // Section 1 (กล่อง) has no subgroup — prepend its section name as first subgroup header
    if (p.section_order === 1 && sec.rows.length === 0) {
      sec.rows.push({ type: 'subgroup', name: p.section_name, color: 'gray' })
    }
    if (p.subgroup_order > 0) {
      const prev = [...sec.rows].reverse().find(r => r.type === 'subgroup') as { type: 'subgroup'; name: string; color: SubgroupColor } | undefined
      if (!prev || prev.name !== p.subgroup_name) {
        const key = `${p.section_order}-${p.subgroup_order}`
        sec.rows.push({ type: 'subgroup', name: p.subgroup_name, color: SUBGROUP_COLOR[key] ?? 'gray' })
      }
    }
    sec.rows.push({ type: 'product', product: p })
  }
  return Array.from(map.values()).sort((a, b) => a.order - b.order)
}

// ── Inject dynamic FOY rows (category-separated) ──────────────────────────────
// Replaces catalog กระดาษฝอย product rows with foy_cat/foy_item rows derived
// from foyPending (keys = "category|model_name").

const FOY_MODEL_ORDER = ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท']

function injectFoyRows(
  sections: Section[],
  foyPending: Record<string, { qty: number; amount: number }>,
  categoryVis: Record<string, boolean>,
  modelVis: Record<string, boolean>,
  foyStockItems: { category: string; model_name: string }[]
): Section[] {
  // Group foyPending by category, filtered by visibility
  const byCat = new Map<string, Map<string, { qty: number; amount: number }>>()
  for (const [key, data] of Object.entries(foyPending)) {
    if (data.qty <= 0) continue
    const idx = key.indexOf('|')
    if (idx === -1) continue
    const cat   = key.slice(0, idx)
    const model = key.slice(idx + 1)
    if (categoryVis[cat] === false) continue
    if (modelVis[model] === false) continue
    if (!byCat.has(cat)) byCat.set(cat, new Map())
    byCat.get(cat)!.set(model, data)
  }

  // Build all visible categories+models from stock items
  const allCatModels = new Map<string, string[]>()
  for (const cat of FOY_CATS_ORDER) {
    if (categoryVis[cat] === false) continue
    const models = foyStockItems
      .filter(it => it.category === cat && modelVis[it.model_name] !== false)
      .map(it => it.model_name)
    const unique = [...new Set(models)]
    const ordered = [
      ...FOY_MODEL_ORDER.filter(m => unique.includes(m)),
      ...unique.filter(m => !FOY_MODEL_ORDER.includes(m)),
    ]
    if (ordered.length > 0) allCatModels.set(cat, ordered)
  }

  return sections.map(sec => {
    const hasFoy = sec.rows.some(r => r.type === 'product' && FOY_GROUP_NAMES.has(r.product.group_name))
    if (!hasFoy) return sec

    const newRows: SectionRow[] = []
    let foyInjected = false
    for (const row of sec.rows) {
      // Skip FOY subgroup header row (no gap before foy_cat rows)
      if (row.type === 'subgroup' && FOY_SUBGROUP_NAMES.has(row.name)) continue
      if (row.type === 'product' && FOY_GROUP_NAMES.has(row.product.group_name)) {
        if (!foyInjected) {
          foyInjected = true
          // Always inject all visible categories/models; show booked data if available
          for (const [cat, models] of allCatModels) {
            newRows.push({ type: 'foy_cat', category: cat })
            for (const model of models) {
              const data = byCat.get(cat)?.get(model)
              newRows.push({ type: 'foy_item', category: cat, model_name: model, qty: data?.qty ?? 0, amount: data?.amount ?? 0 })
            }
          }
        }
        continue
      }
      newRows.push(row)
    }
    return { ...sec, rows: newRows }
  })
}

const BUBBLE_GROUPS_SET = new Set(['ซองPPกันกระแทก', 'บับเบิล', 'บับเบิลสี', 'บับเบิลบาง 35g'])

function getBubbleUnits(product_name: string): number {
  const w = parseFloat(product_name)
  if (w === 32.5) return 1
  if (w === 65)   return 2
  if (w === 130)  return 4
  return 0
}

// ── เงื่อนไข 3 โรงงาน: โรงBB / โรงกล่อง / โรงกระบอก ─────────────────────────────
// โรงBB    : บับเบิลล้วน 4 หมวด + (≥120 ยูนิต หรือ มีซองPPกันกระแทก และยอดก่อนแวต ≥12,000)
// โรงกล่อง : กล่องล้วน 4 หมวด ยอดก่อนแวต ≥24,000
// โรงกระบอก: กระบอกล้วน (ไม่มีฝา) นับรวมตามขนาดนิ้ว นิ้วละ ≥500 กระบอก และยอดก่อนแวต >15,000
type FactoryKind = 'bb' | 'box' | 'tube'
const BOX_FACTORY_GROUPS = new Set(['กล่อง', 'กล่อง Thank You', 'กล่องผลไม้ 5 ชั้น', 'กล่อง 5 ชั้น'])
const FACTORY_META: Record<FactoryKind, { wt: string; dlv: string; src: 'โรงบับเบิล' | 'โรงกล่อง' | 'โรงกระบอก' }> = {
  bb:   { wt: 'BB',        dlv: 'BBส่งตรง',     src: 'โรงบับเบิล' },
  box:  { wt: 'โรงกล่อง',   dlv: 'กล่องส่งตรง',   src: 'โรงกล่อง' },
  tube: { wt: 'โรงกระบอก', dlv: 'กระบอกส่งตรง', src: 'โรงกระบอก' },
}
const FACTORY_KINDS: FactoryKind[] = ['bb', 'box', 'tube']
const factoryOfWT  = (name: string): FactoryKind | null => FACTORY_KINDS.find(k => name.includes(FACTORY_META[k].wt)) ?? null
const factoryOfDlv = (name: string): FactoryKind | null => FACTORY_KINDS.find(k => name.includes(FACTORY_META[k].dlv)) ?? null
const isTubeProduct = (p: { group_name: string; subgroup_name: string }) => p.subgroup_name === 'กระบอก' || p.group_name === 'กระบอก'
const isCapProduct  = (p: { group_name: string; subgroup_name: string }) => p.subgroup_name === 'ฝาปิดกระบอก' || p.group_name === 'ฝาปิดกระบอก'
function inFactoryGroup(p: { group_name: string; subgroup_name: string }, k: FactoryKind) {
  if (k === 'bb')  return BUBBLE_GROUPS_SET.has(p.group_name)
  if (k === 'box') return BOX_FACTORY_GROUPS.has(p.group_name)
  return isTubeProduct(p)
}
function tubeInchLabel(name: string) {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(?:นิ้ว|")/)
  return m ? `${m[1]} นิ้ว` : name
}
interface FactoryCalc {
  factory: FactoryKind | null
  bbOnly: boolean; bbUnits: number; bbAmt: number; hasPP: boolean
  boxOnly: boolean; boxAmt: number
  tubeOnly: boolean; tubeWithCaps: boolean; tubeAmt: number
  tubeShort: { inch: string; need: number }[]
}
function calcFactory(
  products: CatalogProduct[], pending: Record<number, number>, hasFoy: boolean,
  priceOf: (p: CatalogProduct) => number,
): FactoryCalc {
  let nBB = 0, nBox = 0, nTube = 0, nCap = 0, nOther = hasFoy ? 1 : 0
  let bbUnits = 0, bbAmt = 0, boxAmt = 0, tubeAmt = 0, hasPP = false
  const tubeByInch: Record<string, number> = {}
  for (const p of products) {
    const qty = pending[p.id] ?? 0
    if (qty <= 0) continue
    const val = qty * priceOf(p)
    if (BUBBLE_GROUPS_SET.has(p.group_name)) {
      nBB++; bbAmt += val; bbUnits += qty * getBubbleUnits(p.product_name)
      if (p.group_name === 'ซองPPกันกระแทก') hasPP = true
    } else if (BOX_FACTORY_GROUPS.has(p.group_name)) { nBox++; boxAmt += val }
    else if (isTubeProduct(p)) {
      nTube++; tubeAmt += val
      const k = tubeInchLabel(p.product_name)
      tubeByInch[k] = (tubeByInch[k] ?? 0) + qty
    }
    else if (isCapProduct(p)) nCap++
    else nOther++
  }
  const bbOnly   = nBB > 0 && nBox + nTube + nCap + nOther === 0
  const boxOnly  = nBox > 0 && nBB + nTube + nCap + nOther === 0
  const tubeOnly = nTube > 0 && nBB + nBox + nCap + nOther === 0
  const tubeWithCaps = nTube > 0 && nCap > 0 && nBB + nBox + nOther === 0
  const tubeShort = Object.entries(tubeByInch).filter(([, q]) => q < 500).map(([inch, q]) => ({ inch, need: 500 - q }))
  const bbQual   = bbOnly && (bbUnits >= 120 || (hasPP && bbAmt >= 12000))
  const boxQual  = boxOnly && boxAmt >= 24000
  const tubeQual = tubeOnly && tubeShort.length === 0 && tubeAmt > 15000
  return {
    factory: bbQual ? 'bb' : boxQual ? 'box' : tubeQual ? 'tube' : null,
    bbOnly, bbUnits, bbAmt, hasPP, boxOnly, boxAmt, tubeOnly, tubeWithCaps, tubeAmt, tubeShort,
  }
}
const fmtBaht = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 2 })

function fmt2(n: number) {
  if (!n) return ''
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// ── Main Component ────────────────────────────────────────────────────────────

function Booking2Inner() {
  const searchParams  = useSearchParams()
  const router        = useRouter()
  const editOrderNo    = searchParams.get('edit')         // null = new order, string = edit mode
  const viewMode       = searchParams.get('view') === '1' // view-only hint (ดูใบจอง)
  const autoPrint      = searchParams.get('print') === '1' // auto-trigger print on load
  const branchIdParam  = searchParams.get('branch_id')    // from LINE group auto-detect
  const branchNameParam = searchParams.get('branch_name') // from LINE group auto-detect
  // คิวรถ: มาจากการ์ด "จองรถ" (q_date, q_truck, q_type=full|pool)
  const qDateParam  = searchParams.get('q_date')
  const qTruckParam = searchParams.get('q_truck')
  const qTypeParam  = searchParams.get('q_type')

  const [products, setProducts]     = useState<CatalogProduct[]>([])
  const [loading, setLoading]       = useState(true)
  const [saving, setSaving]         = useState(false)
  const [saveMsg, setSaveMsg]       = useState<string | null>(null)
  const [resetKey, setResetKey]     = useState(0)
  const [cancelModal, setCancelModal]   = useState<'confirm' | 'success' | null>(null)
  const [showPrintPopup, setShowPrintPopup] = useState(false)
  const [qtyPopup, setQtyPopup]         = useState<{ id: number; name: string; subgroupName: string; stockQty: number; accent: string } | null>(null)
  const [popupVal, setPopupVal]     = useState('')
  const popupInputRef               = useRef<HTMLInputElement>(null)
  const [pending, setPending]       = useState<Record<number, number>>({})
  const [foyPending, setFoyPending]         = useState<Record<string, { qty: number; amount: number }>>({})
  const [foyItemPending, setFoyItemPending] = useState<Record<number, number>>({})
  const [foyCategoryVis, setFoyCategoryVis] = useState<Record<string, boolean>>({})
  const [foyModelVis, setFoyModelVis]       = useState<Record<string, boolean>>({})
  const [foyStockItems, setFoyStockItems]   = useState<{ id: number; category: string; model_name: string; color_code: string; color_name: string; warehouse_price: string; retail_price: string; stock_qty: string; show_in_booking: boolean }[]>([])
  const [branchColorGroup, setBranchColorGroup] = useState<'orange' | 'yellow' | 'red' | null>(null)
  const [stockPrintMode, setStockPrintMode]     = useState(false)
  const [compactPrintMode, setCompactPrintMode] = useState(false)
  const [sourceType, setSourceType]   = useState<'โกดัง' | 'หน้าร้าน' | 'โรงกล่อง' | 'โรงบับเบิล' | 'โรงกระบอก' | ''>('')
  const [vehicleType, setVehicleType] = useState<string>('')
  const [deliveryMethods, setDeliveryMethods] = useState<{ id: number; name: string }[]>([])
  // ── คิวรถ ──
  type QueueSel = { date: string; truck: number; type: 'full' | 'pool' }
  type QSlot = { truck: number; selectable: boolean; state: string; title: string; sub: string; mine: boolean }
  type QDay  = { date: string; label: string; closed: boolean; slots: QSlot[] }
  const [queueSel, setQueueSel] = useState<QueueSel | null>(
    qDateParam && qTruckParam ? { date: qDateParam, truck: Number(qTruckParam), type: qTypeParam === 'full' ? 'full' : 'pool' } : null)
  const [queuePicker, setQueuePicker] = useState<{ type: 'full' | 'pool'; days: QDay[] | null; error: string | null } | null>(null)
  const queueAppliedOnce     = useRef(false)
  const factoryOverrodeQueue = useRef(false)
  const applyQueueRef        = useRef<((q: QueueSel) => void) | null>(null)
  const [manualTotal, setManualTotal]         = useState<string>('')
  const [couponAmount, setCouponAmount]       = useState<string>('')
  const [appliedCouponCol, setAppliedCouponCol] = useState<'no-vat' | 'vat' | null>(null)
  const [branchInfo, setBranchInfo] = useState<{ name: string; phone: string } | null>(null)
  const [isAdmin, setIsAdmin]       = useState(true)   // false = non-admin branch (LINE group)
  const [branchReady, setBranchReady] = useState<boolean | null>(null) // null=loading, false=ไม่มีสาขา, true=เข้าได้
  const [withdrawalTypes, setWithdrawalTypes]   = useState<{ id: number; name: string }[]>([])
  const [withdrawalTypeId, setWithdrawalTypeId] = useState<number | null>(null)
  const [priorityMode, setPriorityMode]         = useState<PriorityLevel | null>(null)
  const [autoCapEnabled, setAutoCapEnabled]     = useState(true)  // auto-add ฝาปิดกระบอก 2x when กระบอก qty changes
  const [productPriorities, setProductPriorities] = useState<Record<number, PriorityLevel | null>>({})
  const [vatMode, setVatMode] = useState<'no-vat' | 'vat'>('vat')
  const [storedNvTotal, setStoredNvTotal] = useState<number | null>(null)
  const [storedVTotal,  setStoredVTotal]  = useState<number | null>(null)
  const [isManager, setIsManager]           = useState(false)
  const [allBranches, setAllBranches]       = useState<{ id: number; name: string; color_group: string | null }[]>([])
  const [showBranchSwitch, setShowBranchSwitch] = useState(false)
  const [restoredTs, setRestoredTs] = useState<number | null>(null)        // ยอดค้างจากครั้งก่อน (เวลาแก้ล่าสุด)
  const [foyDraftPending, setFoyDraftPending] = useState(false)           // มียอดฝอยกรอกค้างแต่ยังไม่ได้กดจอง
  const [codeInput, setCodeInput]   = useState('')
  const [codeError, setCodeError]   = useState<string | null>(null)
  const [codeLoading, setCodeLoading] = useState(false)
  const [editLoading, setEditLoading] = useState(!!editOrderNo)
  const [editError, setEditError]     = useState<string | null>(null)
  // ใบจองที่ล็อก (ชำระแล้ว / ขึ้นของแล้ว / ผูก PO) → แก้ได้เฉพาะแอดมิน
  const [editLockReason, setEditLockReason] = useState<string | null>(null)

  // Load draft / branch session on mount
  // URL params (from LINE group auto-detect) take priority over localStorage
  useEffect(() => {
    if (!editOrderNo) {
      // ใบใหม่: ดึงยอดค้างที่ยังไม่ได้บันทึกของสาขานี้กลับมา (อยู่จนกว่าจะกดบันทึก)
      let bid: string | null = branchIdParam
      if (!bid) {
        try { const bs = readJson<{ branch_id?: number }>('branch_session'); if (bs?.branch_id) bid = String(bs.branch_id) } catch { /* ignore */ }
      }
      switchDraftCtx(`new:${bid ?? 'x'}`)
      const d = loadDraft()
      setPending(d)
      const fr = readJson<Record<string, { qty: number; amount: number }>>('cf_foy_result')
      const fi = readJson<Record<string, number>>('cf_foy_items')
      const fp = readJson<Record<string, PriorityLevel>>('cf_foy_priorities')
      setFoyPending(fr ?? {})
      const itemQty: Record<number, number> = {}
      for (const [k, v] of Object.entries(fi ?? {})) itemQty[Number(k)] = v
      setFoyItemPending(itemQty)
      if (fp) setProductPriorities(prev => ({ ...prev, ...fp }))
      try { localStorage.removeItem('cf_foy_pending') } catch { /* ignore */ }
      const fd = readJson<Record<string, number>>(FOY_DRAFT_KEY)
      setFoyDraftPending(hasQty(fd))
      const ts = Number(localStorage.getItem(TS_KEY) || 0)
      // โชว์แถบเตือนเฉพาะยอดที่ค้างมานานกว่า 30 นาที (ไม่กวนตอนสลับหน้ากล่อง ↔ ฝอยระหว่างกรอก)
      if (ts && Date.now() - ts > 30 * 60 * 1000 && (hasQty(d) || (fr && Object.keys(fr).length > 0) || hasQty(fd))) setRestoredTs(ts)
    } else {
      switchDraftCtx(`edit:${editOrderNo}`)
    }
    if (branchNameParam) {
      // มาจาก LINE group → ระบุสาขาได้, non-admin
      setBranchInfo({ name: branchNameParam, phone: '' })
      setIsAdmin(false)
      setBranchReady(true)
      if (branchIdParam) {
        try {
          localStorage.setItem('branch_session', JSON.stringify({
            branch_id: Number(branchIdParam),
            branch_name: branchNameParam,
            phone: '',
            is_admin: false,
            allowed_pages: ['booking2'],
          }))
        } catch { /* ignore */ }
      }
    } else {
      try {
        const bs = localStorage.getItem('branch_session')
        if (bs) {
          const s = JSON.parse(bs)
          if (s?.branch_name) {
            // Check page access: admin/manager = full access; others must have 'booking2' in allowed_pages
            const hasAccess = s?.is_admin || s?.is_manager || (s?.allowed_pages ?? []).includes('booking2')
            setBranchInfo({ name: s.branch_name, phone: s.phone ?? '' })
            setIsAdmin(s?.is_admin !== false)
            setIsManager(s?.is_manager === true)
            setBranchReady(hasAccess ? true : false)
          } else {
            setBranchReady(false)
          }
        } else {
          setBranchReady(false)
        }
      } catch {
        setBranchReady(false)
      }
    }
  }, [editOrderNo, branchIdParam, branchNameParam])

  // When editing — load existing order quantities + FOY data + selections
  useEffect(() => {
    if (!editOrderNo) return
    setEditLoading(true)
    setEditError(null)
    fetch(`/api/orders?no=${editOrderNo}`)
      .then(r => {
        if (!r.ok) throw new Error(`${r.status}`)
        return r.json()
      })
      .then((order: {
        quantities: Record<string, number>;
        total_amount: string;
        nv_total?: number | null;
        v_total?: number | null;
        source_type: string | null;
        vehicle_type: string | null;
        foy_quantities?: Record<string, { qty: number; amount: number }>;
        foy_item_quantities?: Record<string, number>;
        withdrawal_type_id?: number | null;
        priorities?: Record<string, string>;
        coupon_amount?: number;
        coupon_col?: string | null;
        status?: string;
        payment_status?: string;
        pickup_status?: string;
        linked_po_no?: string | null;
        queue_date?: string | null;
        queue_truck?: number | null;
        queue_type?: string | null;
        trip_id?: number | null;
      } | null) => {
        if (!order) { setEditError('ไม่พบใบจอง'); return }
        if (order.status === 'cancelled') { setEditError('ใบจองนี้ยกเลิกแล้ว แก้ไขไม่ได้'); return }
        if (order.queue_date && order.queue_truck && order.trip_id) {
          setQueueSel({ date: new Date(new Date(String(order.queue_date)).getTime() + 7 * 3600_000).toISOString().slice(0, 10), truck: Number(order.queue_truck), type: order.queue_type === 'full' ? 'full' : 'pool' })
        }
        setEditLockReason(
          order.payment_status === 'paid' ? 'ใบจองนี้ชำระแล้ว'
          : order.pickup_status === 'picked_up' ? 'ใบจองนี้ขึ้นของแล้ว'
          : order.linked_po_no ? `ใบจองนี้ผูกกับใบ PO ${order.linked_po_no} แล้ว` : null)
        const quantities = order.quantities ?? {}
        const qty: Record<number, number> = {}
        for (const [k, v] of Object.entries(quantities)) {
          const n = Number(k); const q = Number(v)
          if (n > 0 && q > 0) qty[n] = q
        }
        // Check for in-session changes saved before navigating to foy
        const editTempKey = `cf_edit_temp_${editOrderNo}`
        const tempRaw = localStorage.getItem(editTempKey)
        if (!tempRaw) {
          // เข้ามาแก้ใหม่ (ไม่ได้กลับมาจากหน้าฝอย) → ล้างยอดฝอยที่อาจค้างจากรอบก่อน แล้วใช้ข้อมูลจากระบบ
          for (const k of [...FOY_KEYS, FOY_DRAFT_KEY, 'cf_foy_pending']) localStorage.removeItem(k)
        } else {
          setFoyDraftPending(hasQty(readJson<Record<string, number>>(FOY_DRAFT_KEY)))
        }
        if (tempRaw) {
          try {
            const parsed = JSON.parse(tempRaw) as Record<string, number>
            for (const [k, v] of Object.entries(parsed)) {
              const n = Number(k); const q = Number(v)
              if (n > 0) { if (q > 0) qty[n] = q; else delete qty[n] }
            }
          } catch { /* ignore */ }
          localStorage.removeItem(editTempKey)
        }
        setPending(qty)
        // Restore stored totals — used for display in view/print mode
        const nv = order.nv_total ?? null
        const vt = order.v_total  ?? null
        setStoredNvTotal(nv)
        setStoredVTotal(vt)
        // Set vatMode to match stored order so the correct column is highlighted
        if ((nv ?? 0) > 0) setVatMode('no-vat')
        else setVatMode('vat')
        // Restore FOY data — prefer localStorage (set by booking-foy after edit) over DB value
        // ต้องมี cf_foy_pending='1' จึงจะใช้ localStorage (ป้องกัน contamination จาก session เก่า)
        const foyHandoff = localStorage.getItem('cf_foy_pending') === '1'
        if (foyHandoff) localStorage.removeItem('cf_foy_pending')
        const freshFoyResult = foyHandoff ? localStorage.getItem('cf_foy_result') : null
        const freshFoyItems  = foyHandoff ? localStorage.getItem('cf_foy_items')  : null
        if (freshFoyResult) {
          try { setFoyPending(JSON.parse(freshFoyResult)) } catch { /* ignore */ }
        } else if (order.foy_quantities && Object.keys(order.foy_quantities).length > 0) {
          setFoyPending(order.foy_quantities)
        }
        if (freshFoyItems) {
          try {
            const itemQty: Record<number, number> = {}
            for (const [k, v] of Object.entries(JSON.parse(freshFoyItems) as Record<string, number>)) itemQty[Number(k)] = v
            setFoyItemPending(itemQty)
          } catch { /* ignore */ }
        } else if (order.foy_item_quantities && Object.keys(order.foy_item_quantities).length > 0) {
          const itemQty: Record<number, number> = {}
          for (const [k, v] of Object.entries(order.foy_item_quantities)) itemQty[Number(k)] = v
          setFoyItemPending(itemQty)
          // Save to localStorage so booking-foy can read when editing
          localStorage.setItem('cf_foy_items', JSON.stringify(order.foy_item_quantities))
        }
        if (order.source_type) setSourceType(order.source_type as 'โกดัง' | 'หน้าร้าน' | 'โรงกล่อง' | 'โรงบับเบิล' | 'โรงกระบอก')
        if (order.vehicle_type) setVehicleType(order.vehicle_type)
        if (order.withdrawal_type_id) setWithdrawalTypeId(order.withdrawal_type_id)
        if (order.priorities && Object.keys(order.priorities).length > 0) {
          const prio: Record<number, PriorityLevel | null> = {}
          for (const [k, v] of Object.entries(order.priorities)) {
            if (v === 'critical' || v === 'important') prio[Number(k)] = v
          }
          setProductPriorities(prio)
        }
        if (order.coupon_amount && order.coupon_amount > 0) {
          setCouponAmount(String(order.coupon_amount))
          if (order.coupon_col === 'no-vat' || order.coupon_col === 'vat') {
            setAppliedCouponCol(order.coupon_col)
          }
        }
      })
      .catch((err: unknown) => {
        console.error('[edit fetch]', err)
        setEditError('โหลดข้อมูลไม่สำเร็จ')
      })
      .finally(() => setEditLoading(false))
  }, [editOrderNo])

  // Auto-print when ?print=1 and edit order loaded
  useEffect(() => {
    if (!autoPrint || !editOrderNo) return
    if (editLoading) return
    const t = setTimeout(() => handleCompactPrint(), 300)
    return () => clearTimeout(t)
  }, [autoPrint, editOrderNo, editLoading]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch withdrawal types
  useEffect(() => {
    fetch('/api/withdrawal')
      .then(r => r.json())
      .then((data: { id: number; name: string }[]) => setWithdrawalTypes(data))
      .catch(() => {})
  }, [])

  // Fetch delivery methods
  useEffect(() => {
    fetch('/api/delivery')
      .then(r => r.json())
      .then((data: { id: number; name: string }[]) => setDeliveryMethods(data))
      .catch(() => {})
  }, [])

  // Fetch products + load priorities from localStorage
  useEffect(() => {
    fetch('/api/booking2')
      .then(r => r.json())
      .then((data: CatalogProduct[]) => {
        setProducts(data)
        setLoading(false)
        // Load priorities from localStorage only (not DB)
        try {
          const stored = localStorage.getItem('cf_product_priorities')
          if (stored) setProductPriorities(prev => ({ ...prev, ...JSON.parse(stored) }))
        } catch { /* ignore */ }
      })
      .catch(() => setLoading(false))
  }, [])

  // Fetch FOY visibility settings + prices
  useEffect(() => {
    fetch('/api/stock')
      .then(r => r.json())
      .then((data: { items: { id: number; category: string; model_name: string; color_code: string; color_name: string; warehouse_price: string; retail_price: string; stock_qty: string; show_in_booking: boolean }[]; categoryVis: Record<string, boolean>; modelVis: Record<string, boolean> }) => {
        setFoyCategoryVis(data.categoryVis ?? {})
        setFoyModelVis(data.modelVis ?? {})
        setFoyStockItems(data.items ?? [])
      })
      .catch(() => {})
  }, [])

  // Load branchColorGroup from branch_session
  useEffect(() => {
    try {
      const bs = localStorage.getItem('branch_session')
      if (bs) {
        const s = JSON.parse(bs)
        if (s?.branch_id) {
          fetch('/api/branches')
            .then(r => r.json())
            .then((branches: { id: number; color_group: string | null }[]) => {
              const b = branches.find(br => br.id === s.branch_id)
              if (b?.color_group) setBranchColorGroup(b.color_group as 'orange' | 'yellow' | 'red')
            })
            .catch(() => {})
        }
      }
    } catch { /* ignore */ }
  }, [])

  // Fetch all branches for branch-switch (admin/manager only)
  useEffect(() => {
    fetch('/api/branches')
      .then(r => r.json())
      .then((data: { id: number; name: string; color_group: string | null }[]) => setAllBranches(data))
      .catch(() => {})
  }, [])

  // Load persisted source/vehicle from localStorage (new order only; edit mode uses order values)
  useEffect(() => {
    if (editOrderNo || qDateParam) return   // เปิดจากการ์ด "จองรถ" → ไม่ดึงค่าเก่ามาทับ
    try {
      const st = localStorage.getItem('cf_source_type')
      const vt = localStorage.getItem('cf_vehicle_type')
      if (st) setSourceType(st as 'โกดัง' | 'หน้าร้าน' | 'โรงกล่อง' | 'โรงบับเบิล' | 'โรงกระบอก')
      if (vt) setVehicleType(vt)
    } catch { /* ignore */ }
  }, [editOrderNo, qDateParam])

  // Persist source/vehicle to localStorage whenever they change
  useEffect(() => { if (sourceType)  try { localStorage.setItem('cf_source_type',  sourceType)  } catch { /* ignore */ } }, [sourceType])
  useEffect(() => { if (vehicleType) try { localStorage.setItem('cf_vehicle_type', vehicleType) } catch { /* ignore */ } }, [vehicleType])

  // Auto-reset vehicle if total drops below 25,000
  useEffect(() => {
    if (vehicleType !== 'จองรถ' && vehicleType !== 'จองรถ60000') return
    let total = 0
    if (manualTotal !== '') {
      total = parseFloat(manualTotal) || 0
    } else {
      for (const [idStr, qty] of Object.entries(pending)) {
        const p = products.find(p => p.id === Number(idStr))
        if (!p || qty <= 0) continue
        total += (getProductPrice(p.price)) * qty
      }
    }
    if (total < 25000) setVehicleType('')
  }, [pending, manualTotal, vehicleType, products])

  // Auto-force เบิกของ + รถ ตามเงื่อนไขยอด
  useEffect(() => {
    if (!products.length) return
    const BOX_GROUPS = new Set(['กล่อง', 'กล่อง Thank You', 'กล่องผลไม้ 5 ชั้น', 'กล่อง 5 ชั้น', 'กล่องเอกสาร'])
    let bt = 0, otherTotal = 0, hasOther = false
    for (const p of products) {
      const qty = pending[p.id] ?? 0
      const price = getProductPrice(p.price)
      const val = qty * price
      if (BOX_GROUPS.has(p.group_name)) bt += val
      else { otherTotal += val; if (qty > 0) hasOther = true }
    }
    const foyAmt = Object.values(foyPending).reduce((s, d) => s + d.amount, 0)
    if (foyAmt > 0) hasOther = true
    const total = bt + otherTotal + foyAmt

    // ── เงื่อนไข 3 โรงงาน ─────────────────────────────────────────────────────
    const fc  = calcFactory(products, pending, foyAmt > 0, p => getProductPrice(p.price))
    const fac = fc.factory
    // ล้างตัวเลือกของโรงงานที่ไม่เข้าเงื่อนไข
    const curWT  = withdrawalTypes.find(w => w.id === withdrawalTypeId)
    const wtFac  = curWT ? factoryOfWT(curWT.name) : null
    if (wtFac && wtFac !== fac) setWithdrawalTypeId(null)
    const dlvFac = factoryOfDlv(vehicleType)
    if (dlvFac && dlvFac !== fac) setVehicleType('')
    if ((sourceType === 'โรงบับเบิล' || sourceType === 'โรงกล่อง' || sourceType === 'โรงกระบอก') && (!fac || FACTORY_META[fac].src !== sourceType)) setSourceType('')

    if (fac) {
      // เข้าเงื่อนไข → บังคับเบิกของโรงนั้น + จัดส่ง "ส่งตรง" (เปลี่ยนเป็น รับเอง ได้)
      // รอบรถที่จองไว้ยังจำไว้ ถ้าหลุดเงื่อนไขโรงงาน จะกลับไปใช้รอบเดิม
      if (queueSel) factoryOverrodeQueue.current = true
      const m  = FACTORY_META[fac]
      const wt = withdrawalTypes.find(w => w.name.includes(m.wt))
      if (wt && withdrawalTypeId !== wt.id) setWithdrawalTypeId(wt.id)
      if (sourceType !== m.src) setSourceType(m.src)
      if (!vehicleType.includes('รับเอง')) {
        const d = deliveryMethods.find(x => x.name.includes(m.dlv))
        if (d && vehicleType !== d.name) setVehicleType(d.name)
      }
    } else if (queueSel && factoryOverrodeQueue.current) {
      // หลุดเงื่อนไขโรงงานแล้ว → กลับไปใช้รอบรถเดิม
      factoryOverrodeQueue.current = false
      applyQueueRef.current?.(queueSel)
    } else if (queueSel) {
      // มีรอบรถที่จองไว้ → ไม่บังคับจัดส่งแบบมิกซ์
    } else if (!vehicleType.includes('รับเอง')) {
      // มิกซ์ (ข้ามถ้ารับเอง)
      if (hasOther && total >= 25000) {
        setSourceType('โกดัง')
        setVehicleType('จองรถ')
      } else if (hasOther) {
        if (vehicleType === 'จองรถ' || vehicleType === 'จองรถ60000' || vehicleType === 'รถโรงงาน') setVehicleType('')
      }
    }
  }, [pending, foyPending, products, sourceType, vehicleType, withdrawalTypes, deliveryMethods, withdrawalTypeId, queueSel])

  // ── คิวรถ ──
  // เลือก "จองรถ" / "รอพ่วง" เอง → ต้องเลือกรอบ · เลือกรอบแล้ว จัดส่ง = ชื่อรถ และเบิกของ = โกดัง
  const queueTypeOf = (v: string): 'full' | 'pool' | null => (v === 'จองรถ' || v === 'จองรถ60000') ? 'full' : v.includes('รอพ่วง') ? 'pool' : null
  const truckDeliveryName = (n: number) => deliveryMethods.find(d => d.name === truckName(n))?.name ?? truckName(n)
  const warehouseWT = withdrawalTypes.find(w => w.name.includes('โกดัง')) ?? null
  const applyQueue = (q: QueueSel) => {
    setVehicleType(truckDeliveryName(q.truck))
    setSourceType('โกดัง')
    if (warehouseWT) setWithdrawalTypeId(warehouseWT.id)
  }
  applyQueueRef.current = applyQueue
  // มาจากการ์ด / ใบจองเดิมที่จองรอบไว้ → ตั้งค่าให้ครั้งแรกเมื่อข้อมูลพร้อม
  useEffect(() => {
    if (!queueSel || queueAppliedOnce.current || !deliveryMethods.length || !withdrawalTypes.length) return
    queueAppliedOnce.current = true
    applyQueue(queueSel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueSel, deliveryMethods, withdrawalTypes])
  // ใช้รอบที่จองไว้อยู่ไหม: จัดส่ง = รถคันนั้น และเบิกของ = โกดัง
  const queueActive = !!queueSel && vehicleType === truckDeliveryName(queueSel.truck)
    && (!warehouseWT || withdrawalTypeId === warehouseWT.id)

  const currentBranchId = (): number | null => {
    try { const bs = JSON.parse(localStorage.getItem('branch_session') ?? 'null'); if (bs?.branch_id) return Number(bs.branch_id) } catch { /* ignore */ }
    return branchIdParam ? Number(branchIdParam) : null
  }
  const openQueuePicker = async (type: 'full' | 'pool') => {
    setQueuePicker({ type, days: null, error: null })
    const bid = currentBranchId()
    const qs = new URLSearchParams({ type })
    if (bid) qs.set('branch_id', String(bid)); else if (branchInfo?.name) qs.set('branch_name', branchInfo.name)
    if (editOrderNo) qs.set('order_no', editOrderNo)
    try {
      const r = await fetch(`/api/truck-queue?${qs}`)
      const j = await r.json()
      if (!r.ok) throw new Error(j?.message ?? 'โหลดคิวรถไม่สำเร็จ')
      setQueuePicker({ type, days: j.days, error: null })
    } catch (e) {
      setQueuePicker({ type, days: [], error: (e instanceof Error && e.message) || 'โหลดคิวรถไม่สำเร็จ' })
    }
  }
  const THAI_DOW_Q = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.']
  const THAI_MON_Q = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
  const queueLabel = (q: QueueSel) => {
    const d = new Date(q.date + 'T00:00:00Z')
    return `${q.type === 'full' ? 'เต็มคัน' : 'รอพ่วง'} · รอบเช้า ${THAI_DOW_Q[d.getUTCDay()]} ${d.getUTCDate()} ${THAI_MON_Q[d.getUTCMonth()]} · ${truckName(q.truck)}`
  }

  // Extract inch number from a product name, e.g. "กระบอก 3 นิ้ว" → "3", "ฝาปิด 1.5"" → "1.5"
  const extractInch = useCallback((name: string): string | null => {
    const m = name.match(/(\d+(?:\.\d+)?)\s*(?:นิ้ว|")/)
    return m ? m[1] : null
  }, [])

  // Assign cap qtys based on cylinder qtys (2 caps per cylinder, matched by inch size)
  const applyAutoCap = useCallback((
    next: Record<number, number>,
    cylinders: CatalogProduct[],
    caps: CatalogProduct[],
  ) => {
    // Sum cylinder qty per inch size
    const cylByInch: Record<string, number> = {}
    cylinders.forEach(p => {
      const inch = extractInch(p.product_name)
      if (inch) cylByInch[inch] = (cylByInch[inch] ?? 0) + (next[p.id] ?? 0)
    })

    // If regex matched nothing (no inch in names), fall back to positional match
    const hasInchData = Object.keys(cylByInch).length > 0
    if (!hasInchData) {
      // Sort both arrays by product_name for stable positional matching
      const sortedCyls = [...cylinders].sort((a, b) => a.product_name.localeCompare(b.product_name))
      const sortedCaps = [...caps].sort((a, b) => a.product_name.localeCompare(b.product_name))
      sortedCaps.forEach((cap, i) => {
        const cyl = sortedCyls[i]
        const capQty = cyl ? (next[cyl.id] ?? 0) * 2 : 0
        if (capQty > 0) next[cap.id] = capQty; else delete next[cap.id]
      })
      return
    }

    caps.forEach(p => {
      const inch = extractInch(p.product_name)
      const cylSum = inch ? (cylByInch[inch] ?? 0) : 0
      const capQty = cylSum * 2
      if (capQty > 0) next[p.id] = capQty; else delete next[p.id]
    })
  }, [extractInch])

  const handleQtyChange = useCallback((id: number, val: string) => {
    const qty = parseInt(val, 10) || 0
    setPending(prev => {
      const next: Record<number, number> = qty > 0 ? { ...prev, [id]: qty } : (() => { const n = { ...prev }; delete n[id]; return n })()
      // Auto-add ฝาปิดกระบอก 2 ฝาต่อ 1 กระบอก เมื่อ qty ของกระบอกเปลี่ยน
      if (autoCapEnabled) {
        const changedProd = products.find(p => p.id === id)
        if (changedProd?.subgroup_name === 'กระบอก') {
          const cylinders = products.filter(p => p.subgroup_name === 'กระบอก')
          const caps      = products.filter(p => p.subgroup_name === 'ฝาปิดกระบอก')
          applyAutoCap(next, cylinders, caps)
        }
      }
      if (!editOrderNo) saveDraft(next)
      return next
    })
  }, [editOrderNo, autoCapEnabled, products, applyAutoCap])

  // ── ปุ่ม "ไม่เอาฝา" / "เพิ่มฝาอัตโนมัติ" ──────────────────────────────────
  const clearCaps = useCallback(() => {
    const caps = products.filter(p => p.subgroup_name === 'ฝาปิดกระบอก')
    setAutoCapEnabled(false)
    setPending(prev => {
      const next = { ...prev }
      caps.forEach(p => delete next[p.id])
      if (!editOrderNo) saveDraft(next)
      return next
    })
  }, [products, editOrderNo])

  const enableAutoCap = useCallback(() => {
    setAutoCapEnabled(true)
    const cylinders = products.filter(p => p.subgroup_name === 'กระบอก')
    const caps      = products.filter(p => p.subgroup_name === 'ฝาปิดกระบอก')
    setPending(prev => {
      const next = { ...prev }
      applyAutoCap(next, cylinders, caps)
      if (!editOrderNo) saveDraft(next)
      return next
    })
  }, [products, editOrderNo, applyAutoCap])

  // ── Navigate to booking-foy (save state first) ───────────────────────────
  const handleFoyNavigate = useCallback(() => {
    try {
      if (editOrderNo) {
        // Edit mode: save current pending so we can restore after edit fetch on return
        localStorage.setItem(`cf_edit_temp_${editOrderNo}`, JSON.stringify(pending))
      } else {
        // New order mode: ensure draft is up to date before leaving
        saveDraft(pending)
      }
    } catch { /* ignore */ }
    router.push(editOrderNo
      ? `/booking-foy?from=booking&edit_foy=1&order_no=${editOrderNo}`
      : '/booking-foy?from=booking')
  }, [editOrderNo, pending, router])

  const handleSwitchBranch = useCallback((b: { id: number; name: string; color_group: string | null }) => {
    if (!editOrderNo) {
      // พักยอดค้างของสาขาเดิม แล้วดึงยอดค้างของสาขาใหม่ (ถ้ามี)
      switchDraftCtx(`new:${b.id}`)
      setPending(loadDraft())
      const fr = readJson<Record<string, { qty: number; amount: number }>>('cf_foy_result')
      setFoyPending(fr ?? {})
      const itemQty: Record<number, number> = {}
      for (const [k, v] of Object.entries(readJson<Record<string, number>>('cf_foy_items') ?? {})) itemQty[Number(k)] = v
      setFoyItemPending(itemQty)
      setProductPriorities(readJson<Record<number, PriorityLevel | null>>('cf_product_priorities') ?? {})
      setFoyDraftPending(hasQty(readJson<Record<string, number>>(FOY_DRAFT_KEY)))
      setRestoredTs(null)
      setResetKey(k => k + 1)
    }
    setBranchInfo({ name: b.name, phone: '' })
    setBranchColorGroup(b.color_group as 'orange' | 'yellow' | 'red' | null)
    setBranchReady(true)
    setShowBranchSwitch(false)
    try {
      const bs = localStorage.getItem('branch_session')
      const s = bs ? JSON.parse(bs) : {}
      localStorage.setItem('branch_session', JSON.stringify({
        ...s,
        branch_id: b.id,
        branch_name: b.name,
      }))
    } catch { /* ignore */ }
  }, [editOrderNo])

  // ── Qty popup (auto-focus + confirm) ─────────────────────────────────────
  useEffect(() => {
    if (qtyPopup) {
      setPopupVal(String(pending[qtyPopup.id] || ''))
      const t = setTimeout(() => {
        popupInputRef.current?.focus()
        popupInputRef.current?.select()
      }, 40)
      return () => clearTimeout(t)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtyPopup?.id])

  const confirmPopup = useCallback(() => {
    if (!qtyPopup) return
    handleQtyChange(qtyPopup.id, popupVal)
    setResetKey(k => k + 1)
    setQtyPopup(null)
  }, [qtyPopup, popupVal, handleQtyChange])

  const pendingCount = Object.values(pending).filter(q => q > 0).length
  const hasFoyPending = Object.keys(foyPending).length > 0

  // Priority counts
  const priorityCounts: Record<PriorityLevel, number> = { critical: 0, important: 0 }
  for (const pv of Object.values(productPriorities)) {
    if (pv) priorityCounts[pv]++
  }
  const PRIORITY_LIMITS: Record<PriorityLevel, number> = { critical: 5, important: 10 }

  const handlePriorityClick = (productId: number) => {
    if (!priorityMode) return
    const current = productPriorities[productId] ?? null
    let next: PriorityLevel | null
    if (current === priorityMode) {
      next = null
    } else {
      if (priorityCounts[priorityMode] >= PRIORITY_LIMITS[priorityMode] && !vehicleType.includes('รับเอง')) {
        return  // limit reached
      }
      next = priorityMode
    }
    setProductPriorities(prev => {
      const updated = { ...prev, [productId]: next }
      // Persist in localStorage
      try { localStorage.setItem('cf_product_priorities', JSON.stringify(updated)) } catch { /* ignore */ }
      return updated
    })
  }

  // Clear all product priorities after a successful booking
  const clearAllPriorities = () => {
    setProductPriorities({})
    setPriorityMode(null)
    try { localStorage.removeItem('cf_product_priorities') } catch { /* ignore */ }
  }

  // ล้างยอดค้างที่ยังไม่ได้บันทึก (ใบใหม่) — คืนสต็อคฝอยที่กดจองไว้ก่อนล้าง
  const handleDiscardDraft = async () => {
    if (!window.confirm('ล้างยอดที่ยังไม่ได้บันทึกทั้งหมด แล้วเริ่มใบใหม่?')) return
    const foyItemEntries = Object.entries(foyItemPending).filter(([, q]) => q > 0)
    try {
      if (foyItemEntries.length > 0) {
        await Promise.all(
          foyItemEntries.map(([idStr, qty]) =>
            fetch('/api/stock', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: Number(idStr), action: 'add', qty }),
            })
          )
        )
      }
    } catch {
      setSaveMsg('คืนสต็อคกระดาษฝอยไม่สำเร็จ กรุณาลองใหม่')
      setTimeout(() => setSaveMsg(null), 3000)
      return
    }
    clearDraftKeys()
    setPending({})
    setFoyPending({})
    setFoyItemPending({})
    clearAllPriorities()
    setRestoredTs(null)
    setFoyDraftPending(false)
    setResetKey(k => k + 1)
  }

  const handleSave = async () => {
    if (!pendingCount && !hasFoyPending && !editOrderNo) return
    if (vehicleType === '') { setSaveMsg('⚠ กรุณาเลือก รูปแบบการจัดส่ง ก่อนบันทึก'); return }
    if (queueTypeOf(vehicleType)) { setSaveMsg('⚠ กรุณากด "🚚 เลือกรอบรถ" ก่อนบันทึก'); return }
    if (!isAutoForced && withdrawalTypeId === null) { setSaveMsg('⚠ กรุณาเลือก เบิกของ ก่อนบันทึก'); return }
    setSaving(true)
    setSaveMsg(null)
    try {
      const productMap = new Map(products.map(p => [p.id, p]))
      const quantities: Record<number, number> = {}
      let computedTotal = 0
      for (const [idStr, qty] of Object.entries(pending)) {
        const id = Number(idStr)
        const p = productMap.get(id)
        if (!p || qty <= 0) continue
        quantities[id] = qty
        const price = getProductPrice(p.price)
        computedTotal += price * qty
      }
      if (editOrderNo) {
        // ── Edit existing order ───────────────────────────────────────────────
        const res = await fetch('/api/orders', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            order_no: editOrderNo, total_amount: effectiveTotal, quantities,
            source_type: sourceType || null, vehicle_type: vehicleType || null, branch_name: branchInfo?.name ?? null,
            foy_quantities: foyPending, foy_item_quantities: foyItemPending,
            withdrawal_type_id: withdrawalTypeId, priorities: productPriorities,
            nv_total: noVatColTotal > 0 ? noVatColTotal : null,
            v_total:  vatColTotal  > 0 ? vatColTotal  : null,
            coupon_amount: appliedCouponVal > 0 ? appliedCouponVal : 0,
            coupon_col: appliedCouponCol ?? null,
            queue: queueActive ? queueSel : null,
          }),
        })
        if (!res.ok) {
          const j = await res.json().catch(() => null) as { message?: string } | null
          throw new Error(j?.message ?? '')
        }
        const saved = await res.json().catch(() => null) as { queue_error?: string } | null
        if (saved?.queue_error) alert(saved.queue_error)
        setPending({})
        setFoyPending({})
        setFoyItemPending({})
        setResetKey(k => k + 1)
        localStorage.removeItem('cf_foy_result')
        localStorage.removeItem('cf_foy_items')
        localStorage.removeItem('cf_foy_priorities')
        clearAllPriorities()
        setSaveMsg(`อัพเดทใบจอง ${editOrderNo} สำเร็จ`)
        setTimeout(() => { window.location.href = '/orders' }, 1000)
      } else {
        // ── Create new order ──────────────────────────────────────────────────
        let branchId: number | null = null
        try {
          const bs = localStorage.getItem('branch_session')
          if (bs) branchId = JSON.parse(bs)?.branch_id ?? null
        } catch { /* ignore */ }
        const res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            total_amount: effectiveTotal, quantities, branch_id: branchId,
            source_type: sourceType || null, vehicle_type: vehicleType || null, branch_name: branchInfo?.name ?? null,
            foy_quantities: foyPending, foy_item_quantities: foyItemPending,
            withdrawal_type_id: withdrawalTypeId, priorities: productPriorities,
            nv_total: noVatColTotal > 0 ? noVatColTotal : null,
            v_total:  vatColTotal  > 0 ? vatColTotal  : null,
            coupon_amount: appliedCouponVal > 0 ? appliedCouponVal : 0,
            coupon_col: appliedCouponCol ?? null,
            queue: queueActive ? queueSel : null,
          }),
        })
        if (!res.ok) {
          const j = await res.json().catch(() => null) as { message?: string } | null
          throw new Error(j?.message ?? '')
        }
        const created = await res.json().catch(() => null) as { queue_error?: string } | null
        if (created?.queue_error) alert(created.queue_error)
        setQueueSel(null)
        setPending({})
        setFoyPending({})
        setFoyItemPending({})
        setResetKey(k => k + 1)
        clearDraftKeys()
        setRestoredTs(null)
        setFoyDraftPending(false)
        const totalItems = pendingCount + Object.keys(foyPending).length
        setSaveMsg(`บันทึกสำเร็จ ${totalItems} รายการ`)
        clearAllPriorities()
        setShowPrintPopup(true)
      }
    } catch (e) {
      setSaveMsg((e instanceof Error && e.message) || 'เกิดข้อผิดพลาด กรุณาลองใหม่')
    } finally {
      setSaving(false)
      setTimeout(() => setSaveMsg(null), 3000)
    }
  }

  // ── Cancel order ──────────────────────────────────────────────────────────

  const handleCancelOrder = () => {
    if (!editOrderNo) return
    setCancelModal('confirm')
  }

  const executeCancelOrder = async () => {
    if (!editOrderNo) return
    setSaving(true)
    setSaveMsg(null)
    try {
      // คืนสต็อค FOY ถ้ายังมี (กรณีที่ยังไม่ได้ล้างผ่านหน้า booking-foy)
      const foyItemEntries = Object.entries(foyItemPending).filter(([, q]) => q > 0)
      if (foyItemEntries.length > 0) {
        await Promise.all(
          foyItemEntries.map(([idStr, qty]) =>
            fetch('/api/stock', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: Number(idStr), action: 'add', qty }),
            })
          )
        )
      }
      // อัพเดทสถานะเป็น cancelled + quantities={} เพื่อคืนสต็อคปกติ
      const res = await fetch('/api/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_no: editOrderNo,
          status: 'cancelled',
          quantities: {},
          foy_quantities: {},
          foy_item_quantities: {},
        }),
      })
      if (!res.ok) throw new Error()
      localStorage.removeItem('cf_foy_result')
      localStorage.removeItem('cf_foy_items')
      setCancelModal('success')
      setTimeout(() => { window.location.href = '/orders' }, 2000)
    } catch {
      setCancelModal(null)
      setSaveMsg('เกิดข้อผิดพลาด กรุณาลองใหม่')
    } finally {
      setSaving(false)
    }
  }

  // ── Derived ────────────────────────────────────────────────────────────────

  // ราคาสินค้าปรับตาม color group ของสาขา (orange=base, yellow=+9%, red=+9%+7%)
  const getProductPrice = (rawPrice: string | null): number => {
    const base = parseFloat(rawPrice ?? '0') || 0
    if (branchColorGroup === 'yellow') return Math.round(base * 1.09 * 100) / 100
    if (branchColorGroup === 'red')    return Math.round(base * 1.09 * 1.07 * 100) / 100
    return base  // orange or null → base price
  }

  // ราคากระดาษฝอยต่อรุ่น ตาม color group ของสาขา
  const getFoyModelPrice = (category: string, modelName: string): number => {
    const fi = foyStockItems.find(it => it.category === category && it.model_name === modelName)
    if (!fi) return 0
    const wp = parseFloat(fi.warehouse_price) || 0
    if (branchColorGroup === 'yellow') return Math.round(wp * 1.09 * 100) / 100
    if (branchColorGroup === 'red')    return Math.round(wp * 1.09 * 1.07 * 100) / 100
    return wp  // orange or null → warehouse_price
  }

  // สต็อครวมต่อรุ่น (ผลรวมทุกสี)
  const getFoyModelStock = (category: string, modelName: string): number =>
    foyStockItems
      .filter(it => it.category === category && it.model_name === modelName)
      .reduce((s, it) => s + (parseInt(it.stock_qty) || 0), 0)

  // ราคาโกดัง (ไม่ปรับตาม color group) สำหรับคำนวณมูลค่าสต็อค
  const getFoyModelWp = (category: string, modelName: string): number => {
    const fi = foyStockItems.find(it => it.category === category && it.model_name === modelName)
    return fi ? (parseFloat(fi.warehouse_price) || 0) : 0
  }

  // มูลค่าสต็อครวมทั้งหมด (สำหรับพิมพ์สต็อค) — catalog products + FOY
  const stockPrintTotal = (() => {
    let total = 0
    // Catalog products
    for (const p of products) {
      const stockQty = parseFloat(p.stock_qty ?? '0') || 0
      const price    = parseFloat(p.price ?? '0') || 0
      total += stockQty * price
    }
    // FOY models
    const seen = new Set<string>()
    for (const it of foyStockItems) {
      if (foyCategoryVis[it.category] === false) continue
      if (foyModelVis[it.model_name] === false) continue
      const key = `${it.category}|${it.model_name}`
      if (!seen.has(key)) {
        seen.add(key)
        total += getFoyModelStock(it.category, it.model_name) * (parseFloat(it.warehouse_price) || 0)
      }
    }
    return total
  })()

  const handleStockPrint = () => {
    flushSync(() => setStockPrintMode(true))
    window.print()
    setStockPrintMode(false)
  }

  const handleCompactPrint = () => {
    flushSync(() => setCompactPrintMode(true))
    document.documentElement.classList.add('compact-mode')
    window.print()
    document.documentElement.classList.remove('compact-mode')
    setCompactPrintMode(false)
  }

  const sections    = injectFoyRows(buildSections(products), foyPending, foyCategoryVis, foyModelVis, foyStockItems)

  // เงื่อนไข 3 โรงงาน (ค่าเดียวกับใน effect)
  const fcR = calcFactory(products, pending, Object.values(foyPending).some(d => d.amount > 0), p => getProductPrice(p.price))

  // เบิกของ โรงBB + จัดส่ง BBส่งตรง หรือ รับเอง
  const isBBDirectMode = (() => {
    if (!withdrawalTypeId) return false
    const wt = withdrawalTypes.find(w => w.id === withdrawalTypeId)
    if (!wt) return false
    return wt.name.includes('BB') &&
           (vehicleType.includes('BBส่งตรง') || vehicleType.includes('รับเอง'))
  })()

  // Pre-scan: ตรวจว่าเป็นบับเบิลล้วนหรือไม่ (ใช้ก่อน totals loop)
  // Pre-scan: นับ bubble units + คำนวณส่วนลดเต็มคัน
  let _bbAmt = 0, _hasBB = false, _hasNonBB = false
  let _totalBubbleUnits = 0
  const _bbPriceByGrams: Record<number, number> = {}   // excl-VAT price per roll
  const _bbHasQtyByGrams: Record<number, boolean> = {} // มี qty > 0 ในออเดอร์
  for (const sec of sections) {
    for (const row of sec.rows) {
      if (row.type !== 'product') continue
      const _qty = pending[row.product.id] ?? 0
      if (BUBBLE_GROUPS_SET.has(row.product.group_name)) {
        const _grams = parseFloat(row.product.product_name)
        const _price = getProductPrice(row.product.price)
        if (_qty > 0) {
          _hasBB = true
          _bbAmt += _qty * _price
          _totalBubbleUnits += _qty * getBubbleUnits(row.product.product_name)
        }
        if ([32.5, 65, 130].includes(_grams) && !_bbPriceByGrams[_grams]) _bbPriceByGrams[_grams] = _price
        if ([32.5, 65, 130].includes(_grams) && _qty > 0) _bbHasQtyByGrams[_grams] = true
      } else if (_qty > 0) _hasNonBB = true
    }
  }
  if (Object.values(foyPending).some(d => d.amount > 0)) _hasNonBB = true
  // โนแวต + แถบส้ม (บับเบิล 4 หมวด): บับเบิลล้วน + เต็มคัน 120 ลูกขึ้นไป + โรงBB (BBส่งตรง/รับเอง)
  const canBubbleNoVat = fcR.factory === 'bb' && isBBDirectMode
  // ขาดข้อใดข้อหนึ่ง → บับเบิลบังคับแวต (×1.07) และไม่มีแถบส้ม
  const bubbleForceVat: boolean = _hasBB && !canBubbleNoVat
  const _isBubbleForcedMode = fcR.factory === 'bb'
  const _isBubbleFullTruck  = _isBubbleForcedMode && isBBDirectMode && _totalBubbleUnits >= 120 && _totalBubbleUnits <= 128
  // แถมฟรี 8 units: 65g×4 → 130g×2 → 32.5g×8 (excl-VAT price)
  let _freeDiscountExclVat = 0
  if (_isBubbleFullTruck) {
    if (_bbHasQtyByGrams[65])        _freeDiscountExclVat = 4 * (_bbPriceByGrams[65]  ?? 0)
    else if (_bbHasQtyByGrams[130])  _freeDiscountExclVat = 2 * (_bbPriceByGrams[130] ?? 0)
    else if (_bbHasQtyByGrams[32.5]) _freeDiscountExclVat = 8 * (_bbPriceByGrams[32.5] ?? 0)
  }

  // Precompute print gray index for each subgroup (cycles through 0→1→2)
  const subgroupPrintGray = new Map<string, number>()
  let grayCounter = 0
  for (const sec of sections) {
    for (const row of sec.rows) {
      if (row.type === 'subgroup' && !FOY_SUBGROUP_NAMES.has(row.name)) {
        const key = `${sec.order}-${row.name}`
        if (!subgroupPrintGray.has(key)) {
          subgroupPrintGray.set(key, grayCounter % 3)
          grayCounter++
        }
      }
    }
  }

  const lastSec     = sections[sections.length - 1]
  const lastSecRows = lastSec?.rows.length ?? 0
  const maxRows     = sections.length
    ? Math.max(...sections.map(s => s.rows.length), lastSecRows + INFO_PANEL_ROWS)
    : 0
  const panelStart  = Math.max(lastSecRows, maxRows - INFO_PANEL_ROWS)

  // Compact print: precompute which subgroup/foy_cat rows have active items per section
  const compactActiveSubgroups: Set<number>[] = sections.map(sec => {
    const active = new Set<number>()
    let sgIdx = -1; let hasActive = false
    sec.rows.forEach((row, idx) => {
      if (row.type === 'subgroup') {
        if (sgIdx >= 0 && hasActive) active.add(sgIdx)
        sgIdx = idx; hasActive = false
      } else if (row.type === 'product' && (pending[row.product.id] ?? 0) > 0) { hasActive = true }
        else if (row.type === 'foy_item' && row.qty > 0) { hasActive = true }
    })
    if (sgIdx >= 0 && hasActive) active.add(sgIdx)
    return active
  })
  const compactActiveFoyCats: Set<number>[] = sections.map(sec => {
    const active = new Set<number>()
    let catIdx = -1; let hasActive = false
    sec.rows.forEach((row, idx) => {
      if (row.type === 'foy_cat') {
        if (catIdx >= 0 && hasActive) active.add(catIdx)
        catIdx = idx; hasActive = false
      } else if (row.type === 'foy_item' && row.qty > 0) { hasActive = true }
    })
    if (catIdx >= 0 && hasActive) active.add(catIdx)
    return active
  })

  let grayTotal = 0, orangeTotal = 0
  let switchableProductTotal = 0   // excl-VAT switchable (ซองใสปะหน้า, บับเบิล ฯลฯ)
  const sectionTotals  = new Map<number, number>()
  const subgroupTotals = new Map<string, number>()   // key = `${sec.order}-${subgroup.name}`
  for (const sec of sections) {
    let secTotal = 0
    let currentSubgroup: string | null = null
    for (const row of sec.rows) {
      if (row.type === 'subgroup') {
        currentSubgroup = row.name
      } else if (row.type === 'foy_cat') {
        // category header — no value
      } else if (row.type === 'foy_item') {
        // FOY amount tracked separately in foyTotal; add to subgroupTotals for display
        if (currentSubgroup !== null) {
          const sgKey = `${sec.order}-${currentSubgroup}`
          subgroupTotals.set(sgKey, (subgroupTotals.get(sgKey) ?? 0) + row.amount)
        }
        secTotal += row.amount
      } else {
        const qty   = pending[row.product.id] ?? 0
        const isBubbleSg = BUBBLE_GROUPS_SET.has(currentSubgroup ?? '')
        const price = (isBubbleSg && bubbleForceVat)
          ? Math.round(getProductPrice(row.product.price) * 1.07 * 100) / 100
          : getProductPrice(row.product.price)
        const val   = price * qty
        if (sec.is_vat_included) grayTotal += val
        else orangeTotal += val
        secTotal += val
        if (SWITCHABLE_SUBGROUP_NAMES.has(currentSubgroup ?? '') && !(isBubbleSg && bubbleForceVat)) switchableProductTotal += val
        if (currentSubgroup !== null) {
          const sgKey = `${sec.order}-${currentSubgroup}`
          subgroupTotals.set(sgKey, (subgroupTotals.get(sgKey) ?? 0) + val)
        }
      }
    }
    sectionTotals.set(sec.order, secTotal)
  }
  const foyTotal = Object.values(foyPending).reduce((s, d) => s + d.amount, 0)
  // excl-VAT switchable + กระดาษฝอย
  const switchableExclVatTotal = switchableProductTotal + foyTotal
  // fixed = ส่วนที่ไม่สลับได้ (gray + non-switchable orange)
  const fixedTotal = grayTotal + orangeTotal - switchableProductTotal
  const couponVal        = parseFloat(couponAmount) || 0
  const appliedCouponVal = appliedCouponCol !== null ? couponVal : 0
  // ซ้าย (โนแวต): excl-VAT as-is − ส่วนลดเต็มคัน (excl-VAT)
  const noVatColTotal = vatMode === 'no-vat'
    ? switchableExclVatTotal - _freeDiscountExclVat
    : 0
  // ขวา (รวมแวต): fixed + excl-VAT ×1.07 − ส่วนลดเต็มคัน (×1.07)
  const _freeDiscountInclVat = Math.round(_freeDiscountExclVat * 1.07 * 100) / 100
  const vatColTotal = fixedTotal + (vatMode === 'vat'
    ? Math.round(switchableExclVatTotal * 1.07 * 100) / 100 - _freeDiscountInclVat
    : 0)
  const effectiveTotal  = manualTotal !== '' ? (parseFloat(manualTotal) || 0) : (noVatColTotal + vatColTotal - appliedCouponVal)
  // เมื่อดู/พิมพ์ใบจองที่มีอยู่แล้ว ใช้ยอดที่เก็บไว้ใน DB แทนยอดที่คำนวณใหม่
  const displayNvTotal = (editOrderNo && storedNvTotal != null) ? storedNvTotal : noVatColTotal
  const displayVTotal  = (editOrderNo && storedVTotal  != null) ? storedVTotal  : vatColTotal
  // เต็มคัน: ยอดก่อนแวต (ช่องโนแวต + ช่องรวมแวต ÷ 1.07) ต้องถึง 25,000
  const preVatTotal     = Math.round((noVatColTotal + vatColTotal / 1.07) * 100) / 100
  const cannotBook25k   = (queueTypeOf(vehicleType) === 'full' || (queueActive && queueSel?.type === 'full')) && preVatTotal < 25000 && !vehicleType.includes('รับเอง')

  const BOX_GROUPS_RENDER = new Set(['กล่อง', 'กล่อง Thank You', 'กล่องผลไม้ 5 ชั้น', 'กล่อง 5 ชั้น', 'กล่องเอกสาร'])
  let boxTotal = 0, hasNonBoxItems = false
  for (const sec of sections) {
    for (const row of sec.rows) {
      if (row.type !== 'product') continue
      const qty = pending[row.product.id] ?? 0
      const price = getProductPrice(row.product.price)
      if (BOX_GROUPS_RENDER.has(row.product.group_name)) boxTotal += qty * price
      else if (qty > 0) hasNonBoxItems = true
    }
  }
  if (Object.values(foyPending).some(d => d.amount > 0)) hasNonBoxItems = true
  const hasMixItems        = hasNonBoxItems  // มีสินค้ามิกซ์ (ไม่ใช่กล่องล้วน)
  const isPickup           = vehicleType.includes('รับเอง')
  const autoForceFactory   = fcR.factory !== null   // เข้าเงื่อนไขโรงงานใดโรงงานหนึ่ง
  const autoForceWarehouse = !fcR.factory && !isPickup && hasNonBoxItems && (grayTotal + orangeTotal + foyTotal) >= 25000

  // ── Bubble unit validation ─────────────────────────────────────────────────
  let totalBubbleUnits = 0, hasBubbleItems = false, hasNonBubbleInOrder = false, bubbleTotalAmt = 0
  for (const sec of sections) {
    for (const row of sec.rows) {
      if (row.type !== 'product') continue
      const qty = pending[row.product.id] ?? 0
      if (BUBBLE_GROUPS_SET.has(row.product.group_name)) {
        totalBubbleUnits += qty * getBubbleUnits(row.product.product_name)
        if (qty > 0) {
          hasBubbleItems = true
          bubbleTotalAmt += qty * (getProductPrice(row.product.price))
        }
      } else if (qty > 0) {
        hasNonBubbleInOrder = true
      }
    }
  }
  if (foyTotal > 0) hasNonBubbleInOrder = true

  const isBubbleOnly        = hasBubbleItems && !hasNonBubbleInOrder
  const isBubbleForcedMode  = fcR.factory === 'bb'
  // เข้าเงื่อนไขโรงงาน → รายการอื่นนอกจากหมวดของโรงนั้น (รวมกระดาษฝอย) เป็นสีเทา ลงจำนวนไม่ได้
  const lockFactory: FactoryKind | null = fcR.factory && !stockPrintMode ? fcR.factory : null
  const lockNonBubble       = lockFactory !== null
  const isAutoForced        = autoForceFactory || autoForceWarehouse
  void isBubbleOnly; void boxTotal

  // กรองตัวเลือก: ตัวเลือกโรงงาน + "ส่งตรง" ของโรงนั้น ขึ้นเฉพาะเมื่อเข้าเงื่อนไข
  const allowedWithdrawalTypes = fcR.factory
    ? withdrawalTypes.filter(w => w.name.includes(FACTORY_META[fcR.factory!].wt))
    : withdrawalTypes.filter(w => !factoryOfWT(w.name))
  const allowedDeliveryMethods = fcR.factory
    ? deliveryMethods.filter(d => d.name.includes(FACTORY_META[fcR.factory!].dlv) || d.name.includes('รับเอง'))
    : deliveryMethods.filter(d => !factoryOfDlv(d.name))

  let bubbleWarning: string | null = null
  let bubbleBlocking = false
  if (hasBubbleItems && !isPickup) {
    if (hasNonBubbleInOrder) {
      // มิกซ์: ห้ามเกิน 20 units (เหมือนเดิม)
      if (totalBubbleUnits > 20) {
        const over = totalBubbleUnits - 20
        bubbleBlocking = true
        bubbleWarning = `⛔ บับเบิลเกิน (ลด ${over} ลูก 32.5)`
      }
    } else {
      // บับเบิลล้วน: ครบ 120 ยูนิต หรือ มีซองPPกันกระแทก + ยอด ≥12,000 · เพดาน 128 ยูนิต (ใส่รถไม่หมด)
      const amtOk = fcR.hasPP && fcR.bbAmt >= 12000
      if (totalBubbleUnits > 128) {
        const over = totalBubbleUnits - 128
        bubbleBlocking = true
        bubbleWarning = `⛔ เทียบเท่า 32.5x100 เกิน ${over} ลูก`
      } else if (totalBubbleUnits < 120 && !amtOk) {
        const need = 120 - totalBubbleUnits
        bubbleBlocking = true
        bubbleWarning = `⛔ เทียบเท่า 32.5x100 ขาด ${need} ลูก`
          + (fcR.hasPP ? ` หรือสั่งเพิ่มอีก ${fmtBaht(Math.ceil((12000 - fcR.bbAmt) * 100) / 100)} บาท โรงBBส่งตรง` : '')
      } else if (!isBBDirectMode) {
        // เข้าเงื่อนไขแล้ว แต่ยังไม่ได้เลือก โรงBB + BBส่งตรง/รับเอง
        bubbleBlocking = true
        bubbleWarning = `⛔ บับเบิลล้วนเต็มคัน ต้องเลือก โรงBB + BBส่งตรง/รับเอง`
      }
    }
  }

  // คำแนะนำโรงกล่อง / โรงกระบอก (ไม่บล็อกการบันทึก)
  let factoryHint: string | null = null
  if (fcR.boxOnly && fcR.factory !== 'box' && fcR.boxAmt > 0) {
    factoryHint = `สั่งเพิ่มอีก ${fmtBaht(Math.ceil((24000 - fcR.boxAmt) * 100) / 100)} บาท โรงกล่องส่งตรง`
  } else if ((fcR.tubeOnly || fcR.tubeWithCaps) && fcR.factory !== 'tube') {
    const parts = fcR.tubeShort.map(t => `${t.inch} ขาดอีก ${t.need.toLocaleString('th-TH')} กระบอก`)
    if (fcR.tubeAmt <= 15000) parts.push(`สั่งเพิ่มอีก ${(Math.floor(15000 - fcR.tubeAmt) + 1).toLocaleString('th-TH')} บาท`)
    factoryHint = parts.length
      ? `${parts.join(' · ')} โรงกระบอกส่งตรง`
      : 'กด -ฝา เพื่อเอาฝาปิดกระบอกออกก่อน จึงจะสั่งโรงกระบอกส่งตรงได้'
  }

  // ป้ายแถมฟรีเต็มคัน
  let bubbleBonusLabel: string | null = null
  if (_isBubbleFullTruck) {
    if (_bbHasQtyByGrams[65])        bubbleBonusLabel = `🎁 แถมฟรี 65g × 4 ลูก`
    else if (_bbHasQtyByGrams[130])  bubbleBonusLabel = `🎁 แถมฟรี 130g × 2 ลูก`
    else if (_bbHasQtyByGrams[32.5]) bubbleBonusLabel = `🎁 แถมฟรี 32.5g × 8 ลูก`
  }

  const today = new Date().toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' })

  // ── Viewport scale for screen display (fits A4 width in window) ─────────────
  // NOTE: listen to orientationchange only, NOT resize.
  // On iOS Safari, pinch-zoom changes window.innerWidth → resize fires → viewScale shrinks
  // progressively until the document disappears. orientationchange only fires on actual rotation.
  const [viewScale, setViewScale] = useState(1)
  useEffect(() => {
    const calc = () => setViewScale(Math.min(1, (window.innerWidth - 16) / A4_W_PX))
    calc()
    // Wait 150 ms after rotation so the viewport has finished resizing
    const onOrient = () => setTimeout(calc, 150)
    window.addEventListener('orientationchange', onOrient)
    return () => window.removeEventListener('orientationchange', onOrient)
  }, [])

  // ── iOS-safe scaling: measure content height so transform layout collapses ───
  // CSS zoom interacts badly with iOS Safari pinch-to-zoom (thick borders, distortion).
  // We use transform:scale instead, but it doesn't shrink layout space — we need ref.
  const contentRef = useRef<HTMLDivElement>(null)
  const [contentNaturalH, setContentNaturalH] = useState(0)
  useEffect(() => {
    if (!contentRef.current) return
    // rAF ensures layout is complete before measuring
    const id = requestAnimationFrame(() => {
      if (contentRef.current) setContentNaturalH(contentRef.current.scrollHeight)
    })
    return () => cancelAnimationFrame(id)
  }, [sections, loading, maxRows])

  // Derived: visual height of a4-content after CONTENT_SCALE, + frame padding
  const scaledFrameH = contentNaturalH > 0
    ? contentNaturalH * CONTENT_SCALE + A4_PAD_PX * 2
    : 0

  // ── Branch code login ─────────────────────────────────────────────────────

  async function handleCodeLogin(e: React.FormEvent) {
    e.preventDefault()
    const code = codeInput.trim()
    if (!code) return
    setCodeLoading(true)
    setCodeError(null)
    try {
      const res = await fetch('/api/branches/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        // แอดมินต้องเข้าด้วย OTP ทาง LINE
        if (d.admin_login) { window.location.href = '/admin-login?next=' + encodeURIComponent(window.location.pathname + window.location.search); return }
        setCodeError('รหัสไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง')
        setCodeLoading(false)
        return
      }
      const s = await res.json()
      const hasAccess = s.is_admin || s.is_manager || (s.allowed_pages ?? []).includes('booking2')
      if (!hasAccess) {
        setCodeError('รหัสนี้ไม่มีสิทธิ์เข้าใบจองสินค้า')
        setCodeLoading(false)
        return
      }
      try {
        localStorage.setItem('branch_session', JSON.stringify({
          branch_id: s.branch_id,
          branch_name: s.branch_name,
          phone: s.phone,
          is_admin: s.is_admin,
          is_manager: s.is_manager,
          allowed_pages: s.allowed_pages ?? [],
        }))
      } catch { /* ignore */ }
      setBranchInfo({ name: s.branch_name, phone: s.phone ?? '' })
      setIsAdmin(s.is_admin !== false)
      setBranchReady(true)
    } catch {
      setCodeError('เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง')
    }
    setCodeLoading(false)
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gray-100 print:bg-white">
      <style>{`
        /* บับเบิลล้วนเต็มคัน: รายการอื่นเป็นสีเทา กดไม่ได้ (เฉพาะหน้าจอ ไม่กระทบใบพิมพ์) */
        @media screen {
          td[data-lock="1"] { background-color: #d1d5db !important; color: #9ca3af !important; cursor: not-allowed !important; }
          td[data-lock="1"] * { color: #9ca3af !important; pointer-events: none; }
        }
        .foy-print-frame { display: none; }
        .vat-split-print-frame { display: none; }

        /* Prevent iOS Safari text inflation/reflow during pinch-zoom */
        html, body { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }

        @media screen {
          .a4-content input[type="text"] {
            font-size: 16px !important;
            touch-action: manipulation;
          }
        }

        @media (hover: none) and (pointer: coarse) {
          /* Mobile touch devices */
          .a4-content input[type="text"] {
            min-height: 28px;
          }
        }

        @media print {
          @page            { margin: 0; }
          @page landscape-p { size: A4 landscape; }
          @page portrait-p  { size: A4 portrait;  }

          html, body { margin: 0 !important; padding: 0 !important; }
          .no-print   { display: none !important; }

          /* A4 frame (page 1 — landscape) */
          .a4-frame {
            page: landscape-p;
            width: 297mm !important;
            height: 210mm !important;
            min-height: unset !important;
            padding: 1mm !important;
            margin: 0 !important;
            box-shadow: none !important;
            overflow: hidden !important;
          }

          /* Scale content to fill A4 width at 1mm padding */
          .a4-content {
            zoom: 0.72 !important;
            height: 1090px !important;
          }
          /* Table wrapper: fill full height */
          .a4-content > div { display: block !important; height: 100% !important; }
          /* Table itself: stretch rows to fill */
          .a4-content table { height: 100% !important; }

          /* Grayscale print: filter converts all colors → gray shades */
          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          .a4-frame { filter: grayscale(100%) !important; }
          /* Data cells → white */
          .a4-frame td:not(.print-sg) { background-color: white !important; }
          .a4-frame input { background-color: white !important; }
          /* All text → black */
          .a4-frame * { color: black !important; }

          /* Compact print: hide empty rows, shrink table; also hide page 2 */
          html.compact-mode .compact-hide { display: none !important; }
          html.compact-mode .a4-frame { height: auto !important; min-height: unset !important; }
          html.compact-mode .a4-content { height: auto !important; }
          html.compact-mode .a4-content table { height: auto !important; }
          html.compact-mode .foy-print-frame { display: none !important; }
          html.compact-mode .vat-split-print-frame { display: none !important; }

          /* VAT split forms (NV / V) — portrait */
          .vat-split-print-frame {
            display: block !important;
            page: portrait-p;
            break-before: page;
            width: 210mm !important;
            min-height: 297mm !important;
            padding: 8mm !important;
            box-sizing: border-box !important;
            background: white !important;
            filter: grayscale(100%) !important;
          }
          .vat-split-print-frame * { color: black !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          .vat-split-print-frame td, .vat-split-print-frame th { background-color: transparent !important; }
          .vat-split-print-frame .sg-header { background-color: #9b9484 !important; }

          /* Foy page (page 2 — portrait) */
          .foy-print-frame {
            display: block !important;
            page: portrait-p;
            break-before: page;
            width: 210mm !important;
            min-height: 297mm !important;
            padding: 6mm !important;
            box-sizing: border-box !important;
            background: white !important;
            filter: grayscale(100%) !important;
          }
          .foy-print-frame * { color: black !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          /* Data cells → white; th (headers) keep grayscale color */
          .foy-print-frame td { background-color: white !important; }
        }
      `}</style>

      {/* Header */}
      <header className="no-print bg-[#9b9484] text-white px-4 py-2 shadow flex flex-col gap-2">
        {/* Row 1: title + right actions */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isAdmin && (
              <Link href="/" className="text-orange-200 hover:text-white text-sm transition-colors shrink-0">
                ← กลับหน้าหลัก
              </Link>
            )}
            {/* ผู้จัดการ: กลับไปเมนู (ใบPO / ราคาขายปลีก / ซัพพลายเออร์) — สาขาไม่เห็นปุ่มนี้ */}
            {!isAdmin && isManager && (
              <Link href="/restock" className="text-orange-200 hover:text-white text-sm transition-colors shrink-0">
                ☰ เมนู
              </Link>
            )}
            <div className="min-w-0">
              <h1 className="text-xl font-bold leading-tight">
                {viewMode ? `ดูใบจอง — ${editOrderNo}` : editOrderNo ? `แก้ไขใบจอง — ${editOrderNo}` : 'ใบจองสินค้า'}
              </h1>
              <p className="text-orange-200 text-xs mt-0.5 hidden sm:block">
                {viewMode ? 'ตรวจสอบรายการ แล้วกดพิมพ์ใบจองหรือขึ้นของได้เลย' : editOrderNo ? 'แก้ไขรายการแล้วกดบันทึกเพื่ออัพเดท' : 'ข้อมูลจากสต็อค · Auto-save ใน browser'}
              </p>
            </div>
          </div>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            <Link href="/orders"
              className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white transition-colors border border-white/30">
              📋 <span className="text-xs">ประวัติใบจอง</span>
            </Link>

            {(isAdmin || isManager) && (
              <button
                onClick={() => setShowBranchSwitch(true)}
                className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white transition-colors border border-white/30">
                🏢 {branchInfo?.name ?? 'เลือกสาขา'}
              </button>
            )}

            {!isAdmin && (
              <>
                <button
                  onClick={() => { localStorage.removeItem('branch_session'); window.location.reload() }}
                  className="px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-colors border border-white/20">
                  🔑 แอดมิน
                </button>
                <button
                  onClick={() => { localStorage.removeItem('branch_session'); window.location.replace('/branches') }}
                  className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white transition-colors border border-white/30">
                  ออกจากระบบ
                </button>
              </>
            )}
          </div>
        </div>

        {/* Row 2: priority buttons + save/cancel actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* ── Priority mode buttons ── */}
          <div className="flex items-center gap-1.5 no-print">
            {([
              { mode: 'critical' as PriorityLevel, label: 'สำคัญสุดๆ', sub: 'ไม่ครบไม่ต้องออกรถ',      limit: 5,        bg: 'bg-red-600',   ring: 'ring-red-300' },
              { mode: 'important' as PriorityLevel, label: 'สำคัญ',    sub: 'ของครบ/จำนวนไม่ต้องครบ', limit: 10,       bg: 'bg-blue-600',  ring: 'ring-blue-300' },
            ]).map(({ mode, label, sub, limit, bg, ring }) => {
              const count = priorityCounts[mode]
              const isActive = priorityMode === mode
              const atLimit = count >= limit
              return (
                <button
                  key={mode}
                  onClick={() => setPriorityMode(isActive ? null : mode)}
                  className={`px-2 py-1 text-xs rounded font-semibold transition-all border ${bg} text-white ${isActive ? `ring-2 ${ring} shadow-lg scale-105` : 'opacity-75 hover:opacity-100'} ${atLimit && !isActive ? 'opacity-50' : ''}`}
                >
                  <div>{label} {count}/{limit}</div>
                  <div className="text-[9px] font-normal opacity-80 leading-tight">{sub}</div>
                </button>
              )
            })}
            {priorityMode && (
              <span className="text-yellow-300 text-xs font-semibold animate-pulse">← คลิกสินค้า</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {saveMsg && (
              <span className={`text-sm px-3 py-1 rounded-full text-white ${saveMsg.includes('สำเร็จ') ? 'bg-green-500' : 'bg-red-500'}`}>
                {saveMsg}
              </span>
            )}
            {/* ── New order: show save when has items ── */}
            {!editOrderNo && (pendingCount > 0 || hasFoyPending) && (
              <>
                {pendingCount > 0 && (
                  <>
                    <span className="text-yellow-300 text-sm">✎ แก้ไขค้างอยู่ {pendingCount} รายการ</span>
                    <button
                      onClick={() => { setPending({}); localStorage.removeItem(DRAFT_KEY) }}
                      className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white transition-colors"
                    >
                      ยกเลิก
                    </button>
                  </>
                )}
                {hasFoyPending && pendingCount === 0 && (
                  <span className="text-teal-300 text-sm">📦 กระดาษฝอย {Object.keys(foyPending).length} รุ่น พร้อมจอง</span>
                )}
                <button
                  onClick={handleSave}
                  disabled={saving || cannotBook25k || vehicleType === '' || (!isAutoForced && withdrawalTypeId === null) || bubbleBlocking}
                  className="px-4 py-1.5 text-sm rounded bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b] font-semibold transition-colors disabled:opacity-50"
                >
                  {saving ? 'กำลังบันทึก...' : '💾 บันทึกการจอง'}
                </button>
                {!isAutoForced && withdrawalTypeId === null && <span className="text-red-400 text-xs font-semibold">⚠ กรุณาเลือก เบิกของ</span>}
                {vehicleType === '' && <span className="text-red-400 text-xs font-semibold">⚠ กรุณาเลือก รูปแบบการจัดส่ง</span>}
                {cannotBook25k && <span className="text-red-400 text-sm font-semibold">⛔ ยอดก่อนแวตไม่ถึง 25,000 — เลือกเต็มคันไม่ได้</span>}
                {bubbleWarning && <span className="text-red-400 text-sm font-semibold">{bubbleWarning}</span>}
                {factoryHint && <span className="text-red-400 text-sm font-semibold">{factoryHint}</span>}
                {bubbleBonusLabel && <span className="text-green-300 text-sm font-semibold">{bubbleBonusLabel}</span>}
              </>
            )}

            {/* ── Edit mode: save always visible + cancel order when empty ── */}
            {editOrderNo && !viewMode && (
              <>
                {pendingCount > 0 && (
                  <span className="text-yellow-300 text-sm">✎ แก้ไขค้างอยู่ {pendingCount} รายการ</span>
                )}
                {hasFoyPending && pendingCount === 0 && (
                  <span className="text-teal-300 text-sm">📦 กระดาษฝอย {Object.keys(foyPending).length} รุ่น</span>
                )}
                <button
                  onClick={handleSave}
                  disabled={saving || cannotBook25k || vehicleType === '' || (!isAutoForced && withdrawalTypeId === null) || bubbleBlocking}
                  className="px-4 py-1.5 text-sm rounded bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b] font-semibold transition-colors disabled:opacity-50"
                >
                  {saving ? 'กำลังบันทึก...' : '💾 อัพเดทการจอง'}
                </button>
                {!isAutoForced && withdrawalTypeId === null && <span className="text-red-400 text-xs font-semibold">⚠ กรุณาเลือก เบิกของ</span>}
                {vehicleType === '' && <span className="text-red-400 text-xs font-semibold">⚠ กรุณาเลือก รูปแบบการจัดส่ง</span>}
                {cannotBook25k && <span className="text-red-400 text-sm font-semibold">⛔ ยอดก่อนแวตไม่ถึง 25,000 — เลือกเต็มคันไม่ได้</span>}
                {bubbleWarning && <span className="text-red-400 text-sm font-semibold">{bubbleWarning}</span>}
                {factoryHint && <span className="text-red-400 text-sm font-semibold">{factoryHint}</span>}
                {bubbleBonusLabel && <span className="text-green-300 text-sm font-semibold">{bubbleBonusLabel}</span>}
                <button
                  onClick={handleCancelOrder}
                  disabled={saving}
                  className="px-4 py-1.5 text-sm rounded bg-red-600 hover:bg-red-500 text-white font-semibold transition-colors disabled:opacity-50"
                >
                  {saving ? 'กำลังดำเนินการ...' : '🗑️ ยกเลิกใบจองนี้'}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* ── แถบเตือนยอดค้างที่ยังไม่ได้บันทึก ── */}
      {((!editOrderNo && restoredTs) || foyDraftPending) && (
        <div className="no-print mx-2 mt-2 px-3 py-2 rounded border border-yellow-300 bg-yellow-50 text-sm text-yellow-900 flex flex-wrap items-center gap-x-3 gap-y-1">
          {!editOrderNo && restoredTs && (
            <span>📝 มียอดที่ยังไม่ได้บันทึก จากวันที่ {new Date(restoredTs).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} น.</span>
          )}
          {foyDraftPending && (
            <span>⚠️ มียอดกระดาษฝอยที่กรอกไว้ แต่ยังไม่ได้กดจอง{' '}
              <button onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} className="underline font-semibold">ไปกดจองฝอย</button>
            </span>
          )}
          {!editOrderNo && restoredTs && (
            <button onClick={handleDiscardDraft} disabled={saving}
              className="ml-auto px-3 py-1 rounded bg-white border border-yellow-400 hover:bg-yellow-100 font-semibold">
              ล้าง เริ่มใบใหม่
            </button>
          )}
        </div>
      )}

      {/* Main — transform:scale fits A4 to screen (iOS-safe; zoom causes thick borders on Safari) */}
      <main>
        {queuePicker && (
          <div className="no-print fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-3" onClick={() => setQueuePicker(null)}>
            <div className="w-full max-w-md rounded-xl overflow-hidden shadow-2xl bg-[#F5EED8]" onClick={e => e.stopPropagation()}>
              <div className="bg-[#9b9484] text-white px-4 py-2.5 flex items-center justify-between">
                <span className="text-sm">🚚 เลือกรอบรถ · {queuePicker.type === 'full' ? 'เต็มคัน' : 'รอพ่วง'}</span>
                <button onClick={() => setQueuePicker(null)} className="text-white/80 text-lg leading-none">✕</button>
              </div>
              <div className="p-3">
                {!queuePicker.days ? (
                  <div className="text-center text-sm text-gray-500 py-6">กำลังโหลดคิวรถ...</div>
                ) : queuePicker.error ? (
                  <div className="text-center text-sm text-red-500 py-6">{queuePicker.error}</div>
                ) : (
                  <>
                    <div className="grid grid-cols-[64px_1fr_1fr] gap-1 text-[11px] text-[#9b9484] mb-1">
                      <div>วัน</div><div className="text-center">{truckName(1)}</div><div className="text-center">{truckName(2)}</div>
                    </div>
                    <div className="flex flex-col gap-1">
                      {queuePicker.days.map(d => (
                        <div key={d.date} className="grid grid-cols-[64px_1fr_1fr] gap-1">
                          <div className="text-[12px] text-gray-700 self-center">{d.label}</div>
                          {d.slots.map(sl => {
                            const chosen = queueSel?.date === d.date && queueSel?.truck === sl.truck && queueSel?.type === queuePicker.type
                            return (
                              <button key={sl.truck} type="button" disabled={!sl.selectable}
                                onClick={() => { const q = { date: d.date, truck: sl.truck, type: queuePicker.type }; setQueueSel(q); queueAppliedOnce.current = true; factoryOverrodeQueue.current = false; applyQueue(q); setQueuePicker(null) }}
                                className={`text-left rounded px-1.5 py-1 leading-tight border ${chosen ? 'bg-[#9b9484] text-white border-[#9b9484]' : sl.selectable ? 'bg-white border-[#9b9484] text-gray-700 hover:bg-[#fbf8ee]' : 'bg-gray-200 border-gray-200 text-gray-400 cursor-not-allowed'}`}>
                                <div className="text-[11px]">{sl.title}</div>
                                {sl.sub && <div className={`text-[10px] ${chosen ? 'text-white/90' : ''}`}>{sl.sub}</div>}
                              </button>
                            )
                          })}
                        </div>
                      ))}
                    </div>
                    <p className="mt-2 text-[10px] text-[#9b9484]">รอบเช้า จันทร์–เสาร์ · จองล่วงหน้า 7 วัน · ปิดจองเที่ยงวันก่อนหน้า{queuePicker.type === 'pool' ? ' · อ้อมไม่เกิน 15 กม.' : ''}</p>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
        <div className="py-3 px-2 flex justify-center">

          {/* ── ยังไม่ได้ระบุสาขา → lock screen (ยกเว้น edit mode — ผ่าน orders page มาแล้ว) ── */}
          {editLoading ? (
            <div className="flex items-center justify-center h-40 text-gray-400 w-screen">กำลังโหลดใบจอง...</div>
          ) : editError ? (
            <div className="flex flex-col items-center justify-center h-40 gap-3 w-screen">
              <div className="text-red-500 text-sm">{editError}</div>
              <button onClick={() => window.history.back()} className="text-xs text-gray-500 underline">ย้อนกลับ</button>
            </div>
          ) : editOrderNo && editLockReason && !isAdmin ? (
            <div className="flex flex-col items-center justify-center h-40 gap-3 w-screen">
              <div className="text-red-500 text-sm">🔒 {editLockReason} แก้ไขได้เฉพาะแอดมิน</div>
              <button onClick={() => window.history.back()} className="text-xs text-gray-500 underline">ย้อนกลับ</button>
            </div>
          ) : branchReady === false && !editOrderNo ? (
            <div className="flex flex-col items-center justify-center min-h-[70vh] gap-5 text-center px-6 w-screen">
              <div className="text-6xl select-none">🔒</div>
              <div>
                <div className="text-xl font-bold text-gray-500 mb-1">ใบจองสินค้า</div>
                <div className="text-sm text-gray-400">กรุณาเข้าสู่ระบบ</div>
              </div>

              {/* Code login form */}
              <form onSubmit={handleCodeLogin} className="flex flex-col gap-3 w-full max-w-xs">
                <input
                  type="text"
                  value={codeInput}
                  onChange={e => { setCodeInput(e.target.value); setCodeError(null) }}
                  placeholder="ใส่รหัสเข้าสู่ระบบสาขา"
                  className="w-full border border-gray-300 rounded-lg px-4 py-3 text-center text-base tracking-widest focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-400"
                  autoComplete="off"
                  disabled={codeLoading}
                />
                {codeError && (
                  <div className="text-sm text-red-500 text-center">{codeError}</div>
                )}
                <button
                  type="submit"
                  disabled={codeLoading || !codeInput.trim()}
                  className="w-full py-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm disabled:opacity-40 transition-colors"
                >
                  {codeLoading ? 'กำลังตรวจสอบ...' : 'เข้าสู่ระบบ'}
                </button>
              </form>

              <div className="bg-yellow-50 border border-yellow-200 rounded-lg px-6 py-4 max-w-xs text-sm text-yellow-800">
                สามารถเข้าจากกลุ่ม <strong>LINE สาขา</strong><br/>
                เพื่อยืนยันตัวตน
              </div>
            </div>
          ) : branchReady === null && !editOrderNo ? (
            <div className="flex items-center justify-center h-40 text-gray-400 w-screen">กำลังตรวจสอบ...</div>
          ) : loading ? (
            <div className="flex items-center justify-center h-40 text-gray-400 w-screen">กำลังโหลดข้อมูล...</div>
          ) : (
            <><div style={viewScale < 1 ? {
                transform: `scale(${viewScale})`,
                transformOrigin: 'top left',
                marginRight: `${-A4_W_PX * (1 - viewScale)}px`,
                ...(scaledFrameH > 0 ? { marginBottom: `${-(scaledFrameH * (1 - viewScale))}px` } : {}),
              } : undefined}>
            <div className="a4-frame bg-white shadow-xl"
              style={{ width: '297mm', minHeight: '210mm', padding: '8mm', boxSizing: 'border-box' }}>
              <div
                ref={contentRef}
                className="a4-content"
                style={{
                  transform: `scale(${CONTENT_SCALE})`,
                  transformOrigin: 'top left',
                  width: TABLE_W,
                  marginRight: `${-TABLE_W * (1 - CONTENT_SCALE)}px`,
                  ...(contentNaturalH > 0 ? { marginBottom: `${-(contentNaturalH * (1 - CONTENT_SCALE))}px` } : {}),
                }}>

              {/* Table */}
              <div className="inline-block rounded shadow overflow-hidden border border-gray-400">
                <table
                  className="text-[13px] leading-[1.35] border-collapse"
                  style={{ tableLayout: 'fixed', width: TABLE_W }}
                >
                  <colgroup>
                    <col style={{ width: ROW_NUM_W }} />
                    {sections.flatMap(sec => [
                      <col key={`${sec.order}-cn`} style={{ width: COL_NAME }} />,
                      <col key={`${sec.order}-cp`} style={{ width: COL_PRICE }} />,
                      <col key={`${sec.order}-cq`} style={{ width: COL_QTY }} />,
                      <col key={`${sec.order}-ct`} style={{ width: COL_TOTAL }} />,
                    ])}
                  </colgroup>

                  {/* Body */}
                  <tbody>
                    {Array.from({ length: maxRows }, (_, rowIdx) => {
                      const rowHasOrder = rowIdx >= panelStart
                        ? true  // info panel rows always visible
                        : sections.some((sec, si) => {
                          const cell = sec.rows[rowIdx]
                          if (!cell) return false
                          if (cell.type === 'subgroup') return compactPrintMode ? compactActiveSubgroups[si].has(rowIdx) : true
                          if (cell.type === 'foy_cat') return compactPrintMode ? compactActiveFoyCats[si].has(rowIdx) : true
                          if (cell.type === 'foy_item') return stockPrintMode ? getFoyModelStock(cell.category, cell.model_name) > 0 : cell.qty > 0
                          if (cell.type === 'product') return stockPrintMode ? (parseFloat(cell.product.stock_qty ?? '0') || 0) > 0 : (pending[cell.product.id] ?? 0) > 0
                          return false
                        })
                      return (
                      <tr key={rowIdx} className={`hover:bg-yellow-50/30 transition-colors${!rowHasOrder ? ' compact-hide' : ''}`}>
                        <td className="border border-gray-300 text-center text-[9px] text-gray-400 py-0.5 select-none">
                          {rowIdx + 1}
                        </td>

                        {sections.flatMap((sec, si) => {
                          // ── Info panel in last section's bottom rows ────────
                          if (si === sections.length - 1 && rowIdx >= panelStart) {
                            const pr = rowIdx - panelStart
                            const base = 'border border-gray-300'
                            // pr 0-2: ผู้ส่ง | ผู้รับ — rowSpan=3
                            if (pr === 0) return stockPrintMode ? [
                              <td key={`${si}-ip0`} colSpan={4} rowSpan={3} className={`${base} bg-gray-50`} />,
                            ] : [
                              <td key={`${si}-ip0`} colSpan={4} rowSpan={3} className={`${base} p-1 align-top`}>
                                <div className="flex h-full">
                                  <div className="flex-1 border-r border-gray-300 pr-1">
                                    <div className="text-[11px] font-extrabold text-gray-500 mb-0.5">ผู้ส่งสินค้า</div>
                                  </div>
                                  <div className="flex-1 pl-1">
                                    <div className="text-[11px] font-extrabold text-gray-500 mb-0.5">ผู้รับสินค้า</div>
                                  </div>
                                </div>
                              </td>,
                            ]
                            if (pr === 1 || pr === 2) return []

                            // pr 3-4: คูปองส่วนลด — rowSpan=2, light red
                            if (pr === 3) return [
                              <td key={`${si}-ipc`} colSpan={4} rowSpan={2} className={`${base} p-1 bg-red-100 align-middle`}>
                                <div className="flex flex-col items-center justify-center h-full gap-0 px-1">
                                  <div className="text-[10px] font-extrabold text-red-600 self-start whitespace-nowrap leading-none mb-0.5">คูปองส่วนลด (฿)</div>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={couponAmount}
                                    onChange={e => { setCouponAmount(e.target.value); setManualTotal(''); setAppliedCouponCol(null) }}
                                    placeholder="0"
                                    className="w-full text-xl font-extrabold text-red-600 text-right bg-transparent focus:outline-none border-b-2 border-red-300 focus:border-red-500 placeholder-red-300 leading-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                </div>
                              </td>,
                            ]
                            if (pr === 4) return []

                            // pr 5-6: ยอดรวม — rowSpan=2, split no-VAT (left) + VAT (right)
                            if (pr === 5) {
                              if (stockPrintMode) return [
                                <td key={`${si}-ip4`} colSpan={4} rowSpan={2} className={`${base} p-0 bg-blue-50 align-middle`}>
                                  <div className="flex flex-col items-center justify-center h-full px-1 py-0.5">
                                    <div className="text-[8px] font-semibold text-blue-400 self-start">มูลค่าสต็อค (฿)</div>
                                    <div className="w-full text-xl font-bold text-blue-500 text-right">{fmt2(stockPrintTotal)}</div>
                                  </div>
                                </td>,
                              ]
                              return [
                                // left: no-VAT
                                <td key={`${si}-ip4a`} colSpan={2} rowSpan={2} className={`${base} p-1 ${vatMode === 'no-vat' ? 'bg-orange-50' : 'bg-gray-50'} align-middle`}>
                                  <div className="flex flex-col items-center justify-center h-full gap-0.5">
                                    <div className="no-print self-start flex items-center gap-1">
                                      <button
                                        onClick={() => setVatMode('no-vat')}
                                        className={`px-3 py-1 text-[16px] font-bold rounded transition-colors ${vatMode === 'no-vat' ? 'bg-orange-500 text-white' : 'bg-gray-200 text-gray-500 hover:bg-gray-300'}`}>
                                        โนแวต
                                      </button>
                                      {couponVal > 0 && displayNvTotal > 0 && (
                                        <button
                                          onClick={() => setAppliedCouponCol(prev => prev === 'no-vat' ? null : 'no-vat')}
                                          className={`px-1.5 py-0.5 text-[8px] font-bold rounded transition-colors ${appliedCouponCol === 'no-vat' ? 'bg-red-500 text-white' : 'text-red-500 border border-red-300 hover:bg-red-50'}`}>
                                          {appliedCouponCol === 'no-vat' ? '✓ ใช้คูปอง' : 'ใช้คูปอง'}
                                        </button>
                                      )}
                                    </div>
                                    {displayNvTotal > 0 && appliedCouponCol === 'no-vat' && appliedCouponVal > 0 ? (
                                      <div className="w-full flex flex-col items-end gap-0">
                                        <div className="text-[9px] text-gray-400 leading-none line-through">{fmt2(displayNvTotal)}</div>
                                        <div className="text-[8px] text-red-500 font-bold leading-none">-{fmt2(appliedCouponVal)}</div>
                                        <div className={`text-xl font-extrabold leading-none ${vatMode === 'no-vat' ? 'text-orange-500' : 'text-gray-400'}`}>{fmt2(displayNvTotal - appliedCouponVal)}</div>
                                      </div>
                                    ) : (
                                      <div className={`w-full text-xl font-extrabold text-right leading-none ${vatMode === 'no-vat' ? 'text-orange-500' : 'text-gray-400'}`}>
                                        {displayNvTotal > 0 ? fmt2(displayNvTotal) : ''}
                                      </div>
                                    )}
                                  </div>
                                </td>,
                                // right: VAT
                                <td key={`${si}-ip4b`} colSpan={2} rowSpan={2} className={`${base} p-1 ${vatMode === 'vat' ? 'bg-green-50' : 'bg-gray-50'} align-middle`}>
                                  <div className="flex flex-col items-center justify-center h-full gap-0.5">
                                    <div className="no-print self-start flex items-center gap-1">
                                      <button
                                        onClick={() => setVatMode('vat')}
                                        className={`px-3 py-1 text-[16px] font-bold rounded transition-colors ${vatMode === 'vat' ? 'bg-[#9b9484] text-white' : 'bg-gray-200 text-gray-500 hover:bg-gray-300'}`}>
                                        รวมแวต
                                      </button>
                                      {couponVal > 0 && displayVTotal > 0 && (
                                        <button
                                          onClick={() => setAppliedCouponCol(prev => prev === 'vat' ? null : 'vat')}
                                          className={`px-1.5 py-0.5 text-[8px] font-bold rounded transition-colors ${appliedCouponCol === 'vat' ? 'bg-red-500 text-white' : 'text-red-500 border border-red-300 hover:bg-red-50'}`}>
                                          {appliedCouponCol === 'vat' ? '✓ ใช้คูปอง' : 'ใช้คูปอง'}
                                        </button>
                                      )}
                                    </div>
                                    {displayVTotal > 0 && appliedCouponCol === 'vat' && appliedCouponVal > 0 ? (
                                      <div className="w-full flex flex-col items-end gap-0">
                                        <div className="text-[9px] text-gray-400 leading-none line-through">{fmt2(displayVTotal)}</div>
                                        <div className="text-[8px] text-red-500 font-bold leading-none">-{fmt2(appliedCouponVal)}</div>
                                        <div className={`text-xl font-extrabold leading-none ${vatMode === 'vat' ? 'text-green-600' : 'text-gray-400'}`}>{fmt2(displayVTotal - appliedCouponVal)}</div>
                                      </div>
                                    ) : (
                                      <div className={`w-full text-xl font-extrabold text-right leading-none ${vatMode === 'vat' ? 'text-green-600' : 'text-gray-400'}`}>
                                        {displayVTotal > 0 ? fmt2(displayVTotal) : ''}
                                      </div>
                                    )}
                                  </div>
                                </td>,
                              ]
                            }
                            if (pr === 6) return []

                            // pr 7-9: วันที่ (left colSpan=2 rowSpan=3) + เบิกของ (right colSpan=2 rowSpan=3)
                            if (pr === 7) return stockPrintMode ? [
                              <td key={`${si}-ip6a`} colSpan={4} rowSpan={3}
                                className={`${base} p-1 bg-gray-50 align-middle overflow-hidden`}>
                                <div className="flex flex-col items-center justify-center h-full gap-0.5">
                                  <div className="text-[14px] text-gray-400 leading-none">วันที่</div>
                                  <div className="text-[20px] font-extrabold text-gray-500 leading-none text-center truncate w-full">
                                    {today}
                                  </div>
                                </div>
                              </td>,
                            ] : [
                              <td key={`${si}-ip5a`} colSpan={2} rowSpan={3}
                                className={`${base} p-1 bg-gray-50 align-middle overflow-hidden`}>
                                <div className="flex flex-col items-center justify-center h-full gap-0.5">
                                  <div className="text-[14px] text-gray-400 leading-none">วันที่</div>
                                  <div className="text-[20px] font-extrabold text-gray-500 leading-none text-center truncate w-full">
                                    {today}
                                  </div>
                                </div>
                              </td>,
                              <td key={`${si}-ip5b`} colSpan={2} rowSpan={3}
                                className={`${base} p-1 align-middle ${withdrawalTypeId === null && !isAutoForced ? 'bg-red-50' : 'bg-white'}`}>
                                <div className="flex flex-col justify-center h-full gap-0.5">
                                  <div className="text-[14px] text-gray-500 font-semibold leading-none">เบิกของ</div>
                                  <select
                                    value={withdrawalTypeId ?? ''}
                                    disabled={isAutoForced || queueActive}
                                    onChange={e => {
                                      const id = e.target.value ? Number(e.target.value) : null
                                      setWithdrawalTypeId(id)
                                      // map ชื่อ → sourceType เพื่อ vehicleType logic
                                      const name = withdrawalTypes.find(w => w.id === id)?.name ?? ''
                                      const src = name.includes('โรงกล่อง') ? 'โรงกล่อง'
                                               : name.includes('โรงกระบอก') ? 'โรงกระบอก'
                                               : name.includes('BB') ? 'โรงบับเบิล'
                                               : name.includes('โกดัง') ? 'โกดัง' : 'หน้าร้าน'
                                      setSourceType(src)
                                      if ((src === 'โรงกล่อง' || src === 'โรงบับเบิล' || src === 'โรงกระบอก') && vehicleType !== 'รับเอง' && vehicleType !== 'รถโรงงาน') setVehicleType('')
                                    }}
                                    className={`w-full border-2 rounded font-bold text-[13px] h-8 px-0.5 focus:outline-none ${isAutoForced ? 'bg-blue-50 border-blue-400 text-blue-700 opacity-90' : withdrawalTypeId === null ? 'bg-white border-red-400 text-red-500' : 'bg-white border-gray-400 text-gray-500'}`}>
                                    <option value="" disabled>— เลือก —</option>
                                    {allowedWithdrawalTypes.map(wt => (
                                      <option key={wt.id} value={wt.id}>{wt.name}</option>
                                    ))}
                                  </select>
                                </div>
                              </td>,
                            ]
                            if (pr === 8 || pr === 9) return []

                            // pr 10-12: สาขา (left colSpan=2 rowSpan=3) + รถ (right colSpan=2 rowSpan=3)
                            if (pr === 10 && stockPrintMode) return [
                              <td key={`${si}-ip10s`} colSpan={4} rowSpan={3} className={`${base} bg-gray-50`} />,
                            ]
                            if (pr === 10) return [
                              <td key={`${si}-ip8a`} colSpan={2} rowSpan={3}
                                className={`${base} p-1 bg-gray-50 align-middle overflow-hidden`}>
                                {branchInfo ? (
                                  <div className="flex flex-col justify-center h-full gap-0.5">
                                    <div className="text-[11px] font-extrabold text-gray-500 leading-none">สาขา/ตัวแทน</div>
                                    <div className="text-2xl font-extrabold text-gray-500 leading-tight truncate">
                                      {branchInfo.name}
                                    </div>
                                    <div className="text-[8px] text-gray-500 leading-none truncate">{branchInfo.phone}</div>
                                  </div>
                                ) : (
                                  <div className="text-[8px] text-gray-400 italic">ยังไม่ได้เข้าสู่ระบบ</div>
                                )}
                              </td>,
                              <td key={`${si}-ip8b`} colSpan={2} rowSpan={3}
                                className={`${base} p-1 align-middle ${(vehicleType === '' || cannotBook25k) ? 'bg-red-50' : 'bg-white'}`}>
                                <div className="flex flex-col justify-center h-full gap-0.5">
                                  <div className="text-[14px] text-gray-500 font-semibold leading-none">จัดส่ง</div>
                                  <select value={vehicleType}
                                    disabled={autoForceWarehouse}
                                    onChange={e => setVehicleType(e.target.value)}
                                    className={`w-full border-2 rounded font-bold text-[13px] h-8 px-0.5 focus:outline-none ${isAutoForced ? 'bg-blue-50 border-blue-400 text-blue-700 opacity-90' : (vehicleType === '' || cannotBook25k) ? 'bg-white border-red-400 text-red-500' : 'bg-white border-gray-400 text-gray-500'}`}>
                                    <option value="" disabled>— เลือก —</option>
                                    {allowedDeliveryMethods.map(d => (
                                      <option key={d.id} value={d.name}>{d.name}</option>
                                    ))}
                                  </select>
                                  {cannotBook25k && (
                                    <div className="text-[7px] text-red-600 font-bold leading-tight">
                                      เต็มคันต้องยอดก่อนแวต 25,000
                                    </div>
                                  )}
                                  {!stockPrintMode && queueActive && queueSel && (
                                    <button type="button" onClick={() => openQueuePicker(queueSel.type)}
                                      className="no-print text-left text-[9px] text-[#6b6457] leading-tight underline decoration-dotted">
                                      🚚 {queueLabel(queueSel)} (เปลี่ยน)
                                    </button>
                                  )}
                                  {!stockPrintMode && !queueActive && queueTypeOf(vehicleType) && (
                                    <button type="button" onClick={() => openQueuePicker(queueTypeOf(vehicleType)!)}
                                      className="no-print rounded bg-[#9b9484] text-white text-[10px] px-1 py-0.5">
                                      🚚 เลือกรอบรถ
                                    </button>
                                  )}
                                  {!stockPrintMode && queueSel && !queueActive && !queueTypeOf(vehicleType) && (
                                    <div className="no-print text-[9px] text-red-600 leading-tight">
                                      {fcR.factory
                                        ? <>⚠ ใบนี้เข้าเงื่อนไขโรงงานส่งตรง ซึ่งประหยัดค่ารถมากกว่า รอบรถที่จองไว้ ({queueLabel(queueSel)}) จะถูกยกเลิกเมื่อกดบันทึก หากปรับรายการจนไม่เข้าเงื่อนไขโรงงาน ระบบจะกลับไปใช้รอบเดิมให้อัตโนมัติ</>
                                        : <>⚠ รอบรถที่จองไว้ ({queueLabel(queueSel)}) จะถูกยกเลิกเมื่อกดบันทึก หากต้องการใช้รอบเดิม เลือกจัดส่งเป็น &quot;{truckName(queueSel.truck)}&quot; อีกครั้ง</>}
                                    </div>
                                  )}
                                </div>
                              </td>,
                            ]
                            if (pr === 11 || pr === 12) return []
                            return [<td key={`${si}-ipx`} colSpan={4} className="border border-gray-200 bg-gray-50" />]
                          }

                          const cell = sec.rows[rowIdx] ?? null

                          if (!cell) return [
                            <td key={`${si}-en`} className="border border-gray-200 bg-gray-50" />,
                            <td key={`${si}-ep`} className="border border-gray-200 bg-gray-50" />,
                            <td key={`${si}-eq`} className="border border-gray-200 bg-gray-50" />,
                            <td key={`${si}-et`} className="border border-gray-200 bg-gray-50" />,
                          ]

                          if (cell.type === 'subgroup') {
                            const isFoy = FOY_SUBGROUP_NAMES.has(cell.name)
                            if (isFoy) return [
                              <td key={`${si}-sg`} colSpan={4} className="border border-gray-200 bg-gray-50 py-0" />,
                            ]
                            // Compact mode: hide subgroup header if this section has no active items under it
                            if (compactPrintMode && !compactActiveSubgroups[si].has(rowIdx)) {
                              return [<td key={`${si}-sg`} colSpan={4} className="border border-gray-200 bg-gray-50 py-0" />]
                            }
                            const sgTotal = subgroupTotals.get(`${sec.order}-${cell.name}`) ?? 0
                            const sgGray  = subgroupPrintGray.get(`${sec.order}-${cell.name}`) ?? 0
                            const isSwitchableSg = SWITCHABLE_SUBGROUP_NAMES.has(cell.name)
                            const isBubbleForceVatSg = bubbleForceVat && BUBBLE_GROUPS_SET.has(cell.name)
                            const sgBgClass = isSwitchableSg && vatMode === 'no-vat' && !isBubbleForceVatSg
                              ? 'bg-orange-500 text-white border-orange-600'
                              : SUBGROUP_BG[cell.color]
                            return [
                              <td key={`${si}-sg`} colSpan={4}
                                className={`border px-2 py-px text-[11px] font-bold print-sg ${sgBgClass} sg-gray-${sgGray}`}>
                                <div className="flex items-center justify-between gap-1">
                                  <span>{cell.name}</span>
                                  <div className="flex items-center gap-1.5">
                                    {sgTotal > 0 && (
                                      <span className="text-[8px] font-semibold opacity-90 whitespace-nowrap">฿{fmt2(sgTotal)}</span>
                                    )}
                                    {cell.name === 'ฝาปิดกระบอก' && !compactPrintMode && (
                                      <button
                                        onClick={e => { e.stopPropagation(); autoCapEnabled ? clearCaps() : enableAutoCap() }}
                                        className="no-print text-[11px] px-2 py-0.5 rounded font-bold whitespace-nowrap bg-black text-white hover:bg-gray-800 transition-colors"
                                      >
                                        {autoCapEnabled ? '-ฝา' : '+ฝา'}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </td>,
                            ]
                          }

                          if (cell.type === 'foy_cat') {
                            if (compactPrintMode && !compactActiveFoyCats[si].has(rowIdx)) {
                              return [<td key={`${si}-fc`} colSpan={4} className="border border-gray-200 bg-gray-50 py-0" />]
                            }
                            const catBg = '#f97316'
                            return [
                              <td key={`${si}-fc`} colSpan={4}
                                onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined}
                                style={{ backgroundColor: catBg }}
                                className="border px-2 py-px text-[10px] font-bold text-white cursor-pointer print-sg">
                                <div className="flex items-center justify-between gap-1 w-full">
                                  <span>กระดาษฝอย {cell.category}</span>
                                  <span className="text-[8px] font-normal opacity-70">→ แก้ไข</span>
                                </div>
                              </td>,
                            ]
                          }

                          if (cell.type === 'foy_item') {
                            const itemBg = FOY_ITEM_BG[cell.category] ?? '#fefce8'
                            const foyPrice = getFoyModelPrice(cell.category, cell.model_name)
                            const foyStock = getFoyModelStock(cell.category, cell.model_name)
                            const foyWp    = getFoyModelWp(cell.category, cell.model_name)
                            const displayQty    = stockPrintMode ? foyStock : cell.qty
                            const displayPrice  = stockPrintMode ? foyWp : foyPrice
                            const displayAmount = stockPrintMode ? foyStock * foyWp : cell.amount
                            return [
                              <td key={`${si}-fin`} onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} style={{ backgroundColor: itemBg }} className="border border-gray-300 px-1 py-px text-gray-700 overflow-hidden cursor-pointer">
                                <div className="flex items-center justify-between gap-0.5">
                                  <span className="truncate">{cell.model_name}</span>
                                  {foyStock > 0 && <span className="text-[8px] text-blue-400 font-semibold shrink-0 whitespace-nowrap">{foyStock.toLocaleString('th-TH')}</span>}
                                </div>
                              </td>,
                              <td key={`${si}-fip`} onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} style={{ backgroundColor: itemBg }} className="border border-gray-300 px-1 py-px text-right text-gray-400 cursor-pointer price-col">
                                {displayPrice > 0 ? displayPrice.toLocaleString('th-TH', { minimumFractionDigits: 2 }) : ''}
                              </td>,
                              <td key={`${si}-fiq`} onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} style={{ backgroundColor: itemBg }} className="border border-gray-300 px-1 py-px text-right font-semibold text-gray-700 cursor-pointer">
                                {displayQty > 0 ? displayQty : ''}
                              </td>,
                              <td key={`${si}-fit`} onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} style={{ backgroundColor: itemBg }} className="border border-gray-300 px-1 py-px text-right text-gray-700 cursor-pointer price-col">
                                {fmt2(displayAmount)}
                              </td>,
                            ]
                          }

                          const { product: p } = cell
                          const isLocked   = lockFactory !== null && !inFactoryGroup(p, lockFactory)
                          const price      = (BUBBLE_GROUPS_SET.has(p.group_name) && bubbleForceVat)
                            ? Math.round(getProductPrice(p.price) * 1.07 * 100) / 100
                            : getProductPrice(p.price)
                          const stockQty   = parseFloat(p.stock_qty ?? '0') || 0
                          const qty        = stockPrintMode ? stockQty : (pending[p.id] ?? 0)
                          const total      = qty * price
                          const hasPending = stockPrintMode ? stockQty > 0 : (pending[p.id] ?? 0) > 0

                          if (FOY_GROUP_NAMES.has(p.group_name)) {
                            // Catalog FOY rows are replaced by foy_cat/foy_item via injectFoyRows.
                            // This branch only fires when foyPending is empty (no rows injected).
                            const bg = sec.is_vat_included ? 'bg-gray-200 text-gray-500' : 'bg-orange-50 text-gray-500'
                            return [
                              <td key={`${si}-pn`} onClick={lockNonBubble ? undefined : handleFoyNavigate} data-lock={lockNonBubble ? '1' : undefined} colSpan={4} className={`border border-gray-300 px-1 py-px ${bg} overflow-hidden cursor-pointer`}>
                                <div className="flex items-center gap-1">
                                  <span className="truncate">{p.product_name}</span>
                                  <span className="text-[9px] text-teal-700 ml-2 shrink-0">→</span>
                                </div>
                              </td>,
                            ]
                          }

                          const nameBg = sec.is_vat_included ? 'bg-gray-200 text-gray-500' : 'bg-orange-50 text-gray-500'
                          const pendingRing = hasPending ? 'ring-1 ring-inset ring-yellow-400' : ''
                          const qtyBg = hasPending ? 'bg-yellow-50' : (sec.is_vat_included ? 'bg-gray-200' : 'bg-orange-50')

                          const prio = productPriorities[p.id] ?? null
                          const PRIO_BORDER: Record<PriorityLevel, string> = {
                            critical:  'border-l-[3px] border-l-red-600',
                            important: 'border-l-[3px] border-l-blue-600',
                          }
                          const PRIO_TEXT: Record<PriorityLevel, string> = {
                            critical:  'text-red-700 font-semibold',
                            important: 'text-blue-700 font-semibold',
                          }
                          const prioBorderCls = prio ? PRIO_BORDER[prio] : ''
                          const prioTextCls   = prio ? PRIO_TEXT[prio] : ''
                          const canClickPrio  = !!priorityMode && !stockPrintMode && !compactPrintMode

                          return [
                            // ชื่อสินค้า
                            <td key={`${si}-pn`} data-lock={isLocked ? '1' : undefined}
                              onClick={canClickPrio && !isLocked ? () => handlePriorityClick(p.id) : undefined}
                              className={`border border-gray-300 px-1 py-px ${nameBg} ${pendingRing} ${prioBorderCls} relative overflow-hidden${canClickPrio ? ' cursor-pointer select-none' : ''}`}
                              title={p.product_name}>
                              {p.stock_qty !== null && p.stock_qty !== undefined && (
                                <span className="absolute top-0 right-0 text-[7px] text-blue-500 leading-none px-0.5 py-px">
                                  {parseFloat(String(p.stock_qty)).toLocaleString('th-TH', { maximumFractionDigits: 0 })}
                                </span>
                              )}
                              <div className={`truncate pr-4 ${prioTextCls}`}>{p.product_name}</div>
                            </td>,

                            // ราคา/หน่วย
                            <td key={`${si}-pp`} data-lock={isLocked ? '1' : undefined} className={`border border-gray-300 px-1 py-px text-right price-col ${nameBg}`}>
                              {p.price ? price.toLocaleString('th-TH', { minimumFractionDigits: 2 }) : '–'}
                            </td>,

                            // จำนวน
                            <td key={`${si}-pq`} data-lock={isLocked ? '1' : undefined} className={`border border-gray-300 p-0 ${qtyBg}`}>
                              {p.price && (
                                stockPrintMode ? (
                                  <div className={`w-full px-1 py-px text-[13px] text-right ${qty > 0 ? 'font-semibold' : ''}`}>
                                    {qty > 0 ? qty.toLocaleString('th-TH', { maximumFractionDigits: 2 }) : ''}
                                  </div>
                                ) : (
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={qty || ''}
                                    onChange={() => {}}
                                    key={`qty-${p.id}-${resetKey}`}
                                    readOnly
                                    disabled={isLocked}
                                    onFocus={isLocked ? undefined : () => setQtyPopup({ id: p.id, name: p.product_name, subgroupName: p.subgroup_name, stockQty: parseFloat(String(p.stock_qty ?? '0')) || 0, accent: sec.is_vat_included ? '#f0f9ff' : '#fff7ed' })}
                                    onClick={isLocked ? undefined : () => setQtyPopup({ id: p.id, name: p.product_name, subgroupName: p.subgroup_name, stockQty: parseFloat(String(p.stock_qty ?? '0')) || 0, accent: sec.is_vat_included ? '#f0f9ff' : '#fff7ed' })}
                                    className={`w-full px-1 py-px text-[13px] text-gray-900 text-right bg-transparent focus:outline-none cursor-pointer ${hasPending ? 'font-semibold' : ''}`}
                                  />
                                )
                              )}
                            </td>,

                            // รวม
                            <td key={`${si}-pt`} data-lock={isLocked ? '1' : undefined} className={`border border-gray-300 px-1 py-px text-right price-col ${nameBg}`}>
                              {total > 0 ? fmt2(total) : ''}
                            </td>,
                          ]
                        })}
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              </div>
            </div>
            </div>{/* end viewScale wrapper */}

            {/* ── Page 2: ใบจองกระดาษฝอย ──────────────────────────────────── */}
            <div className="foy-print-frame bg-white">
              {(() => {
                const FOY_CATS  = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก'] as const
                const catBgColor = '#f97316'
                const CAT_BG:   Record<string, string> = { '2 มิล': catBgColor, '4 มิล': catBgColor, '1.5 มิล': catBgColor, 'ฝอยหยัก': catBgColor }
                const MODEL_BG: Record<string, string> = { '2 มิล': '#F7DC6F', '4 มิล': '#F0B27A', '1.5 มิล': '#F1948A', 'ฝอยหยัก': '#C39BD3' }
                const ROW_BG:   Record<string, string> = { '2 มิล': '#FCF3CF', '4 มิล': '#FAE5D3', '1.5 มิล': '#FADBD8', 'ฝอยหยัก': '#FBDEF0' }

                type FoySeg =
                  | { kind: 'cat'; name: string }
                  | { kind: 'model'; catName: string; modelName: string; items: typeof foyStockItems }

                const segs: FoySeg[] = []
                for (const cat of FOY_CATS) {
                  if (foyCategoryVis[cat] === false) continue
                  const catItems = foyStockItems.filter(it => it.category === cat && foyModelVis[it.model_name] !== false)
                  if (catItems.length === 0) continue
                  segs.push({ kind: 'cat', name: cat })
                  const models = [...new Set(catItems.map(it => it.model_name))]
                  for (const mn of models) segs.push({ kind: 'model', catName: cat, modelName: mn, items: catItems.filter(it => it.model_name === mn) })
                }

                const NUM_COLS = 3
                const CW_COLOR = 96, CW_PRICE = 48, CW_QTY = 42, CW_TOTAL = 55
                const COL_W = CW_COLOR + CW_PRICE + CW_QTY + CW_TOTAL  // 241
                const GAP   = 4
                const TOTAL_W = NUM_COLS * COL_W + (NUM_COLS - 1) * GAP

                const perCol = Math.ceil(segs.length / NUM_COLS)
                const cols   = Array.from({ length: NUM_COLS }, (_, ci) => segs.slice(ci * perCol, (ci + 1) * perCol))

                const fmtP = (n: string | number) => {
                  const v = parseFloat(String(n))
                  return isNaN(v) || v === 0 ? '' : v.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                }

                return (
                  <div style={{ zoom: 0.82 }}>
                    <div className="text-center text-sm font-bold text-gray-500 mb-2 tracking-wide">ใบจองกระดาษฝอย</div>
                    <div className="flex" style={{ gap: GAP, width: TOTAL_W }}>
                      {cols.map((col, ci) => (
                        <div key={ci} style={{ width: COL_W, flexShrink: 0 }}>
                          {col.map((seg, si) => {
                            if (seg.kind === 'cat') {
                              return (
                                <div key={`cat-${seg.name}`}
                                  style={{ backgroundColor: CAT_BG[seg.name] ?? '#9b9484', color: 'white' }}
                                  className={`px-2 py-0.5 text-[10px] font-bold tracking-wider rounded-sm mb-1${si > 0 ? ' mt-2' : ''}`}>
                                  กระดาษฝอย {seg.name}
                                </div>
                              )
                            }
                            const mBg = MODEL_BG[seg.catName] ?? '#ccc'
                            const rBg = ROW_BG[seg.catName]   ?? '#f3f4f6'
                            const totalStock = seg.items.reduce((s, it) => s + (parseInt(it.stock_qty) || 0), 0)
                            const modelPrice = parseFloat(seg.items[0]?.warehouse_price ?? '0') || 0
                            return (
                              <div key={`m-${ci}-${si}`} className="mb-1.5">
                                <table className="border-collapse" style={{ tableLayout: 'fixed', width: COL_W }}>
                                  <colgroup>
                                    <col style={{ width: CW_COLOR }} /><col style={{ width: CW_PRICE }} />
                                    <col style={{ width: CW_QTY }} /><col style={{ width: CW_TOTAL }} />
                                  </colgroup>
                                  <thead>
                                    <tr style={{ backgroundColor: mBg, color: 'rgb(55,65,81)' }}>
                                      <th colSpan={3} className="border border-gray-400 px-1 py-0.5 font-bold text-[10px] text-left overflow-hidden">
                                        <div className="flex items-center gap-1">
                                          <span className="truncate">{seg.modelName}</span>
                                          {totalStock > 0 && <span className="text-[8px] font-semibold text-blue-300 whitespace-nowrap shrink-0">{totalStock.toLocaleString('th-TH')}</span>}
                                        </div>
                                      </th>
                                      <th className="border border-gray-400 px-1 py-0.5 text-right text-[10px] font-bold whitespace-nowrap">
                                        {fmtP(modelPrice)}
                                      </th>
                                    </tr>
                                    <tr style={{ backgroundColor: mBg, color: 'rgb(55,65,81)' }} className="text-[9px]">
                                      <th className="border border-gray-400 px-1 py-0.5 text-left font-medium">ชื่อสี</th>
                                      <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">ราคา</th>
                                      <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">จำนวน</th>
                                      <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">รวม</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {seg.items.map(item => (
                                      <tr key={item.id}>
                                        <td className="border border-gray-300 px-1 py-px text-[9px] overflow-hidden"
                                          style={{ backgroundColor: rBg }}>
                                          <div className="flex items-start justify-between gap-0.5">
                                            <span className="truncate text-gray-500">{item.color_name || item.color_code || '–'}</span>
                                            <span className="text-[7px] text-gray-400 leading-tight shrink-0">{parseInt(item.stock_qty) || 0}</span>
                                          </div>
                                        </td>
                                        <td className="border border-gray-300 px-1 py-px text-right text-[9px] text-gray-500"
                                          style={{ backgroundColor: rBg }}>
                                          {fmtP(item.warehouse_price)}
                                        </td>
                                        <td className="border border-gray-300 p-0" style={{ backgroundColor: '#ffffff' }}></td>
                                        <td className="border border-gray-300 px-1 py-px" style={{ backgroundColor: rBg }}></td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )
                          })}
                        </div>
                      ))}
                    </div>

                    {/* Info panel */}
                    <div className="flex gap-1 mt-2" style={{ width: TOTAL_W }}>
                      <div className="flex-1 border border-gray-400 rounded overflow-hidden">
                        <div className="flex h-14">
                          <div className="flex-1 border-r border-gray-300 p-1">
                            <div className="text-[8px] font-semibold text-gray-500">ผู้ส่งสินค้า</div>
                          </div>
                          <div className="flex-1 p-1">
                            <div className="text-[8px] font-semibold text-gray-500">ผู้รับสินค้า</div>
                          </div>
                        </div>
                      </div>
                      <div className="border border-gray-400 rounded p-1 bg-green-50 flex flex-col justify-center" style={{ width: 130 }}>
                        <div className="text-[8px] font-semibold text-gray-500">ยอดเงินรวม (฿)</div>
                      </div>
                      <div className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col items-center justify-center" style={{ width: 84 }}>
                        <div className="text-[7px] text-gray-400 leading-none">วันที่</div>
                        <div className="text-[12px] font-extrabold text-gray-500 leading-tight text-center">{today}</div>
                      </div>
                      <div className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col justify-center" style={{ width: 80 }}>
                        <div className="text-[7px] font-semibold text-gray-500 leading-none">เบิกของ</div>
                      </div>
                      <div className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col justify-center overflow-hidden" style={{ width: 100 }}>
                        {branchInfo ? (
                          <>
                            <div className="text-[7px] text-gray-400 leading-none">สาขา/ตัวแทน</div>
                            <div className="text-[13px] font-extrabold text-gray-500 leading-tight truncate">{branchInfo.name}</div>
                            <div className="text-[8px] text-gray-500 truncate">{branchInfo.phone}</div>
                          </>
                        ) : (
                          <div className="text-[8px] text-gray-400">สาขา/ตัวแทน</div>
                        )}
                      </div>
                      <div className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col justify-center" style={{ width: 90 }}>
                        <div className="text-[7px] font-semibold text-gray-500 leading-none">รถ</div>
                      </div>
                    </div>
                  </div>
                )
              })()}
            </div>

            {/* ── Print: NV form (ไม่รวม VAT) + V form (รวม VAT) ───────────── */}
            {(() => {
              type PrintItem = { subgroup: string; name: string; qty: number; price: number; total: number }
              const nvItems: PrintItem[] = []
              const vItems: PrintItem[] = []

              for (const sec of sections) {
                let currentSg = ''
                for (const row of sec.rows) {
                  if (row.type === 'subgroup') { currentSg = row.name }
                  else if (row.type === 'foy_item') {
                    if (row.qty > 0) {
                      const price = getFoyModelPrice(row.category, row.model_name)
                      nvItems.push({ subgroup: `กระดาษฝอย ${row.category}`, name: row.model_name, qty: row.qty, price, total: row.amount })
                    }
                  } else if (row.type === 'product') {
                    const qty = pending[row.product.id] ?? 0
                    if (qty > 0) {
                      const price = getProductPrice(row.product.price)
                      const item: PrintItem = { subgroup: currentSg, name: row.product.product_name, qty, price, total: price * qty }
                      if (SWITCHABLE_SUBGROUP_NAMES.has(currentSg)) nvItems.push(item)
                      else vItems.push(item)
                    }
                  }
                }
              }

              const nvTotal = nvItems.reduce((s, it) => s + it.total, 0)
              const vTotal  = vItems.reduce((s, it) => s + it.total, 0)
              const orderNo = editOrderNo ?? ''

              const renderSplitForm = (prefix: string, items: PrintItem[], total: number, isVat: boolean, couponDiscount = 0) => {
                if (items.length === 0) return null
                const groups = new Map<string, PrintItem[]>()
                for (const it of items) {
                  if (!groups.has(it.subgroup)) groups.set(it.subgroup, [])
                  groups.get(it.subgroup)!.push(it)
                }
                const hdrBg = isVat ? '#9b9484' : '#f97316'
                return (
                  <div className="vat-split-print-frame">
                    {/* form header */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 6, borderBottom: '2px solid #9b9484', paddingBottom: 4 }}>
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 'bold', color: '#333' }}>
                          {isVat ? 'ใบจองสินค้า — รวม VAT 7%' : 'ใบจองสินค้า — ไม่รวม VAT'}
                        </div>
                        <div style={{ fontSize: 10, color: '#666', marginTop: 2 }}>
                          สาขา: {branchInfo?.name ?? '—'} &nbsp;|&nbsp; วันที่: {today}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 11, color: '#888' }}>เลขที่ใบจอง</div>
                        <div style={{ fontSize: 16, fontWeight: 'bold', color: '#333' }}>{prefix}{orderNo || '—'}</div>
                      </div>
                    </div>

                    {/* items table */}
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                      <thead>
                        <tr style={{ backgroundColor: hdrBg }}>
                          <th style={{ textAlign: 'left', padding: '3px 5px', border: '1px solid #bbb', color: 'white', fontWeight: 'bold' }}>ชื่อสินค้า</th>
                          <th style={{ textAlign: 'right', padding: '3px 5px', border: '1px solid #bbb', color: 'white', width: 52 }}>จำนวน</th>
                          <th style={{ textAlign: 'right', padding: '3px 5px', border: '1px solid #bbb', color: 'white', width: 68 }}>ราคา/หน่วย</th>
                          <th style={{ textAlign: 'right', padding: '3px 5px', border: '1px solid #bbb', color: 'white', width: 82 }}>ยอดรวม (฿)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from(groups.entries()).map(([sg, sgItems]) => (
                          <Fragment key={sg}>
                            <tr className="sg-header">
                              <td colSpan={4} style={{ backgroundColor: hdrBg, color: 'white', fontWeight: 'bold', fontSize: 10, padding: '2px 5px', border: '1px solid #bbb' }}>
                                {sg}
                              </td>
                            </tr>
                            {sgItems.map((it, i) => (
                              <tr key={i} style={{ backgroundColor: i % 2 === 0 ? '#ffffff' : '#f7f7f5' }}>
                                <td style={{ padding: '2px 5px', border: '1px solid #e0e0e0' }}>{it.name}</td>
                                <td style={{ textAlign: 'right', padding: '2px 5px', border: '1px solid #e0e0e0' }}>{it.qty}</td>
                                <td style={{ textAlign: 'right', padding: '2px 5px', border: '1px solid #e0e0e0' }}>{fmt2(it.price)}</td>
                                <td style={{ textAlign: 'right', padding: '2px 5px', border: '1px solid #e0e0e0' }}>{fmt2(it.total)}</td>
                              </tr>
                            ))}
                          </Fragment>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={3} style={{ textAlign: 'right', fontWeight: 'bold', padding: '4px 5px', border: '1px solid #bbb', borderTop: '2px solid #9b9484' }}>
                            {isVat ? 'ยอดเงินรวม (รวม VAT 7%)' : 'ยอดเงินรวม (ไม่รวม VAT)'}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 'bold', fontSize: 14, padding: '4px 5px', border: '1px solid #bbb', borderTop: '2px solid #9b9484' }}>
                            {fmt2(total)}
                          </td>
                        </tr>
                        {couponDiscount > 0 && (
                          <>
                            <tr>
                              <td colSpan={3} style={{ textAlign: 'right', padding: '3px 5px', border: '1px solid #bbb', color: '#dc2626' }}>
                                คูปองส่วนลด
                              </td>
                              <td style={{ textAlign: 'right', padding: '3px 5px', border: '1px solid #bbb', color: '#dc2626', fontWeight: 'bold' }}>
                                -{fmt2(couponDiscount)}
                              </td>
                            </tr>
                            <tr>
                              <td colSpan={3} style={{ textAlign: 'right', fontWeight: 'bold', padding: '4px 5px', border: '1px solid #bbb', borderTop: '2px solid #9b9484' }}>
                                ยอดเงินรวม
                              </td>
                              <td style={{ textAlign: 'right', fontWeight: 'bold', fontSize: 15, padding: '4px 5px', border: '1px solid #bbb', borderTop: '2px solid #9b9484', color: '#16a34a' }}>
                                {fmt2(total - couponDiscount)}
                              </td>
                            </tr>
                          </>
                        )}
                      </tfoot>
                    </table>

                    {/* signature row */}
                    <div style={{ display: 'flex', gap: 16, marginTop: 24 }}>
                      <div style={{ flex: 1, borderTop: '1px solid #bbb', paddingTop: 4, textAlign: 'center', fontSize: 10, color: '#777' }}>ผู้ส่งสินค้า</div>
                      <div style={{ flex: 1, borderTop: '1px solid #bbb', paddingTop: 4, textAlign: 'center', fontSize: 10, color: '#777' }}>ผู้รับสินค้า</div>
                    </div>
                  </div>
                )
              }

              const grandTotal = nvTotal + vTotal

              return (
                <>
                  {renderSplitForm('NV', nvItems, nvTotal, false, 0)}
                  {renderSplitForm('V', vItems, vTotal, true, 0)}
                  {appliedCouponVal > 0 && grandTotal > 0 && (
                    <div className="vat-split-print-frame">
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 8 }}>
                        <tbody>
                          <tr>
                            <td colSpan={3} style={{ textAlign: 'right', padding: '4px 5px', border: '1px solid #bbb', fontWeight: 'bold' }}>
                              ยอดรวมสินค้า
                            </td>
                            <td style={{ textAlign: 'right', padding: '4px 5px', border: '1px solid #bbb', fontWeight: 'bold', width: 120 }}>
                              {fmt2(grandTotal)}
                            </td>
                          </tr>
                          <tr>
                            <td colSpan={3} style={{ textAlign: 'right', padding: '4px 5px', border: '1px solid #bbb', color: '#dc2626', fontWeight: 'bold' }}>
                              คูปองส่วนลด
                            </td>
                            <td style={{ textAlign: 'right', padding: '4px 5px', border: '1px solid #bbb', color: '#dc2626', fontWeight: 'bold' }}>
                              -{fmt2(appliedCouponVal)}
                            </td>
                          </tr>
                          <tr style={{ backgroundColor: '#f0fdf4' }}>
                            <td colSpan={3} style={{ textAlign: 'right', padding: '6px 5px', border: '2px solid #9b9484', fontWeight: 'bold', fontSize: 14 }}>
                              ยอดสุดท้ายที่ต้องโอน
                            </td>
                            <td style={{ textAlign: 'right', padding: '6px 5px', border: '2px solid #9b9484', fontWeight: 'bold', fontSize: 16, color: '#16a34a' }}>
                              {fmt2(grandTotal - appliedCouponVal)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )
            })()}

            </>
          )}
        </div>
      </main>

      {/* ── Print popup (after save) ──────────────────────────────────────── */}
      {showPrintPopup && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center px-4"
          onClick={() => setShowPrintPopup(false)}>
          <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-xs flex flex-col items-center gap-4"
            onClick={e => e.stopPropagation()}>
            <div className="text-2xl">✅</div>
            <div className="text-base font-bold text-gray-800 text-center">บันทึกใบจองสำเร็จ</div>
            <button
              onClick={() => { setShowPrintPopup(false); handleCompactPrint() }}
              className="w-full py-3 rounded-xl bg-[#1a6b4a] text-white font-bold text-base hover:bg-[#155a3e] transition-colors"
            >
              🖨️ พิมพ์ใบจอง
            </button>
            <p className="text-xs text-gray-500 text-center leading-relaxed">
              กดแล้วตรวจสอบก่อนแคปหน้าจอส่งเข้ากลุ่ม<br/>เพื่อ จัดของ/จัดคิว ส่งให้ค่ะ
            </p>
            <button
              onClick={() => setShowPrintPopup(false)}
              className="text-xs text-gray-400 hover:text-gray-600 underline"
            >
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* ── Qty popup ─────────────────────────────────────────────────────── */}
      {qtyPopup && (() => {
        const entered        = parseInt(popupVal) || 0
        const stock          = qtyPopup.stockQty
        const remaining      = stock - entered
        const overStock      = entered > stock
        const exact          = !overStock && entered === stock && stock > 0
        const currentPrio    = productPriorities[qtyPopup.id] ?? null
        const criticalCount  = priorityCounts.critical
        const importantCount = priorityCounts.important
        const togglePrio = (level: PriorityLevel) => {
          const isCurrent = currentPrio === level
          if (isCurrent) {
            setProductPriorities(prev => { const n = { ...prev }; delete n[qtyPopup.id]; return n })
          } else if (level === 'critical' && criticalCount < PRIORITY_LIMITS.critical) {
            setProductPriorities(prev => ({ ...prev, [qtyPopup.id]: 'critical' }))
          } else if (level === 'important' && importantCount < PRIORITY_LIMITS.important) {
            setProductPriorities(prev => ({ ...prev, [qtyPopup.id]: 'important' }))
          }
        }
        return (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-end justify-center sm:items-center"
            onClick={() => setQtyPopup(null)}>
            <div className="rounded-t-3xl sm:rounded-3xl shadow-2xl px-5 pt-4 pb-8 sm:pb-5 w-full max-w-sm border-t-4"
              style={{ backgroundColor: qtyPopup.accent, borderColor: '#9b9484' }}
              onClick={e => e.stopPropagation()}>

              {/* Drag handle */}
              <div className="w-10 h-1 bg-gray-400/40 rounded-full mx-auto mb-3 sm:hidden" />

              {/* Product name + stock */}
              <div className="flex items-start justify-between mb-3 gap-3">
                <div className="min-w-0 flex-1">
                  {/* หมวดสินค้า */}
                  <div className="text-base font-extrabold px-2 py-0.5 rounded-lg inline-block mb-1.5"
                    style={{ backgroundColor: qtyPopup.accent === '#f0f9ff' ? '#bae6fd' : '#fed7aa', color: '#374151' }}>
                    {qtyPopup.subgroupName}
                  </div>
                  {/* ชื่อสินค้า */}
                  <div className="text-xl font-extrabold text-gray-900 leading-tight">{qtyPopup.name}</div>
                </div>
                <div className="shrink-0 text-right bg-blue-50 border border-blue-200 rounded-xl px-3 py-1.5">
                  <div className="text-[10px] text-blue-400 font-semibold leading-none">สต็อค</div>
                  <div className="text-2xl font-extrabold text-blue-600 leading-tight">{stock}</div>
                </div>
              </div>

              {/* Large input */}
              <input
                ref={popupInputRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={popupVal}
                placeholder="0"
                onChange={e => setPopupVal(e.target.value.replace(/\D/g, ''))}
                onKeyDown={e => { if (e.key === 'Enter') confirmPopup(); if (e.key === 'Escape') setQtyPopup(null) }}
                className="w-full text-5xl font-extrabold text-gray-900 text-center border-2 rounded-2xl px-4 py-3 focus:outline-none bg-white"
                style={{ borderColor: overStock ? '#ef4444' : exact ? '#f97316' : '#9b9484' }}
              />

              {/* Feedback */}
              <div className={`text-center mt-2 text-sm font-bold h-5 ${!sourceType.includes('โรงบับเบิล') && overStock ? 'text-red-600' : exact && !sourceType.includes('โรงบับเบิล') ? 'text-orange-600' : popupVal && !sourceType.includes('โรงบับเบิล') ? 'text-green-700' : 'text-transparent'}`}>
                {popupVal && !sourceType.includes('โรงบับเบิล')
                  ? overStock  ? `${entered} / ${stock} ⚠ เกินสต็อค`
                    : exact    ? `${entered} / ${stock} · หมดพอดี`
                               : `${entered} / ${stock} · เหลือ ${remaining}`
                  : '·'}
              </div>

              {/* Priority buttons */}
              <div className="flex gap-2 mt-3">
                {/* Red — ต้องครบ */}
                <button
                  onClick={() => togglePrio('critical')}
                  disabled={currentPrio !== 'critical' && criticalCount >= PRIORITY_LIMITS.critical}
                  className={`flex-1 py-2 rounded-xl font-extrabold text-sm transition-all active:scale-95 border-2 flex flex-col items-center leading-tight ${
                    currentPrio === 'critical'
                      ? 'bg-red-600 text-white border-red-700 shadow-md ring-2 ring-red-300'
                      : criticalCount >= PRIORITY_LIMITS.critical
                        ? 'bg-red-50 text-red-300 border-red-200 cursor-not-allowed'
                        : 'bg-red-500 text-white border-red-600 hover:bg-red-600 shadow-sm'
                  }`}>
                  <span>{currentPrio === 'critical' ? '✓ ต้องครบ' : 'ต้องครบ'}</span>
                  <span className="text-[10px] font-normal mt-0.5 opacity-80">
                    {currentPrio === 'critical' ? 'คลิกเพื่อยกเลิก' : criticalCount >= PRIORITY_LIMITS.critical ? `เต็มแล้ว (${PRIORITY_LIMITS.critical}/${PRIORITY_LIMITS.critical})` : `เหลือ ${PRIORITY_LIMITS.critical - criticalCount} สิทธิ์`}
                  </span>
                </button>
                {/* Blue — เท่าที่มี */}
                <button
                  onClick={() => togglePrio('important')}
                  disabled={currentPrio !== 'important' && importantCount >= PRIORITY_LIMITS.important}
                  className={`flex-1 py-2 rounded-xl font-extrabold text-sm transition-all active:scale-95 border-2 flex flex-col items-center leading-tight ${
                    currentPrio === 'important'
                      ? 'bg-blue-600 text-white border-blue-700 shadow-md ring-2 ring-blue-300'
                      : importantCount >= PRIORITY_LIMITS.important
                        ? 'bg-blue-50 text-blue-300 border-blue-200 cursor-not-allowed'
                        : 'bg-blue-500 text-white border-blue-600 hover:bg-blue-600 shadow-sm'
                  }`}>
                  <span>{currentPrio === 'important' ? '✓ เท่าที่มี' : 'เท่าที่มี'}</span>
                  <span className="text-[10px] font-normal mt-0.5 opacity-80">
                    {currentPrio === 'important' ? 'คลิกเพื่อยกเลิก' : importantCount >= PRIORITY_LIMITS.important ? `เต็มแล้ว (${PRIORITY_LIMITS.important}/${PRIORITY_LIMITS.important})` : `เหลือ ${PRIORITY_LIMITS.important - importantCount} สิทธิ์`}
                  </span>
                </button>
              </div>

              {/* Confirm/cancel */}
              <div className="flex gap-3 mt-3">
                <button onClick={() => setQtyPopup(null)}
                  className="flex-1 py-3 rounded-2xl bg-white/70 hover:bg-white text-gray-600 font-semibold text-base transition-colors border border-gray-300">
                  ยกเลิก
                </button>
                <button onClick={confirmPopup}
                  className="flex-[2] py-3 rounded-2xl text-white font-bold text-base transition-colors shadow"
                  style={{ backgroundColor: '#f97316' }}>
                  ✓ ยืนยัน
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ── Cancel order modal ─────────────────────────────────────────────── */}
      {cancelModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center px-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xs p-6 flex flex-col items-center gap-4">
            {cancelModal === 'confirm' ? (
              <>
                <div className="text-4xl">🗑️</div>
                <div className="text-base font-bold text-gray-800 text-center">
                  ยืนยันยกเลิกใบจอง<br />
                  <span className="text-red-500 font-mono">{editOrderNo}</span> ?
                </div>
                <p className="text-xs text-gray-400 text-center">รายการสินค้าทั้งหมดจะถูกยกเลิก และสต็อคจะถูกคืน</p>
                <div className="flex gap-3 w-full mt-1">
                  <button
                    onClick={() => setCancelModal(null)}
                    disabled={saving}
                    className="flex-1 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-600 font-semibold text-sm transition-colors disabled:opacity-50"
                  >
                    ยกเลิก
                  </button>
                  <button
                    onClick={executeCancelOrder}
                    disabled={saving}
                    className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm transition-colors disabled:opacity-50"
                  >
                    {saving ? 'กำลังดำเนินการ...' : 'ยืนยัน'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="text-5xl">✅</div>
                <div className="text-lg font-bold text-green-600 text-center">ยกเลิกใบจองสำเร็จ</div>
                <div className="text-sm text-gray-400 text-center">กำลังกลับไปหน้ารายการ...</div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Branch switch modal */}
      {showBranchSwitch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowBranchSwitch(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="bg-[#9b9484] text-white px-5 py-3 rounded-t-2xl flex items-center justify-between">
              <span className="font-bold">เปลี่ยนสาขา</span>
              <button onClick={() => setShowBranchSwitch(false)} className="text-white/70 hover:text-white text-xl leading-none">×</button>
            </div>
            <div className="p-3 flex flex-col gap-1">
              {allBranches.map(b => {
                const isSelected = branchInfo?.name === b.name
                const groupLabel = b.color_group === 'yellow' ? 'กลุ่ม B' : b.color_group === 'red' ? 'กลุ่ม C' : 'กลุ่ม A'
                const groupColor = b.color_group === 'yellow' ? 'bg-yellow-100 text-yellow-800' : b.color_group === 'red' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'
                return (
                  <button key={b.id} onClick={() => handleSwitchBranch(b)}
                    className={`w-full text-left px-4 py-2.5 rounded-xl flex items-center justify-between gap-2 transition-colors ${isSelected ? 'bg-[#9b9484] text-white' : 'hover:bg-gray-100'}`}>
                    <span className="font-medium">{b.name}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${isSelected ? 'bg-white/20 text-white' : groupColor}`}>{groupLabel}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function Booking2Page() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center h-screen text-gray-400">กำลังโหลด...</div>}>
      <Booking2Inner />
    </Suspense>
  )
}
