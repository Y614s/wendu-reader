import { afterEach, describe, expect, it, vi } from 'vitest'
import { redactMermaidImages, renderMermaidBlocks } from '../../src/reader/mermaid'
import { renderMarkdown } from '../../src/reader/markdown'
import { loadRemoteImage } from '../../src/reader/remoteImage'

const SOURCE = `\`\`\`mermaid
flowchart LR
  A@{ img: "https://images.example.test/a.png", label: "甲", h: 48, w: 48 }
  B@{ img: "https://images.example.test/b.png", label: "乙", h: 48, w: 48 }
  A --> B
\`\`\`

\`\`\`mermaid
flowchart LR
  S[开始] --> E[结束]
\`\`\`
`

function watchImageSrc() {
  const urls: string[] = []
  const proto = HTMLImageElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, 'src')
  if (!desc?.set || !desc.get) throw new Error('这个环境读不到 img.src')
  Object.defineProperty(proto, 'src', {
    configurable: true,
    get() {
      return desc.get!.call(this)
    },
    set(value: string) {
      urls.push(String(value))
      desc.set!.call(this, value)
    },
  })
  return {
    remote: () => urls.filter((url) => url.includes('images.example.test')),
    restore() {
      Object.defineProperty(proto, 'src', desc)
    },
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Mermaid 外图', () => {
  it('只去掉外链，图里的相对路径还留着', () => {
    const { source, blocked } = redactMermaidImages(
      'A@{ img: "https://images.example.test/a.png", label: "甲" }\nB@{ img: "pics/b.png" }\nC@{ img: "//images.example.test/c.png" }',
    )
    expect(blocked).toEqual(['https://images.example.test/a.png', '//images.example.test/c.png'])
    expect(source).not.toContain('images.example.test')
    expect(source).toContain('pics/b.png')
    expect(source).toContain('甲')
    const html = redactMermaidImages('<img src="https://images.example.test/a.png" alt="x">')
    expect(html.blocked).toEqual(['https://images.example.test/a.png'])
    expect(html.source).not.toContain('https://')
  })

  it('打开、重新排版和切换主题都不会请求未授权的图片，点一张只加载那一张', async () => {
    const watch = watchImageSrc()
    const mermaid = (await import('mermaid')).default
    const seen: string[] = []
    const render = mermaid.render.bind(mermaid)
    vi.spyOn(mermaid, 'render').mockImplementation(async (id, text, container) => {
      seen.push(text)
      return render(id, text, container)
    })
    const root = document.createElement('article')
    document.body.append(root)
    try {
      root.innerHTML = renderMarkdown(SOURCE)
      await renderMermaidBlocks(root, 'light', () => false)
      await renderMermaidBlocks(root, 'light', () => false)
      root.innerHTML = renderMarkdown(SOURCE)
      await renderMermaidBlocks(root, 'light', () => false)
      await renderMermaidBlocks(root, 'dark', () => false)
      expect(watch.remote()).toEqual([])

      const buttons = [...root.querySelectorAll<HTMLElement>('.remote-image')]
      expect(buttons.map((el) => el.dataset.src)).toEqual(['https://images.example.test/a.png', 'https://images.example.test/b.png'])
      // happy-dom 量不出 SVG 尺寸，Mermaid 会给出空字符串；这里确认没有画失败，且原文原样交给了渲染器。
      expect(root.querySelector('.mermaid-error')).toBeNull()
      const images = seen.filter((text) => text.includes('甲'))
      const plains = seen.filter((text) => text.includes('开始'))
      expect(images.length).toBeGreaterThan(0)
      expect(plains.length).toBeGreaterThan(0)
      for (const text of images) expect(text).not.toContain('images.example.test')
      for (const text of plains) expect(text).toContain('S[开始] --> E[结束]')

      loadRemoteImage(buttons[0])
      expect(watch.remote()).toEqual(['https://images.example.test/a.png'])
      expect((root.querySelector('.remote-image') as HTMLElement | null)?.dataset.src).toBe('https://images.example.test/b.png')
    } finally {
      watch.restore()
      vi.restoreAllMocks()
    }
  })
})
