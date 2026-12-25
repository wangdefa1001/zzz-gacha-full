// 一张图片在 HTML 里只编码、写入一次；重复出现的位置共享同一个 CSS 类。
import crypto from 'node:crypto'
import { toDataUri } from './nanoka.js'

export class ImageSet {
  constructor() {
    this._uris = new Map()
    this._css = ''
    this._dirty = true
    this.missing = new Set()
  }

  get count() { return this._uris.size }
  get css() {
    if (this._dirty) {
      this._css = Array.from(this._uris, ([uri, cls]) => `.${cls}{background-image:url("${uri}")}`).join('\n')
      this._dirty = false
    }
    return this._css
  }
  get bytes() { return Buffer.byteLength(this.css) }

  addFile(file) {
    if (!file) return ''
    return this.addUri(toDataUri(file))
  }

  addUri(uri) {
    if (!uri || !String(uri).startsWith('data:image/')) return ''
    const existing = this._uris.get(uri)
    if (existing) return existing
    const cls = 'ii-' + crypto.createHash('sha1').update(uri).digest('hex').slice(0, 14)
    this._uris.set(uri, cls)
    this._dirty = true
    return cls
  }
}
