import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createUpdateSession, previewLoadedFile } from '../../src/anchor/update'
import { WenduDB, type DocumentRecord } from '../../src/db'
import { hashText } from '../../src/db/documents'

let n = 0
let db: WenduDB

const a0 = '# 甲\n\n甲初版里的结论。\n'
const a1 = '# 甲二\n\n甲第二版里的结论。\n'
const b0 = '# 乙\n\n乙初版里的结论。\n'
const newer = '# 甲新\n\n已经写进去的新结论。\n'

async function addDoc(id: string, title: string, source: string): Promise<DocumentRecord> {
  const doc: DocumentRecord = { id, title, source, hash: await hashText(source), importedAt: 1, lastReadAt: 1, readingPosition: null }
  await db.documents.add(doc)
  return doc
}

async function addNote(id: string, doc: DocumentRecord, text: string) {
  await db.anchors.add({ id: `a-${id}`, docId: doc.id, docHash: doc.hash, quote: '结论', prefix: '', suffix: '', start: 0, end: 2 })
  await db.notes.add({ id, anchorId: `a-${id}`, source: 'annotation', text, createdAt: 1, updatedAt: 1 })
}

afterEach(async () => {
  await db.delete()
})

describe('文档更新不会写错篇', () => {
  it('文件还在读时改选另一篇，迟到的预览不能写入', async () => {
    db = new WenduDB(`upd-${++n}`)
    const A = await addDoc('A', '甲', a0)
    const B = await addDoc('B', '乙', b0)
    await addNote('na', A, '甲的批注')
    await addNote('nb', B, '乙的批注')
    const session = createUpdateSession()
    session.begin(A)
    const ticket = session.capture()!
    let release!: (text: string) => void
    const pending = previewLoadedFile(session, db, ticket, () => new Promise((resolve) => {
      release = (text) => resolve({ text, name: 'a.md' })
    }))
    session.begin(B)
    release(a1)
    expect(await pending).toBe('stale')
    expect(session.plan).toBeNull()
    expect(await session.confirm(db)).toBe('stale')
    expect((await db.documents.get('A'))!.source).toBe(a0)
    expect((await db.documents.get('A'))!.title).toBe('甲')
    expect((await db.documents.get('B'))!.source).toBe(b0)
    expect((await db.documents.get('B'))!.title).toBe('乙')
    expect((await db.notes.get('na'))!.text).toBe('甲的批注')
    expect((await db.notes.get('nb'))!.text).toBe('乙的批注')
  })

  it('预览还在计算时改选或取消，结果被丢掉', async () => {
    db = new WenduDB(`upd-${++n}`)
    const A = await addDoc('A', '甲', a0)
    const B = await addDoc('B', '乙', b0)
    const session = createUpdateSession()
    session.begin(A)
    const ticket = session.capture()!
    const pending = session.preview(db, a1, 'pasted.md', ticket)
    session.begin(B)
    expect(await pending).toBe('stale')
    expect(session.doc?.id).toBe('B')
    expect(session.plan).toBeNull()

    session.begin(A)
    const again = session.capture()!
    const cancelled = session.preview(db, a1, 'pasted.md', again)
    session.cancel()
    expect(await cancelled).toBe('stale')
    expect(session.doc).toBeNull()
    expect((await db.documents.get('A'))!.source).toBe(a0)
    expect((await db.documents.get('B'))!.source).toBe(b0)
  })

  it('预览之后原文已经变过，旧的确认不能覆盖新版', async () => {
    db = new WenduDB(`upd-${++n}`)
    const A = await addDoc('A', '甲', a0)
    const B = await addDoc('B', '乙', b0)
    await addNote('na', A, '甲的批注')
    await addNote('nb', B, '乙的批注')
    const session = createUpdateSession()
    session.begin(A)
    expect(await session.preview(db, a1, 'a.md', session.capture()!)).toBe('ready')
    const nextHash = await hashText(newer)
    await db.documents.update('A', { source: newer, hash: nextHash, title: '甲新' })
    await expect(session.confirm(db)).rejects.toThrow(/没有写入/)
    expect((await db.documents.get('A'))!.source).toBe(newer)
    expect((await db.documents.get('A'))!.title).toBe('甲新')
    expect((await db.documents.get('B'))!.source).toBe(b0)
    expect((await db.notes.get('na'))!.text).toBe('甲的批注')
    expect((await db.notes.get('nb'))!.text).toBe('乙的批注')
    expect((await db.anchors.get('a-na'))!.docHash).toBe(A.hash)
  })

  it('票据还对得上时，只更新这一篇', async () => {
    db = new WenduDB(`upd-${++n}`)
    const A = await addDoc('A', '甲', a0)
    const B = await addDoc('B', '乙', b0)
    await addNote('na', A, '甲的批注')
    await addNote('nb', B, '乙的批注')
    const session = createUpdateSession()
    session.begin(A)
    expect(await session.preview(db, a1, 'a.md', session.capture()!)).toBe('ready')
    expect(await session.confirm(db)).toBe('applied')
    expect((await db.documents.get('A'))!.source).toBe(a1)
    expect((await db.documents.get('A'))!.title).toBe('甲二')
    expect((await db.documents.get(B.id))!.source).toBe(b0)
    expect((await db.notes.get('na'))!.text).toBe('甲的批注')
    expect((await db.notes.get('nb'))!.text).toBe('乙的批注')
  })
})
