import { useState } from 'react'
import type { BodeguicaInformationState } from '../../domain/bodeguica'
import { BodeguicaConsumptionRecord } from './BodeguicaConsumptionRecord'
import { BodeguicaConsumptionShare, type ConsumptionShareProps } from './BodeguicaConsumptionShare'

type Props = Pick<BodeguicaInformationState, 'consumptions' | 'purchases' | 'people'> & {
  groupName: string
  allConsumptions?: BodeguicaInformationState['consumptions']
  loadComplete?: ConsumptionShareProps['loadComplete']
  refresh?: () => Promise<BodeguicaInformationState>
}

export function BodeguicaConsumptionHistory({ consumptions, allConsumptions = consumptions, purchases, people, groupName, loadComplete, refresh }: Props) {
  const [limit, setLimit] = useState(20)
  const active = consumptions.filter((item) => !item.cancelled)
  const purchaseNames = new Map(purchases.map(({ id, concept }) => [id, concept]))
  const personNames = new Map(people.map(({ id, name }) => [id, name]))
  if (!active.length) return <p>No hay consumos en las fechas seleccionadas.</p>

  return <>
    <ul className="bodeguica-records bodeguica-history">
      {active.slice(0, limit).map((item) => <BodeguicaConsumptionRecord key={item.id} item={item}
        purchaseNames={purchaseNames} personNames={personNames}>
        <BodeguicaConsumptionShare item={item} groupName={groupName} purchaseNames={purchaseNames}
          personNames={personNames} allConsumptions={allConsumptions} loadComplete={loadComplete} refresh={refresh} />
      </BodeguicaConsumptionRecord>)}
    </ul>
    {limit < active.length && <button type="button" className="bodeguica-secondary-button" onClick={() => setLimit((value) => value + 20)}>
      Ver más ({active.length - limit} restantes)
    </button>}
  </>
}
