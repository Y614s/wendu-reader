import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../../src/db'
import { addHighlight, addNote, deleteAnchorIfUnused, removeHighlightAndNotes, removeHighlightsForUndo, restoreRemoved, saveAnchor, setHighlightColor } from '../../src/anchor/store'
import { hitTest, tappedTarget, type PaintItem } from '../../src/highlight'

const doc = { id: 'd', title: 't', source: '', hash: 'h', importedAt: 0, lastReadAt: 0, readingPosition: null }

beforeEach(async () => {
  await Promise.all([db.anchors.clear(), db.highlights.clear(), db.notes.clear(), db.conversations.clear()])
})

describe('划线颜色', () => {
  it('默认黄色，可以指定颜色', async () => {
    const a = await saveAnchor(doc, '红黑树', 0, 3)
    expect((await addHighlight(a.id)).color).toBe('yellow')
    expect((await addHighlight(a.id, 'red')).color).toBe('red')
  })

  it('改颜色只改划线；只有批注的锚点补一条划线', async () => {
    const a = await saveAnchor(doc, '红黑树', 0, 3)
    await addHighlight(a.id)
    await setHighlightColor(a.id, 'blue')
    expect((await db.highlights.toArray()).map((h) => h.color)).toEqual(['blue'])

    const b = await saveAnchor(doc, '红黑树', 0, 2)
    await addNote(b.id, '批注', 'annotation')
    await setHighlightColor(b.id, 'green')
    expect(await db.highlights.where('anchorId').equals(b.id).count()).toBe(1)
    expect((await db.notes.toArray()).map((n) => n.text)).toEqual(['批注'])
  })
})

describe('删除划线与清理锚点', () => {
  it('删除划线时一起删掉批注和笔记，锚点空了也删掉', async () => {
    const a = await saveAnchor(doc, '红黑树是一种自平衡的二叉查找树。', 0, 3)
    await addHighlight(a.id)
    await addNote(a.id, '批注', 'annotation')
    await addNote(a.id, 'AI 摘录', 'ai')
    await removeHighlightAndNotes(a.id)
    expect(await db.highlights.count()).toBe(0)
    expect(await db.notes.count()).toBe(0)
    expect(await db.anchors.get(a.id)).toBeUndefined()
  })

  it('锚点上还有对话时保留锚点', async () => {
    const a = await saveAnchor(doc, '红黑树', 0, 3)
    await addHighlight(a.id)
    await db.conversations.add({
      id: 'c',
      docId: 'd',
      anchorId: a.id,
      kind: 'sidebar',
      status: 'done',
      messages: [],
      provider: '',
      model: '',
      createdAt: 0,
    })
    await removeHighlightAndNotes(a.id)
    expect(await db.anchors.get(a.id)).toBeDefined()
  })

  it('点了侧栏问却没提问：锚点没有任何内容，可以清掉；有划线的不清', async () => {
    const empty = await saveAnchor(doc, '红黑树', 0, 3)
    const used = await saveAnchor(doc, '红黑树', 0, 2)
    await addHighlight(used.id)
    expect(await deleteAnchorIfUnused(empty.id)).toBe(true)
    expect(await deleteAnchorIfUnused(used.id)).toBe(false)
    expect(await db.anchors.get(used.id)).toBeDefined()
  })
})

describe('撤销删除划线', () => {
  it('撤销后划线、批注和锚点都恢复，位置和颜色不变', async () => {
    const a = await saveAnchor(doc, '红黑树是一种自平衡的二叉查找树。', 3, 8)
    await addHighlight(a.id, 'red')
    await addNote(a.id, '批注', 'annotation')
    const removed = await removeHighlightsForUndo([a.id])
    expect(await db.anchors.get(a.id)).toBeUndefined()
    expect(await db.notes.count()).toBe(0)

    await restoreRemoved(removed)
    expect(await db.anchors.get(a.id)).toEqual(a)
    expect((await db.highlights.toArray()).map((h) => h.color)).toEqual(['red'])
    expect((await db.notes.toArray()).map((n) => n.text)).toEqual(['批注'])
  })

  it('重叠时只删最短的一处，外层划线和批注还在，撤销后各恢复', async () => {
    const outer = await saveAnchor(doc, '外层整段原文', 0, 6)
    const inner = await saveAnchor(doc, '内层', 2, 4)
    await addHighlight(outer.id, 'yellow')
    await addHighlight(inner.id, 'blue')
    await addNote(outer.id, '外层批注', 'annotation')
    await addNote(inner.id, '内层批注', 'annotation')
    const items: PaintItem[] = [
      { anchorId: outer.id, start: 0, end: 6, kind: 'highlight' },
      { anchorId: inner.id, start: 2, end: 4, kind: 'highlight' },
    ]
    const id = tappedTarget(hitTest(items, 3))?.highlightId
    expect(id).toBe(inner.id)
    const removed = await removeHighlightsForUndo(id ? [id] : [])
    expect(await db.highlights.where('anchorId').equals(outer.id).count()).toBe(1)
    expect((await db.notes.where('anchorId').equals(outer.id).toArray())[0]?.text).toBe('外层批注')
    expect(await db.notes.where('anchorId').equals(inner.id).count()).toBe(0)
    await restoreRemoved(removed)
    expect(await db.highlights.count()).toBe(2)
    expect(await db.notes.count()).toBe(2)
  })

  it('改色只改当前选中的锚点，相邻交界也不会带上另一段', async () => {
    const left = await saveAnchor(doc, '左段', 0, 4)
    const right = await saveAnchor(doc, '右段', 4, 8)
    await addHighlight(left.id, 'yellow')
    await addHighlight(right.id, 'yellow')
    const items: PaintItem[] = [
      { anchorId: left.id, start: 0, end: 4, kind: 'highlight' },
      { anchorId: right.id, start: 4, end: 8, kind: 'highlight' },
    ]
    const id = tappedTarget(hitTest(items, 4))?.highlightId
    expect(id).toBe(right.id)
    await setHighlightColor(id!, 'red')
    expect((await db.highlights.where('anchorId').equals(left.id).toArray())[0].color).toBe('yellow')
    expect((await db.highlights.where('anchorId').equals(right.id).toArray())[0].color).toBe('red')
  })

  it('锚点上还有对话时也能撤销', async () => {
    const a = await saveAnchor(doc, '红黑树', 0, 3)
    await addHighlight(a.id)
    await db.conversations.add({ id: 'c', docId: 'd', anchorId: a.id, kind: 'sidebar', status: 'done', messages: [], provider: '', model: '', createdAt: 0 })
    await restoreRemoved(await removeHighlightsForUndo([a.id]))
    expect(await db.highlights.count()).toBe(1)
    expect(await db.anchors.get(a.id)).toEqual(a)
  })
})
