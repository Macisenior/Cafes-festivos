import { useState, type FormEvent } from 'react'
import type { BodeguicaPersonCandidate, BodeguicaPersonRequest } from '../../domain/bodeguica-administration'
import type { Person } from '../../domain/entities'

type Editor = { kind: 'new'; id: string } | { kind: 'existing' } | { kind: 'edit'; person: Person }
type StatusChange = { person: Person; activate: boolean }

interface PeopleProps {
  people: readonly Person[]
  busy: boolean
  onListCandidates: () => Promise<readonly BodeguicaPersonCandidate[]>
  onSave: (request: BodeguicaPersonRequest) => Promise<boolean>
}

const candidateKey = (person: BodeguicaPersonCandidate) => JSON.stringify([person.sourceGroupId, person.personId])
const searchText = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es')

function ContactForm({ id, person, busy, onCancel, onSave }: {
  id: string
  person?: Person
  busy: boolean
  onCancel: () => void
  onSave: PeopleProps['onSave']
}) {
  const [name, setName] = useState(person?.name ?? '')
  const [phone, setPhone] = useState(person?.phone ?? '')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) return
    void onSave({ action: person ? 'editPerson' : 'createPerson', input: { personId: id, name, phone } })
  }
  return <form className="bodeguica-admin-form" onSubmit={submit}>
    <h4>{person ? 'Editar datos' : 'Alta de participante'}</h4>
    <div className="bodeguica-admin-fields">
      <label>Nombre<input autoComplete="off" disabled={busy} value={name} onChange={(event) => setName(event.target.value)} required /></label>
      <label>Teléfono (opcional)<input type="tel" autoComplete="off" disabled={busy} value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
    </div>
    <div className="bodeguica-admin-actions">
      <button type="submit" className="bodeguica-admin-primary" disabled={busy || !name.trim()}>{person ? 'Guardar datos' : 'Dar de alta'}</button>
      <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={onCancel}>Cancelar</button>
    </div>
  </form>
}

export function BodeguicaPeople({ people, busy, onListCandidates, onSave }: PeopleProps) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const [pending, setPending] = useState<StatusChange | null>(null)
  const [candidates, setCandidates] = useState<readonly BodeguicaPersonCandidate[]>([])
  const [search, setSearch] = useState('')
  const [choice, setChoice] = useState('')
  const activeCount = people.filter((person) => person.isActive).length
  const memberIds = new Set(people.map(({ id }) => id))
  const matches = candidates.filter((person) => !memberIds.has(person.personId) &&
    searchText(person.name + ' ' + person.sourceGroupName).includes(searchText(search.trim())))
  const selected = matches.find((person) => candidateKey(person) === choice)
  const ordered = [...people].sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name, 'es'))

  function open(next: Editor) {
    setPending(null)
    setEditor(next)
  }
  async function showExisting() {
    open({ kind: 'existing' })
    setCandidates([])
    setSearch('')
    setChoice('')
    setCandidates(await onListCandidates())
  }
  async function save(request: BodeguicaPersonRequest) {
    const saved = await onSave(request)
    if (saved) {
      setEditor(null)
      setPending(null)
    }
    return saved
  }
  function statusChange(person: Person) {
    setEditor(null)
    setPending({ person, activate: !person.isActive })
  }

  return <section className="bodeguica-panel bodeguica-admin-panel" aria-labelledby="bodeguica-people-title">
    <div className="bodeguica-panel-heading">
      <div>
        <h3 id="bodeguica-people-title">Personas</h3>
        <p>{activeCount} en activo · {people.length - activeCount} de baja</p>
      </div>
      <div className="bodeguica-admin-actions">
        <button type="button" className="bodeguica-admin-primary" disabled={busy} onClick={() => open({ kind: 'new', id: crypto.randomUUID() })}>Nueva persona</button>
        <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => void showExisting()}>Añadir existente</button>
      </div>
    </div>
    {editor?.kind === 'new' && <ContactForm key={editor.id} id={editor.id} busy={busy} onSave={save} onCancel={() => setEditor(null)} />}
    {editor?.kind === 'existing' && <form className="bodeguica-admin-form" onSubmit={(event) => {
      event.preventDefault()
      if (selected) void save({ action: 'addExistingPerson', input: { sourceGroupId: selected.sourceGroupId, personId: selected.personId } })
    }}>
      <h4>Añadir una persona de un grupo clásico</h4>
      <p>Se copian su nombre y teléfono. Su cuenta en Bodeguica empieza a cero.</p>
      <div className="bodeguica-admin-fields">
        <label>Buscar por nombre o grupo<input type="search" value={search} disabled={busy} onChange={(event) => { setSearch(event.target.value); setChoice('') }} /></label>
        <label>Persona<select value={choice} disabled={busy || !matches.length} onChange={(event) => setChoice(event.target.value)}>
          <option value="">{busy ? 'Cargando…' : matches.length ? 'Selecciona una persona' : 'Sin coincidencias'}</option>
          {matches.map((person) => <option key={candidateKey(person)} value={candidateKey(person)}>{person.name} · {person.sourceGroupName}</option>)}
        </select></label>
      </div>
      <div className="bodeguica-admin-actions">
        <button type="submit" className="bodeguica-admin-primary" disabled={busy || !selected}>Añadir a Bodeguica</button>
        <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => setEditor(null)}>Cancelar</button>
      </div>
    </form>}
    {!people.length && <p>No hay participantes todavía.</p>}
    <ul className="bodeguica-records bodeguica-admin-people">
      {ordered.map((person) => <li key={person.id}>
        <div className="bodeguica-admin-person">
          <div className="bodeguica-admin-identity">
            <strong>{person.name}</strong>
            <span>{person.isActive ? 'En activo' : 'De baja'}{person.phone && ' · ' + person.phone}</span>
          </div>
          <div className="bodeguica-admin-actions">
            <button type="button" className="bodeguica-secondary-button" disabled={busy} aria-label={'Editar a ' + person.name}
              onClick={() => open({ kind: 'edit', person })}>Editar</button>
            <button type="button" className="bodeguica-secondary-button" disabled={busy} aria-label={(person.isActive ? 'Desactivar a ' : 'Reactivar a ') + person.name}
              onClick={() => statusChange(person)}>{person.isActive ? 'Desactivar' : 'Reactivar'}</button>
          </div>
        </div>
        {editor?.kind === 'edit' && editor.person.id === person.id && <ContactForm key={person.id} id={person.id}
          person={editor.person} busy={busy} onSave={save} onCancel={() => setEditor(null)} />}
        {pending?.person.id === person.id && <div className="bodeguica-admin-form">
          <p>{pending.activate ? 'Volverá a estar disponible para nuevas operaciones.' : 'Dejará de aparecer en nuevas operaciones. Su saldo y su historial se conservan.'}</p>
          <div className="bodeguica-admin-actions">
            <button type="button" className="bodeguica-admin-primary" disabled={busy}
              onClick={() => void save({ action: pending.activate ? 'reactivatePerson' : 'deactivatePerson', input: { personId: person.id } })}>
              {pending.activate ? 'Confirmar reactivación' : 'Confirmar baja'}
            </button>
            <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => setPending(null)}>Cancelar</button>
          </div>
        </div>}
      </li>)}
    </ul>
  </section>
}
