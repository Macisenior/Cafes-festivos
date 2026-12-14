export function BodeguicaPurchaseFields({ date, concept = '', amount = '' }: { date: string; concept?: string; amount?: string }) {
  return <>
    <label>Fecha<input name="date" type="date" defaultValue={date} required /></label>
    <label>Concepto<input name="concept" defaultValue={concept} required /></label>
    <label>Importe (€)<input name="amount" inputMode="decimal" defaultValue={amount} placeholder="0,00" required /></label>
  </>
}
