import { HttpsError } from 'firebase-functions/v2/https'
import type { DocumentReference, Transaction } from 'firebase-admin/firestore'
import type { BodeguicaPersonCandidate, BodeguicaPersonRequest } from '../../src/domain/bodeguica-administration'
import type { Group, Person } from '../../src/domain/entities'
import { isClassicGroup } from '../../src/domain/groups'
import { createPerson, deactivatePerson, editPerson, reactivatePerson } from '../../src/domain/persons'
import { id, invalid, record, text } from './bodeguica-validation'

export async function listPersonCandidates(transaction: Transaction, group: DocumentReference): Promise<BodeguicaPersonCandidate[]> {
  const [catalog, members] = await Promise.all([
    transaction.get(group.parent),
    transaction.get(group.collection('personas')),
  ])
  const memberIds = new Set(members.docs.map((member) => member.id))
  const classicGroups = catalog.docs.filter((entry) => isClassicGroup(entry.data() as Group))
  const candidates = await Promise.all(classicGroups.map(async (source) => {
    const people = await transaction.get(source.ref.collection('personas'))
    return people.docs.flatMap((entry) => {
      const person = entry.data() as Person
      if (memberIds.has(entry.id) || person.id !== entry.id || person.groupId !== source.id || !person.name?.trim()) return []
      return [{ sourceGroupId: source.id, sourceGroupName: (source.data() as Group).name, personId: entry.id, name: person.name }]
    })
  }))
  return candidates.flat().sort((a, b) => a.name.localeCompare(b.name, 'es') || a.sourceGroupName.localeCompare(b.sourceGroupName, 'es'))
}

function contact(input: Record<string, unknown>) {
  if (typeof input.phone !== 'string') invalid('El teléfono no es válido.')
  return { name: text(input.name, 'El nombre'), phone: input.phone }
}

export async function manageBodeguicaPerson(
  transaction: Transaction, group: DocumentReference, action: BodeguicaPersonRequest['action'], value: unknown,
): Promise<Person> {
  const input = record(value)
  const personId = id(input.personId, 'La persona')
  const target = group.collection('personas').doc(personId)
  const existing = (await transaction.get(target)).data() as Person | undefined
  if (action === 'createPerson' || action === 'addExistingPerson') {
    if (existing) throw new HttpsError('already-exists', 'La persona ya está en Bodeguica. Si está de baja, puedes reactivarla.')
    let details
    if (action === 'createPerson') {
      details = contact(input)
    } else {
      const sourceId = id(input.sourceGroupId, 'El grupo de origen')
      const source = group.parent.doc(sourceId)
      const metadata = (await transaction.get(source)).data() as Group | undefined
      if (!metadata || !isClassicGroup(metadata)) invalid('El grupo de origen debe ser un grupo clásico.')
      const original = (await transaction.get(source.collection('personas').doc(personId))).data() as Person | undefined
      if (!original || original.id !== personId || original.groupId !== sourceId) {
        throw new HttpsError('not-found', 'La persona ya no está disponible en el grupo de origen.')
      }
      details = contact({ name: original.name, phone: original.phone ?? '' })
    }
    const person = createPerson([], { id: personId, groupId: group.id, ...details })
    transaction.create(target, person)
    return person
  }

  if (!existing || existing.id !== personId || existing.groupId !== group.id) {
    throw new HttpsError('not-found', 'La persona no pertenece a esta Bodeguica.')
  }
  if (action === 'editPerson') {
    const person = editPerson([existing], group.id, { id: personId, ...contact(input) })
    transaction.update(target, { name: person.name, phone: person.phone })
    return person
  }
  const active = action === 'reactivatePerson'
  if (existing.isActive === active) return existing
  const person = active ? reactivatePerson([existing], group.id, personId) : deactivatePerson([existing], group.id, personId)
  transaction.update(target, { isActive: person.isActive })
  return person
}
