'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

// ── Types ─────────────────────────────────────────────────────────────────────

type PriorityLevel = 'critical' | 'important'

interface StockItem {
  id: number
  model_name: string
  category: string
  color_code: string
  color_name: string
  stock_qty: string
  warehouse_price: string
  retail_price: string
  show_in_booking: boolean
}

interface ModelGroup {
  name: string
  items: StockItem[]
}

interface CatGroup {
  name: string
  models: ModelGroup[]
}

const CATEGORIES_ORDER = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก']

const CATEGORY_BG: Record<string, string> = {
  '2 มิล':   'bg-[#F1C40F] text-gray-700',
  '4 มิล':   'bg-[#E67E22] text-gray-700',
  '1.5 มิล': 'bg-[#E74C3C] text-gray-700',
  'ฝอยหยัก': 'bg-[#9B59B6] text-gray-700',
}

const CATEGORY_MODEL_BG: Record<string, string> = {
  '2 มิล':   '#F7DC6F',
  '4 มิล':   '#F0B27A',
  '1.5 มิล': '#F1948A',
  'ฝอยหยัก': '#C39BD3',
}

const CATEGORY_ROW_BG: Record<string, string> = {
  '2 มิล':   '#FCF3CF',
  '4 มิล':   '#FAE5D3',
  '1.5 มิล': '#FADBD8',
  'ฝอยหยัก': '#FBDEF0',
}

// ── Layout constants (A4 portrait) ────────────────────────────────────────────
//
// A4 portrait content width = (210 − 2×8)mm × (96/25.4) ≈ 733 px
// 3 columns with 4px gap each → COL_W = (733 − 8) / 3 ≈ 241px
//
const NUM_COLS   = 3
const MCOL_COLOR = 96          // ชื่อสี
const MCOL_PRICE = 48          // ราคา (แบ่งมาจาก MCOL_COLOR เดิม)
const MCOL_QTY   = 42          // จำนวน
const MCOL_TOTAL = 55          // รวม
const COL_W      = MCOL_COLOR + MCOL_PRICE + MCOL_QTY + MCOL_TOTAL  // 241
const COL_GAP    = 4
const TOTAL_W    = NUM_COLS * COL_W + (NUM_COLS - 1) * COL_GAP      // 731

// A4 portrait px dimensions
const A4_W_PX    = 210 * (96 / 25.4)   // ≈ 793.7
const A4_H_PX    = 297 * (96 / 25.4)   // ≈ 1122.5
const A4_PAD_PX  = 8   * (96 / 25.4)   // ≈ 30.2
const CONTENT_SCALE = Math.min(1, (A4_W_PX - A4_PAD_PX * 2) / TOTAL_W)  // ≈ 1.0

// Print: (210−6)mm available, 3mm padding each side
const PRINT_ZOOM = Math.min(1, Math.round(((204 * 96) / 25.4) / TOTAL_W * 1000) / 1000)  // ≈ 1.0

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmt2(n: number) {
  if (!n) return ''
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function BookingFoyPage() {
  const router = useRouter()
  const [items, setItems]         = useState<StockItem[]>([])
  const [categoryVis, setCategoryVis] = useState<Record<string, boolean>>({})
  const [modelVis, setModelVis]       = useState<Record<string, boolean>>({})
  const [loading, setLoading]     = useState(true)
  const [saving, setSaving]       = useState(false)
  const [saveMsg, setSaveMsg]     = useState<string | null>(null)
  const [pending, setPending]     = useState<Record<number, number>>({})
  const [cameFromBooking, setCameFromBooking] = useState(false)
  const [editFoyMode, setEditFoyMode]         = useState(false)
  const [editOrderNo, setEditOrderNo]         = useState<string | null>(null)
  const [originalItems, setOriginalItems]     = useState<Record<number, number>>({})
  const foyEditedRef = useRef(false)   // ผู้ใช้แก้ยอดในหน้านี้แล้ว → จำยอดค้างอัตโนมัติ
  const [zoom, setZoom]           = useState(1)
  const [resetKey, setResetKey]           = useState(0)
  const [foyPriorities, setFoyPriorities] = useState<Record<number, PriorityLevel | null>>({})
  const [qtyPopup, setQtyPopup]           = useState<{ id: number; name: string; colorCode: string; category: string; modelName: string; stockQty: number; accent: string } | null>(null)
  const [popupVal, setPopupVal]   = useState('')
  const popupInputRef             = useRef<HTMLInputElement>(null)
  const [sourceType, setSourceType]   = useState<'โกดัง' | 'หน้าร้าน' | ''>('')
  const [vehicleType, setVehicleType] = useState<'จองรถ' | 'รอพ่วง' | 'รับเอง' | 'รถโรงงาน' | ''>('')
  const [manualTotal, setManualTotal] = useState('')
  const [branchInfo, setBranchInfo]       = useState<{ name: string; phone: string } | null>(null)
  const [isAdmin, setIsAdmin]             = useState(true)
  const [isBranchRole, setIsBranchRole]   = useState(false)
  const [branchColorGroup, setBranchColorGroup] = useState<'orange' | 'yellow' | 'red' | null>(null)

  // ตรวจว่าเปิดจาก booking2 และ/หรือ edit_foy mode
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const fromBooking = params.get('from') === 'booking'
    setCameFromBooking(fromBooking)
    const isEditFoy = params.get('edit_foy') === '1'
    const orderNo   = params.get('order_no') ?? null
    setEditOrderNo(orderNo)

    // Pre-populate ถ้ามียอดเดิมใน localStorage (ทั้ง edit mode และ new order ที่จองไปแล้วรอบหนึ่ง)
    try {
      const stored = localStorage.getItem('cf_foy_items')
      if (stored) {
        const parsed = JSON.parse(stored) as Record<string, number>
        const hasPrev = Object.values(parsed).some(v => v > 0)
        if (hasPrev) {
          const orig: Record<number, number> = {}
          for (const [k, v] of Object.entries(parsed)) orig[Number(k)] = v
          setOriginalItems(orig)
          setPending(orig)
          // ถ้าเปิดจาก booking2 และมียอดเดิม → ใช้ replace flow เสมอ
          setEditFoyMode(true)
          return
        }
      }
    } catch { /* ignore */ }
    setEditFoyMode(isEditFoy)
  }, [])

  // ดึงยอดฝอยที่กรอกค้างไว้ (ยังไม่ได้กดจอง) กลับมา — ทำหลังโหลดยอดเดิมด้านบน
  useEffect(() => {
    try {
      const raw = localStorage.getItem('cf_foy_draft')
      if (raw) {
        const d = JSON.parse(raw) as Record<string, number>
        const restored: Record<number, number> = {}
        for (const [k, v] of Object.entries(d)) if (Number(v) > 0) restored[Number(k)] = Number(v)
        setPending(restored)
        foyEditedRef.current = true
      }
    } catch { /* ignore */ }
  }, [])

  // จำยอดที่กรอกอัตโนมัติทุกครั้งที่แก้ (ไม่จองสต็อคจนกว่าจะกดจอง)
  useEffect(() => {
    if (!foyEditedRef.current) return
    try {
      localStorage.setItem('cf_foy_draft', JSON.stringify(pending))
      localStorage.setItem('cf_draft_ts', String(Date.now()))
    } catch { /* ignore */ }
  }, [pending])

  // Scale A4 portrait frame to fit narrow screens.
  // Use document.documentElement.clientWidth (layout viewport) NOT window.innerWidth —
  // on iOS Safari, window.innerWidth tracks the *visual* viewport which shrinks on
  // pinch-zoom, causing a feedback loop. clientWidth stays constant during pinch-zoom.
  useEffect(() => {
    const calc = () => setZoom(Math.min(1, document.documentElement.clientWidth / (A4_W_PX + 32)))
    calc()
    window.addEventListener('resize', calc)
    return () => window.removeEventListener('resize', calc)
  }, [])

  useEffect(() => {
    try {
      const bs = localStorage.getItem('branch_session')
      if (bs) {
        const s = JSON.parse(bs)
        if (s?.branch_name) setBranchInfo({ name: s.branch_name, phone: s.phone ?? '' })
        setIsAdmin(s?.is_admin === true)
        setIsBranchRole(!s?.is_admin && !s?.is_manager)
        // Fetch color group for pricing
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
    // Load persisted source/vehicle from localStorage (shared with booking2)
    try {
      const st = localStorage.getItem('cf_source_type')
      const vt = localStorage.getItem('cf_vehicle_type')
      if (st === 'โกดัง' || st === 'หน้าร้าน') setSourceType(st)
      if (vt) setVehicleType((vt === 'จองรถ60000' ? 'จองรถ' : vt) as 'จองรถ' | 'รอพ่วง' | 'รับเอง' | 'รถโรงงาน')
    } catch { /* ignore */ }
  }, [])

  // Persist source/vehicle to localStorage whenever they change
  useEffect(() => { if (sourceType)  try { localStorage.setItem('cf_source_type',  sourceType)  } catch { /* ignore */ } }, [sourceType])
  useEffect(() => { if (vehicleType) try { localStorage.setItem('cf_vehicle_type', vehicleType) } catch { /* ignore */ } }, [vehicleType])

  useEffect(() => {
    fetch('/api/stock')
      .then(r => r.json())
      .then((data: { items: StockItem[]; categoryVis: Record<string, boolean>; modelVis: Record<string, boolean> }) => {
        setItems(data.items)
        setCategoryVis(data.categoryVis)
        setModelVis(data.modelVis)
        setLoading(false)
      })
      .catch(() => setLoading(false))
  }, [])

  const handleQtyChange = useCallback((id: number, val: string) => {
    const qty = parseInt(val, 10) || 0
    foyEditedRef.current = true
    setPending(prev =>
      qty > 0
        ? { ...prev, [id]: qty }
        : (() => { const n = { ...prev }; delete n[id]; return n })()
    )
  }, [])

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

  // ── จอง: call stock API action='book' for each pending item ───────────────

  const handleBook = async () => {
    const entries = Object.entries(pending).filter(([, q]) => q > 0)
    // ใน edit mode อนุญาตให้จองแม้จำนวน = 0 (เพื่อยกเลิก/คืนสต็อคทั้งหมด)
    if (!entries.length && !editFoyMode) return
    setSaving(true)
    setSaveMsg(null)
    try {
      if (editFoyMode) {
        // ── Edit mode: คืนสต็อคเก่าก่อน แล้ว book ใหม่ ─────────────────────
        const oldEntries = Object.entries(originalItems).filter(([, q]) => q > 0)
        if (oldEntries.length > 0) {
          await Promise.all(
            oldEntries.map(([idStr, qty]) =>
              fetch('/api/stock', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: Number(idStr), action: 'add', qty }),
              })
            )
          )
        }
      }

      // Book รายการใหม่ (ถ้ามี)
      if (entries.length > 0) {
        await Promise.all(
          entries.map(([idStr, qty]) =>
            fetch('/api/stock', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: Number(idStr), action: 'book', qty }),
            })
          )
        )
      }

      // คำนวณยอดรวมต่อรุ่น (key = "category|model_name")
      const modelTotals: Record<string, { qty: number; amount: number }> = {}
      const itemQty: Record<number, number> = {}
      for (const [idStr, qty] of entries) {
        const item = items.find(it => it.id === Number(idStr))
        if (!item) continue
        const price = getItemPrice(item)
        const m = `${item.category}|${item.model_name}`
        if (!modelTotals[m]) modelTotals[m] = { qty: 0, amount: 0 }
        modelTotals[m].qty += qty
        modelTotals[m].amount += qty * price
        itemQty[Number(idStr)] = qty
      }

      if (editFoyMode) {
        // REPLACE: บันทึกยอดใหม่ (อาจเป็น {} ถ้าลดเป็น 0 ทั้งหมด)
        localStorage.setItem('cf_foy_result', JSON.stringify(modelTotals))
      } else {
        // รวมกับยอดเดิม (กรณีจองหลายรอบ)
        try {
          const prev = JSON.parse(localStorage.getItem('cf_foy_result') ?? '{}') as typeof modelTotals
          for (const [m, d] of Object.entries(prev)) {
            if (!modelTotals[m]) modelTotals[m] = { qty: 0, amount: 0 }
            modelTotals[m].qty += d.qty
            modelTotals[m].amount += d.amount
          }
        } catch { /* ignore */ }
        localStorage.setItem('cf_foy_result', JSON.stringify(modelTotals))
      }
      // บันทึก item-level quantities (อาจเป็น {} ถ้าลดเป็น 0)
      localStorage.setItem('cf_foy_items', JSON.stringify(itemQty))
      // บันทึก foy priorities (ใช้ key 'foy_ID' เพื่อ merge กับ catalog priorities ใน booking2)
      const fooPrioToSave: Record<string, PriorityLevel> = {}
      for (const [k, v] of Object.entries(foyPriorities)) {
        if (v) fooPrioToSave[`foy_${k}`] = v
      }
      localStorage.setItem('cf_foy_priorities', JSON.stringify(fooPrioToSave))
      // Flag: บอก booking2 ว่า foy data ชุดนี้ส่งมาจาก booking-foy จริงๆ (ไม่ใช่ค้างจาก session เก่า)
      localStorage.setItem('cf_foy_pending', '1')
      localStorage.setItem('cf_draft_ts', String(Date.now()))
      // จองแล้ว → ยอดที่กรอกค้างไม่ต้องจำแล้ว
      foyEditedRef.current = false
      localStorage.removeItem('cf_foy_draft')

      setSaveMsg(entries.length > 0 ? `จองสำเร็จ ${entries.length} รายการ` : 'ยกเลิกกระดาษฝอยสำเร็จ')
      setPending({})

      // ถ้าเปิดจาก booking2 ให้กลับไปหลัง 1 วินาที
      if (cameFromBooking) {
        const dest = editOrderNo ? `/booking2?edit=${editOrderNo}` : '/booking2'
        setTimeout(() => router.push(dest), 800)
      } else {
        setTimeout(() => setSaveMsg(null), 3000)
      }
    } catch {
      setSaveMsg('เกิดข้อผิดพลาด กรุณาลองใหม่')
      setTimeout(() => setSaveMsg(null), 3000)
    } finally {
      setSaving(false)
    }
  }

  // ── Derived ────────────────────────────────────────────────────────────────

  // ── Branch price helper ────────────────────────────────────────────────────
  // orange → warehouse_price, yellow → +9%, red → +9%+7%, null → warehouse_price

  const getItemPrice = (item: StockItem): number => {
    const wp = parseFloat(item.warehouse_price) || 0
    if (branchColorGroup === 'yellow') return Math.round(wp * 1.09 * 100) / 100
    if (branchColorGroup === 'red')    return Math.round(wp * 1.09 * 1.07 * 100) / 100
    return wp  // orange or null → warehouse_price
  }

  // Group items: category → model_name, filtered by visibility
  const catMap = new Map<string, Map<string, StockItem[]>>()
  for (const item of items.filter(it => categoryVis[it.category] !== false && modelVis[it.model_name] !== false)) {
    const cat = item.category || '2 มิล'
    if (!catMap.has(cat)) catMap.set(cat, new Map())
    const mm = catMap.get(cat)!
    if (!mm.has(item.model_name)) mm.set(item.model_name, [])
    mm.get(item.model_name)!.push(item)
  }
  const orderedCats = [
    ...CATEGORIES_ORDER.filter(c => catMap.has(c)),
    ...[...catMap.keys()].filter(c => !CATEGORIES_ORDER.includes(c)),
  ]
  const MODEL_ORDER = ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท']
  const catGroups: CatGroup[] = orderedCats.map(cat => {
    const mm = catMap.get(cat)!
    const orderedModels = [
      ...MODEL_ORDER.filter(m => mm.has(m)),
      ...[...mm.keys()].filter(m => !MODEL_ORDER.includes(m)),
    ]
    return { name: cat, models: orderedModels.map(name => ({ name, items: mm.get(name)! })) }
  })

  // Grand total (auto-calc from pending)
  let grandTotal = 0
  for (const [idStr, qty] of Object.entries(pending)) {
    const item = items.find(it => it.id === Number(idStr))
    if (item) grandTotal += getItemPrice(item) * qty
  }
  const displayTotal = manualTotal !== '' ? manualTotal : grandTotal.toFixed(2)
  const today = new Date().toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' })
  const pendingCount = Object.values(pending).filter(q => q > 0).length
  const pendingTotalQty = Object.values(pending).reduce((s, q) => s + (q > 0 ? q : 0), 0)

  // ── Model section renderer ─────────────────────────────────────────────────

  const renderModelSection = (g: ModelGroup, ci: number, mi: number, catName = '') => {
    const modelHdr = CATEGORY_MODEL_BG[catName] ?? '#9b9484'
    const rowBg    = CATEGORY_ROW_BG[catName]   ?? ''
    // ราคาบนแถบรุ่น — คำนวณตาม branchColorGroup ของสาขา
    const firstItem    = g.items[0]
    const modelPrice   = firstItem ? getItemPrice(firstItem) : 0
    const totalStock   = g.items.reduce((s, it) => s + (parseInt(it.stock_qty) || 0), 0)
    return (
    <div key={`c${ci}m${mi}`} className="mb-1.5">
      <table className="border-collapse" style={{ tableLayout: 'fixed', width: COL_W }}>
        <colgroup>
          <col style={{ width: MCOL_COLOR }} />
          <col style={{ width: MCOL_PRICE }} />
          <col style={{ width: MCOL_QTY }} />
          <col style={{ width: MCOL_TOTAL }} />
        </colgroup>
        <thead>
          {/* รุ่น header */}
          <tr style={{ backgroundColor: modelHdr, color: 'rgb(55 65 81)' }}>
            <th colSpan={3} className="border border-gray-400 px-1 py-0.5 font-bold overflow-hidden text-[10px] text-left">
              <div className="flex items-center gap-1">
                <span className="truncate">{g.name}</span>
                {totalStock > 0 && (
                  <span className="text-[8px] font-semibold text-blue-300 whitespace-nowrap shrink-0">{totalStock.toLocaleString('th-TH')}</span>
                )}
              </div>
            </th>
            <th className="border border-gray-400 px-1 py-0.5 text-right text-[10px] font-bold whitespace-nowrap">
              {modelPrice > 0 ? fmt2(modelPrice) : ''}
            </th>
          </tr>
          {/* sub-column header */}
          <tr style={{ backgroundColor: modelHdr, color: 'rgb(55 65 81)' }} className="text-[9px]">
            <th className="border border-gray-400 px-1 py-0.5 text-left font-medium">ชื่อสี</th>
            <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">ราคา</th>
            <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">จำนวน</th>
            <th className="border border-gray-400 px-1 py-0.5 text-right font-medium">รวม</th>
          </tr>
        </thead>
        <tbody>
          {g.items.map(item => {
            const price      = getItemPrice(item)
            const qty        = pending[item.id] ?? 0
            const total      = qty * price
            const hasPending = qty > 0
            return (
              <tr key={item.id} className="hover:brightness-95 transition-all">
                {/* ชื่อสี */}
                <td className={`border border-gray-300 px-1 py-px overflow-hidden ${hasPending ? 'ring-1 ring-inset ring-yellow-400' : ''}`}
                  style={rowBg ? { backgroundColor: rowBg } : { backgroundColor: '#f3f4f6' }}>
                  <div className="flex items-start justify-between gap-0.5">
                    <div className="truncate text-[9px] text-gray-500">{item.color_name || item.color_code || '–'}</div>
                    <div className="shrink-0 text-[7px] text-gray-400 leading-tight">{parseInt(item.stock_qty) || 0}</div>
                  </div>
                </td>
                {/* ราคา */}
                <td className="border border-gray-300 px-1 py-px text-right text-[9px] text-gray-500"
                  style={rowBg ? { backgroundColor: rowBg } : { backgroundColor: '#f3f4f6' }}>
                  {price > 0 ? fmt2(price) : ''}
                </td>
                {/* จำนวน */}
                <td className="border border-gray-300 p-0"
                  style={{ backgroundColor: hasPending ? '#fefce8' : (rowBg || '#ffffff') }}>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    defaultValue={qty || ''}
                    key={`qty-${item.id}-${resetKey}`}
                    readOnly
                    onFocus={() => setQtyPopup({ id: item.id, name: item.color_name || item.color_code, colorCode: item.color_code, category: catName, modelName: g.name, stockQty: parseInt(item.stock_qty) || 0, accent: CATEGORY_ROW_BG[catName] ?? '#f3f4f6' })}
                    onClick={() => setQtyPopup({ id: item.id, name: item.color_name || item.color_code, colorCode: item.color_code, category: catName, modelName: g.name, stockQty: parseInt(item.stock_qty) || 0, accent: CATEGORY_ROW_BG[catName] ?? '#f3f4f6' })}
                    className={`w-full px-1 py-px text-[9px] text-gray-900 text-right bg-transparent focus:outline-none cursor-pointer ${hasPending ? 'font-semibold' : ''}`}
                  />
                </td>
                {/* รวม */}
                <td className="border border-gray-300 px-1 py-px text-right text-[9px] text-gray-500"
                  style={rowBg ? { backgroundColor: rowBg } : { backgroundColor: '#f3f4f6' }}>
                  {total > 0 ? fmt2(total) : ''}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gray-100 print:bg-white">
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 6mm; }
          html, body { margin: 0 !important; padding: 0 !important; }
          .no-print { display: none !important; }

          .screen-zoom-wrapper {
            zoom: 1 !important;
            padding: 0 !important;
            display: block !important;
            overflow: visible !important;
          }

          /* A4 portrait: ปล่อย content ไหลตามธรรมชาติ */
          .a4-frame {
            width: 100% !important;
            height: auto !important;
            min-height: unset !important;
            padding: 0 !important;
            margin: 0 !important;
            box-shadow: none !important;
            overflow: visible !important;
          }

          .a4-content {
            zoom: 0.82 !important;
          }

          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
          .a4-frame { filter: grayscale(100%) !important; }
        }

        /*
          iOS Safari auto-zooms when focusing an input with font-size < 16px.
          CSS zoom scales layout proportionally so 16px DOM still renders correctly
          within the zoomed frame. Only applies on narrow screens (mobile).
        */
        @media screen and (max-width: 850px) {
          .a4-frame input,
          .a4-frame select,
          .a4-frame textarea {
            font-size: 16px !important;
          }
        }
      `}</style>

      {/* ── Header ────────────────────────────────────────────────────────── */}
      <header className="no-print bg-[#9b9484] text-white px-6 py-3 shadow flex items-center gap-4">
        {!isBranchRole && (
          <Link href="/stock" className="text-orange-200 hover:text-white text-sm transition-colors">
            ← สต็อคฝอย
          </Link>
        )}
        <div>
          <h1 className="text-xl font-bold">ใบจองกระดาษฝอย</h1>
          <p className="text-orange-200 text-xs mt-0.5">A4 แนวตั้ง · 3 คอลัมน์ · {catGroups.reduce((s, c) => s + c.models.length, 0)} รุ่น</p>
        </div>

        <div className="ml-auto flex items-center gap-3">
          {saveMsg && (
            <span className={`text-sm px-3 py-1 rounded-full text-white ${saveMsg.includes('สำเร็จ') ? 'bg-green-500' : 'bg-red-500'}`}>
              {saveMsg}
            </span>
          )}

          {/* ปุ่มกลับใบจองสินค้า — โชว์ตลอดเมื่อเปิดจากใบจอง · ถ้าแก้ยอดค้างไว้ จะกดจองให้อัตโนมัติก่อนกลับ */}
          {(cameFromBooking || (pendingCount === 0 && !editFoyMode)) && (
            <button
              disabled={saving}
              onClick={() => {
                if (foyEditedRef.current && (pendingCount > 0 || editFoyMode)) { handleBook(); return }
                router.push(editOrderNo ? `/booking2?edit=${editOrderNo}` : '/booking2')
              }}
              className="px-4 py-1.5 text-sm rounded font-semibold bg-white/20 hover:bg-white/30 text-white border border-white/30 transition-colors">
              ← กลับใบจองสินค้า
            </button>
          )}

          {/* ปุ่มจอง / ยกเลิก */}
          <button
            onClick={handleBook}
            disabled={saving || (pendingCount === 0 && !editFoyMode)}
            className={`px-4 py-1.5 text-sm rounded font-semibold transition-colors disabled:opacity-40 ${
              pendingCount > 0
                ? 'bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b]'
                : editFoyMode
                  ? 'bg-red-500 hover:bg-red-400 text-white'
                  : 'bg-white/20 text-white border border-white/30 cursor-not-allowed'
            }`}>
            {saving ? 'กำลังจอง...' : pendingCount > 0 ? `จอง (${pendingCount} รายการ ${pendingTotalQty} กิโล)` : editFoyMode ? '🗑️ ยกเลิกกระดาษฝอย' : 'จอง'}
          </button>

          {/* ปุ่มพิมพ์ — admin only */}
          {isAdmin && (
            <button
              onClick={() => window.print()}
              className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white transition-colors border border-white/30">
              🖨️ พิมพ์
            </button>
          )}
        </div>
      </header>

      {/* ── Main ──────────────────────────────────────────────────────────── */}
      <main>
        {/*
          CSS zoom (not transform:scale) — zoom works at layout level so borders render
          correctly at all scroll positions on iOS Safari. The feedback-loop bug that
          previously caused zoom to shrink on pinch-zoom is fixed by using
          document.documentElement.clientWidth (layout viewport, constant during pinch-zoom)
          instead of window.innerWidth (visual viewport, shrinks on pinch-zoom).
        */}
        <div
          className="screen-zoom-wrapper p-4 flex justify-center"
          style={{ zoom: zoom < 1 ? zoom : undefined }}
        >
          {loading ? (
            <div className="flex items-center justify-center h-40 text-gray-400">กำลังโหลดข้อมูล...</div>
          ) : (
            <div
              className="a4-frame bg-white shadow-xl"
              style={{ width: '210mm', minHeight: '297mm', padding: '8mm', boxSizing: 'border-box' }}
            >
              <div className="a4-content">
                {/* Title */}
                <div className="text-center text-sm font-bold text-gray-500 mb-2 tracking-wide">
                  ใบจองกระดาษฝอย
                </div>

                {/* ── Global 3-column vertical layout ── */}
                {(() => {
                  type Seg =
                    | { kind: 'cat'; name: string }
                    | { kind: 'model'; group: ModelGroup; idx: number; catName: string }

                  const segments: Seg[] = []
                  catGroups.forEach(cg => {
                    segments.push({ kind: 'cat', name: cg.name })
                    cg.models.forEach((g, mi) => {
                      segments.push({ kind: 'model', group: g, idx: mi, catName: cg.name })
                    })
                  })

                  const perCol = Math.ceil(segments.length / NUM_COLS)
                  const cols: Seg[][] = Array.from({ length: NUM_COLS }, (_, ci) =>
                    segments.slice(ci * perCol, (ci + 1) * perCol)
                  )

                  return (
                    <div className="flex" style={{ gap: COL_GAP, width: TOTAL_W }}>
                      {cols.map((segs, ci) => (
                        <div key={ci} style={{ width: COL_W, flexShrink: 0 }}>
                          {segs.map((seg, si) => {
                            if (seg.kind === 'cat') {
                              const catCls = CATEGORY_BG[seg.name] ?? 'bg-gray-700 text-white'
                              return (
                                <div key={`cat-${seg.name}`}
                                  className={`${catCls} px-2 py-0.5 text-[10px] font-bold tracking-wider rounded-sm mb-1${si > 0 ? ' mt-2' : ''}`}>
                                  กระดาษฝอย {seg.name}
                                </div>
                              )
                            }
                            return renderModelSection(seg.group, ci, seg.idx, seg.catName)
                          })}
                        </div>
                      ))}
                    </div>
                  )
                })()}

                {/* ── Info panel ── */}
                <div className="flex gap-1 mt-2" style={{ width: TOTAL_W }}>

                  {/* ผู้ส่ง / ผู้รับ */}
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

                  {/* ยอดรวม */}
                  <div
                    className="border border-gray-400 rounded p-1 bg-green-50 flex flex-col justify-center"
                    style={{ width: 130 }}
                  >
                    <div className="text-[8px] font-semibold text-gray-500">ยอดเงินรวม (฿)</div>
                    <input
                      type="number"
                      step="0.01"
                      max="999999.99"
                      value={displayTotal}
                      onChange={e => setManualTotal(e.target.value)}
                      className="w-full text-xl font-bold text-green-400 text-right bg-transparent focus:outline-none focus:ring-1 focus:ring-gray-400 rounded"
                    />
                  </div>

                  {/* วันที่ */}
                  <div
                    className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col items-center justify-center"
                    style={{ width: 84 }}
                  >
                    <div className="text-[7px] text-gray-400 leading-none">วันที่</div>
                    <div className="text-[12px] font-extrabold text-gray-500 leading-tight text-center">{today}</div>
                  </div>

                  {/* เบิกของ */}
                  <div
                    className={`border border-gray-400 rounded p-1 flex flex-col justify-center ${sourceType === '' ? 'bg-red-50' : 'bg-white'}`}
                    style={{ width: 80 }}
                  >
                    <div className="text-[7px] font-semibold text-gray-500 leading-none mb-0.5">เบิกของ</div>
                    <select
                      value={sourceType}
                      onChange={e => {
                        const val = e.target.value as 'โกดัง' | 'หน้าร้าน'
                        setSourceType(val)
                      }}
                      className={`w-full border-2 rounded font-bold text-[10px] px-0.5 bg-white focus:outline-none ${sourceType === '' ? 'border-red-400 text-red-500' : 'border-gray-400 text-gray-500'}`}
                    >
                      <option value="" disabled>— เลือก —</option>
                      <option value="โกดัง">โกดัง</option>
                      <option value="หน้าร้าน">หน้าร้าน</option>
                    </select>
                    {sourceType === '' && <div className="text-[7px] text-red-500 leading-none mt-0.5">กรุณาเลือก</div>}
                  </div>

                  {/* สาขา */}
                  <div
                    className="border border-gray-400 rounded p-1 bg-gray-50 flex flex-col justify-center overflow-hidden"
                    style={{ width: 100 }}
                  >
                    {branchInfo ? (
                      <>
                        <div className="text-[7px] text-gray-400 leading-none">สาขา/ตัวแทน</div>
                        <div className="text-[13px] font-extrabold text-gray-500 leading-tight truncate">{branchInfo.name}</div>
                        <div className="text-[8px] text-gray-500 truncate">{branchInfo.phone}</div>
                      </>
                    ) : (
                      <div className="text-[8px] text-gray-400 italic">ยังไม่ได้เข้าสู่ระบบ</div>
                    )}
                  </div>

                  {/* รถ */}
                  <div
                    className={`border border-gray-400 rounded p-1 flex flex-col justify-center ${vehicleType === '' ? 'bg-red-50' : 'bg-white'}`}
                    style={{ width: 90 }}
                  >
                    <div className="text-[7px] font-semibold text-gray-500 leading-none mb-0.5">รถ</div>
                    <select
                      value={vehicleType}
                      onChange={e => setVehicleType(e.target.value as 'จองรถ' | 'รอพ่วง' | 'รับเอง' | 'รถโรงงาน')}
                      className={`w-full border-2 rounded font-bold text-[10px] px-0.5 bg-white focus:outline-none ${vehicleType === '' ? 'border-red-400 text-red-500' : 'border-gray-400 text-gray-500'}`}
                    >
                      <option value="" disabled>— เลือก —</option>
                      <option value="จองรถ">จองรถ (เต็มคัน 25k)</option>
                      <option value="รอพ่วง">รอพ่วง</option>
                      <option value="รับเอง">รับเอง</option>
                    </select>
                    {vehicleType === '' && <div className="text-[7px] text-red-500 leading-none mt-0.5">กรุณาเลือก</div>}
                  </div>

                </div>
                {/* ── end info panel ── */}

              </div>
            </div>
          )}
        </div>
      </main>

      {/* ── Qty popup ─────────────────────────────────────────────────────── */}
      {qtyPopup && (() => {
        const entered       = parseInt(popupVal) || 0
        const stock         = qtyPopup.stockQty
        const remaining     = stock - entered
        const overStock     = entered > stock
        const exact         = !overStock && entered === stock && stock > 0
        const currentPrio   = foyPriorities[qtyPopup.id] ?? null
        const criticalCount = Object.values(foyPriorities).filter(v => v === 'critical').length
        const importantCount = Object.values(foyPriorities).filter(v => v === 'important').length
        const togglePrio = (level: PriorityLevel) => {
          const isCurrent = currentPrio === level
          if (isCurrent) {
            setFoyPriorities(prev => { const n = { ...prev }; delete n[qtyPopup.id]; return n })
          } else if (level === 'critical' && criticalCount < 5) {
            setFoyPriorities(prev => ({ ...prev, [qtyPopup.id]: 'critical' }))
          } else if (level === 'important' && importantCount < 10) {
            setFoyPriorities(prev => ({ ...prev, [qtyPopup.id]: 'important' }))
          }
        }
        return (
          <div className="fixed inset-0 bg-black/60 z-50 flex items-end justify-center sm:items-center no-print"
            onClick={() => setQtyPopup(null)}>
            <div className="rounded-t-3xl sm:rounded-3xl shadow-2xl px-5 pt-4 pb-8 sm:pb-5 w-full max-w-sm border-t-4"
              style={{ backgroundColor: qtyPopup.accent, borderColor: '#9b9484' }}
              onClick={e => e.stopPropagation()}>

              {/* Drag handle */}
              <div className="w-10 h-1 bg-gray-400/40 rounded-full mx-auto mb-3 sm:hidden" />

              {/* Product info row */}
              <div className="flex items-start justify-between mb-3 gap-3">
                <div className="min-w-0 flex-1">
                  {/* หมวด + รุ่น */}
                  <div className="flex items-center gap-1.5 mb-1 flex-wrap">
                    <span className="text-base font-extrabold px-2 py-0.5 rounded-lg"
                      style={{ backgroundColor: CATEGORY_MODEL_BG[qtyPopup.category] ?? '#9b9484', color: '#374151' }}>
                      {qtyPopup.category}
                    </span>
                    <span className="text-base font-extrabold text-gray-700">{qtyPopup.modelName}</span>
                  </div>
                  {/* รหัสสี + ชื่อสี */}
                  <div className="text-[11px] text-gray-500 font-mono leading-none mb-0.5">{qtyPopup.colorCode}</div>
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
              <div className={`text-center mt-2 text-sm font-bold h-5 ${overStock ? 'text-red-600' : exact ? 'text-orange-600' : popupVal ? 'text-green-700' : 'text-transparent'}`}>
                {popupVal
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
                  disabled={currentPrio !== 'critical' && criticalCount >= 5}
                  className={`flex-1 py-2 rounded-xl font-extrabold text-sm transition-all active:scale-95 border-2 flex flex-col items-center leading-tight ${
                    currentPrio === 'critical'
                      ? 'bg-red-600 text-white border-red-700 shadow-md ring-2 ring-red-300'
                      : criticalCount >= 5
                        ? 'bg-red-50 text-red-300 border-red-200 cursor-not-allowed'
                        : 'bg-red-500 text-white border-red-600 hover:bg-red-600 shadow-sm'
                  }`}>
                  <span>{currentPrio === 'critical' ? '✓ ต้องครบ' : 'ต้องครบ'}</span>
                  <span className="text-[10px] font-normal mt-0.5 opacity-80">
                    {currentPrio === 'critical' ? 'คลิกเพื่อยกเลิก' : criticalCount >= 5 ? 'เต็มแล้ว (5/5)' : `เหลือ ${5 - criticalCount} สิทธิ์`}
                  </span>
                </button>
                {/* Blue — เท่าที่มี */}
                <button
                  onClick={() => togglePrio('important')}
                  disabled={currentPrio !== 'important' && importantCount >= 10}
                  className={`flex-1 py-2 rounded-xl font-extrabold text-sm transition-all active:scale-95 border-2 flex flex-col items-center leading-tight ${
                    currentPrio === 'important'
                      ? 'bg-blue-600 text-white border-blue-700 shadow-md ring-2 ring-blue-300'
                      : importantCount >= 10
                        ? 'bg-blue-50 text-blue-300 border-blue-200 cursor-not-allowed'
                        : 'bg-blue-500 text-white border-blue-600 hover:bg-blue-600 shadow-sm'
                  }`}>
                  <span>{currentPrio === 'important' ? '✓ เท่าที่มี' : 'เท่าที่มี'}</span>
                  <span className="text-[10px] font-normal mt-0.5 opacity-80">
                    {currentPrio === 'important' ? 'คลิกเพื่อยกเลิก' : importantCount >= 10 ? 'เต็มแล้ว (10/10)' : `เหลือ ${10 - importantCount} สิทธิ์`}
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
    </div>
  )
}
