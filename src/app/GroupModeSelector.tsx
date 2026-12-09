import { useId } from 'react'
import type { Group } from '../domain/entities'
import './group-mode-selector.css'

interface GroupModeSelectorProps {
  label: string
  groups: readonly Group[]
  selectedId: string
  onSelect: (id: string) => void
}

export function GroupModeSelector({ label, groups, selectedId, onSelect }: GroupModeSelectorProps) {
  const name = useId()
  if (!groups.length) return null

  const options = [
    { id: '', title: 'Grupo habitual', subtitle: 'Cafés y viernes' },
    ...groups.map((group) => ({ id: group.id, title: group.name, subtitle: 'Compras y consumos' })),
  ]

  return <fieldset className="group-mode-selector">
    <legend className="group-mode-hidden">{label}</legend>
    {options.map(({ id, title, subtitle }) => <label key={id} className="group-mode-option">
      <input className="group-mode-hidden" type="radio" name={name} value={id}
        checked={selectedId === id} onChange={() => onSelect(id)} />
      <span className="group-mode-card">
        <span className="group-mode-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            {id
              ? <path d="m3 10 9-7 9 7M5 9v11h14V9M10 20v-6h4v6" />
              : <path d="M4 10h13v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-3Zm13 1h2a2 2 0 0 1 0 4h-2M3 21h16M8 7V4m4 3V3" />}
          </svg>
        </span>
        <span className="group-mode-copy"><strong>{title}</strong><small>{subtitle}</small></span>
      </span>
    </label>)}
  </fieldset>
}
