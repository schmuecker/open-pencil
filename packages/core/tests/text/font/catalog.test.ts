import { expect, test } from 'bun:test'

import { FamilyFaceCatalog } from '#core/text/font/catalog'

test('known faces are worked out once, and again after their sources change', () => {
  let reads = 0
  const catalog = new FamilyFaceCatalog({
    localFonts: () => null,
    ownLocalFaces: () => null,
    webFaces: () => Promise.resolve([]),
    bundledStyles: () => {
      reads++
      return ['Regular', 'Bold']
    }
  })

  const first = catalog.facesSync('Inter')
  expect(first?.map(({ style }) => style)).toEqual(['Regular', 'Bold'])
  expect(catalog.facesSync('Inter')).toBe(first)
  expect(reads).toBe(1)

  catalog.setHostCatalog([
    { family: 'Inter', faces: [{ weight: 400, italic: false, style: 'Book' }] }
  ])
  expect(catalog.facesSync('Inter')?.map(({ style }) => style)).toEqual(['Book'])
})
