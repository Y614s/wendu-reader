import type { DocumentRecord, WenduDB } from '../db'
import { isLikelyMarkdown, isTooLarge } from '../platform/incoming'
import { applyMigration, planMigration, type MigrationPlan } from './migrate'

// 书架上「更新为新版本」的一次操作。选文件或点「检查」时记下文档 id、当时的哈希和操作编号。
// 切换或取消会使编号失效，迟到的读取和预览都丢掉。确认时再在写入事务里核对哈希。

export interface UpdateTicket {
  token: number
  docId: string
  docHash: string
}

export type PreviewResult = 'ready' | 'unchanged' | 'too-large' | 'not-markdown'

export interface UpdateSession {
  readonly doc: DocumentRecord | null
  readonly plan: MigrationPlan | null
  begin(doc: DocumentRecord): UpdateTicket
  cancel(): void
  /** 选择文件或开始粘贴检查的那一刻 */
  capture(): UpdateTicket | null
  isCurrent(ticket: UpdateTicket | null): boolean
  preview(db: WenduDB, text: string, name: string, ticket: UpdateTicket): Promise<PreviewResult | 'stale'>
  confirm(db: WenduDB): Promise<'applied' | 'stale'>
}

export function createUpdateSession(): UpdateSession {
  let seq = 0
  let ticket: UpdateTicket | null = null
  let doc: DocumentRecord | null = null
  let plan: MigrationPlan | null = null

  function isCurrent(t: UpdateTicket | null): boolean {
    return !!t && !!ticket && t.token === ticket.token && t.docId === ticket.docId && t.docHash === ticket.docHash
  }

  return {
    get doc() {
      return doc
    },
    get plan() {
      return plan
    },

    begin(next) {
      seq += 1
      doc = next
      plan = null
      ticket = { token: seq, docId: next.id, docHash: next.hash }
      return ticket
    },

    cancel() {
      seq += 1
      doc = null
      plan = null
      ticket = null
    },

    capture() {
      return ticket ? { ...ticket } : null
    },

    isCurrent,

    async preview(db, text, name, t) {
      if (!isCurrent(t) || !doc || doc.id !== t.docId) return 'stale'
      const target = doc
      if (isTooLarge(text.length)) return 'too-large'
      if (!isLikelyMarkdown(name, text)) return 'not-markdown'
      const next = await planMigration(db, target, text)
      if (!isCurrent(t)) return 'stale'
      if (next.unchanged) {
        plan = null
        return 'unchanged'
      }
      plan = next
      return 'ready'
    },

    async confirm(db) {
      const t = ticket
      const current = doc
      const ready = plan
      if (!t || !current || !ready || current.id !== t.docId) return 'stale'
      await applyMigration(db, current, ready, t.docHash)
      return 'applied'
    },
  }
}

/** 文件选择之后还要等读取。读取返回时操作已经换过，就不再计算预览。 */
export async function previewLoadedFile(
  session: UpdateSession,
  db: WenduDB,
  ticket: UpdateTicket,
  load: () => Promise<{ text: string; name: string }>,
): Promise<PreviewResult | 'stale'> {
  const file = await load()
  if (!session.isCurrent(ticket)) return 'stale'
  return session.preview(db, file.text, file.name, ticket)
}
