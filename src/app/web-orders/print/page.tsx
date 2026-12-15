'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'

// ใบแพ็คของ: แยกตามกลุ่มค่าส่ง เพราะแต่ละกลุ่มแพ็คแยกกล่อง (ไม่มีราคา เพื่อแนบไปกับพัสดุได้)
type Item = { title: string; qty: number; unit: string; ship_group: string }
type Order = { order_no: string; name: string; phone: string; address: string; note: string | null; created_at: string; items: Item[] }

const GROUP_LABEL: Record<string, string> = {
  'ทั่วไป': 'กล่อง ซอง เทป และสินค้าทั่วไป', 'บับเบิล': 'บับเบิล', 'โฟม 2 มิล': 'โฟม 2 มิล', 'แอร์แบ็ค': 'แอร์แบ็ค',
  'ฟิล์มยืด': 'ฟิล์มยืด', 'ฝอยโล': 'กระดาษฝอย แพ็คโล', 'ฝอย30g': 'กระดาษฝอย ห่อเล็ก 30g',
}

function PrintView() {
  const id = useSearchParams().get('id')
  const [o, setO] = useState<Order | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    fetch(`/api/web-orders?id=${id}`).then(async r => {
      if (r.status === 401) return setErr('กรุณาเข้าสู่ระบบผู้ดูแลที่หน้า "ออเดอร์เว็บ" ก่อน')
      const d = await r.json(); if (!d.orders?.[0]) return setErr('ไม่พบออเดอร์')
      setO(d.orders[0]); setTimeout(() => window.print(), 400)
    })
  }, [id])
  if (err) return <p className="p-6">{err}</p>
  if (!o) return <p className="p-6">กำลังโหลด...</p>
  const groups = [...new Set(o.items.map(i => i.ship_group))]
  return (
    <div className="bg-white text-black">
      {groups.map((g, gi) => (
        <section key={g} className="p-6 text-[15px]" style={{ pageBreakAfter: gi < groups.length - 1 ? 'always' : 'auto' }}>
          <div className="flex justify-between items-start border-b-2 border-black pb-2">
            <div>
              <div className="text-xl font-bold">ใบแพ็คของ {o.order_no}</div>
              <div>กล่องที่ {gi + 1}/{groups.length}: <b>{GROUP_LABEL[g] ?? g}</b></div>
            </div>
            <div className="text-right text-sm">CFpack · โกดังพุทธมณฑลสาย 4<br />สั่งเมื่อ {new Date(o.created_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })}</div>
          </div>
          <div className="py-3 border-b">
            <div className="font-bold">ผู้รับ: {o.name} · {o.phone}</div>
            <div className="whitespace-pre-wrap">{o.address}</div>
            {o.note && <div className="mt-1">หมายเหตุ: {o.note}</div>}
          </div>
          <table className="w-full mt-3">
            <thead><tr className="border-b text-left"><th className="py-1 w-8">✓</th><th>รายการ</th><th className="text-right">จำนวน</th></tr></thead>
            <tbody>
              {o.items.filter(i => i.ship_group === g).map((i, k) => (
                <tr key={k} className="border-b"><td className="py-2">☐</td><td>{i.title}</td><td className="text-right">{i.qty} {i.unit}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="mt-6 text-sm">ผู้แพ็ค ....................................  ผู้ตรวจ ....................................</div>
        </section>
      ))}
      <button onClick={() => window.print()} className="print:hidden m-6 px-4 py-2 rounded bg-gray-800 text-white">🖨️ พิมพ์อีกครั้ง</button>
    </div>
  )
}

export default function PrintPage() {
  return <Suspense fallback={<p className="p-6">กำลังโหลด...</p>}><PrintView /></Suspense>
}
