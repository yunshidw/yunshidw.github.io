/**
 * Persistent download queue.
 * Events:
 *   change   — task list / status changed (safe to re-render the queue view)
 *   progress — byte-level progress of one task (update a row in place)
 */
import {
  LOSSLESS_LEVELS,
  extFromMime,
  extractLyrics,
  filenameFromTemplate,
  httpsUrl,
  qualityById,
  uid as makeUid,
} from './util.js'
import { embedAudioMetadata } from './tags.js'
import { saveFileSmart } from './files.js'

// NetEase's FLAC/MP3 URLs are sometimes served from m704 / m804, whose CDN
// responses omit Access-Control-Allow-Origin, so browsers cannot read them.
// The same signed path works on these sibling edge hosts (verified against
// the live CDN), which lets the browser fetch the file directly. If all of
// them fail, the API gateway's /audio relay is used as the final fallback.
const CORS_FRIENDLY_CDN_HOSTS = [
  'm801.music.126.net',
  'm701.music.126.net',
  'm702.music.126.net',
  'm703.music.126.net',
  'm705.music.126.net',
  'm706.music.126.net',
  'm707.music.126.net',
  'm708.music.126.net',
  'm803.music.126.net',
]

/** Alternate CORS-enabled edge URLs for the same signed CDN path. */
export function audioUrlCandidates(rawUrl) {
  const base = httpsUrl(rawUrl)
  if (!base) return []
  let parsed
  try {
    parsed = new URL(base)
  } catch {
    return []
  }
  if (!/(^|\.)music\.126\.net$/i.test(parsed.hostname)) return []
  const host = parsed.hostname.toLowerCase()
  const candidates = []
  for (const alt of CORS_FRIENDLY_CDN_HOSTS) {
    if (alt === host) continue
    const copy = new URL(parsed.href)
    copy.hostname = alt
    candidates.push(copy.href)
    if (candidates.length >= 4) break
  }
  return candidates
}

async function fetchAudioStream(rawUrl, { signal, apiBase } = {}) {
  const direct = httpsUrl(rawUrl)
  if (!direct) throw new Error('无效的音频地址')
  const attempts = [{ url: direct, via: 'direct' }, ...audioUrlCandidates(direct).map((url) => ({ url, via: 'cdn' }))]
  if (apiBase) attempts.push({ url: `${apiBase}/audio?url=${encodeURIComponent(direct)}`, via: 'proxy' })
  let lastProblem = '网络错误'
  for (const attempt of attempts) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    let response
    try {
      response = await fetch(attempt.url, {
        signal,
        credentials: 'omit',
        headers: { Accept: '*/*' },
      })
    } catch (error) {
      if (signal?.aborted) throw error
      lastProblem = '网络或跨域限制'
      continue
    }
    if (response.ok) {
      const type = (response.headers.get('content-type') || '').toLowerCase()
      const looksLikeAudio =
        !type ||
        type.startsWith('audio/') ||
        type.startsWith('video/') ||
        type.includes('octet-stream') ||
        type.includes('flac') ||
        type.includes('mpeg')
      if (looksLikeAudio) return { response, via: attempt.via }
      lastProblem = '返回内容不是音频'
    } else {
      lastProblem = `HTTP ${response.status}`
    }
    try {
      await response.body?.cancel()
    } catch {
      // ignore
    }
  }
  throw new Error(
    `音频文件请求失败（${lastProblem}）。已尝试直连、备用 CDN 与 API 中转；如果音频链接已过期，请稍后重试。`,
  )
}

function concatChunks(chunks, total) {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function shortError(error) {
  if (!error) return '下载失败'
  if (error.name === 'AbortError') return '已取消'
  const message = String(error.message || error)
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
    return '网络请求失败（可能是跨域限制、链接过期或网络中断），请重试。'
  }
  return message
}

async function fetchCover(song, signal) {
  const url = httpsUrl(song?.coverUrl || song?.album?.picUrl || '')
  if (!url) return null
  try {
    const response = await fetch(url, { signal, credentials: 'omit' })
    if (!response.ok) return null
    const mime = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim()
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.length) return null
    return { bytes, mime: mime.startsWith('image/') ? mime : 'image/jpeg' }
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

export class DownloadManager extends EventTarget {
  constructor({ getClient, getSettings, getDirectory }) {
    super()
    this.getClient = getClient
    this.getSettings = getSettings
    this.getDirectory = getDirectory || (() => null)
    this.tasks = []
    this.paused = false
    this.active = 0
    this.controllers = new Map()
    this._progressAt = new Map()
  }

  hydrate(savedTasks) {
    if (!Array.isArray(savedTasks)) return
    this.tasks = savedTasks
      .filter((task) => task && task.song && task.song.id && task.uid)
      .map((task) => ({
        ...task,
        status: ['done', 'error', 'canceled'].includes(task.status) ? task.status : 'queued',
        phase: '',
        loading: false,
        progress: task.status === 'done' ? 100 : 0,
      }))
  }

  serialize() {
    return this.tasks.map((task) => ({
      uid: task.uid,
      song: task.song,
      level: task.level,
      opts: task.opts,
      status: task.status,
      error: task.error || '',
      warning: task.warning || '',
      fileName: task.fileName || '',
      format: task.format || '',
      transport: task.transport || '',
      size: task.size || 0,
      progress: task.status === 'done' ? 100 : 0,
      addedAt: task.addedAt || 0,
      completedAt: task.completedAt || 0,
    }))
  }

  stats() {
    const counts = { total: this.tasks.length, queued: 0, downloading: 0, done: 0, error: 0, canceled: 0 }
    for (const task of this.tasks) {
      if (task.status === 'downloading') counts.downloading += 1
      else if (task.status === 'queued') counts.queued += 1
      else if (task.status === 'done') counts.done += 1
      else if (task.status === 'error') counts.error += 1
      else if (task.status === 'canceled') counts.canceled += 1
    }
    return counts
  }

  emitChange() {
    this.dispatchEvent(new CustomEvent('change', { detail: { tasks: this.tasks } }))
  }

  emitProgress(task) {
    this.dispatchEvent(new CustomEvent('progress', { detail: { task } }))
  }

  _appendWarning(task, message) {
    if (!message) return
    task.warning = task.warning ? `${task.warning}；${message}` : message
  }

  /** Queue songs. Returns { added, skipped }. */
  addSongs(songs, { level, options = {} } = {}) {
    const settings = this.getSettings()
    const quality = qualityById(level || settings.quality)
    const opts = {
      embedMeta: settings.embedMeta !== false,
      embedCover: settings.embedCover !== false,
      embedLyrics: settings.embedLyrics !== false,
      sidecarLyrics: Boolean(settings.sidecarLyrics),
      sidecarCover: Boolean(settings.sidecarCover),
      includeTranslation: Boolean(settings.includeTranslation),
      filenameTemplate: settings.filenameTemplate || '{artists} - {title}',
      ...options,
    }
    let added = 0
    let skipped = 0
    for (const song of songs || []) {
      if (!song?.id) continue
      const duplicate = this.tasks.some(
        (task) =>
          String(task.song.id) === String(song.id) &&
          task.level === quality.id &&
          ['queued', 'downloading'].includes(task.status),
      )
      if (duplicate) {
        skipped += 1
        continue
      }
      this.tasks.push({
        uid: makeUid('task'),
        song,
        level: quality.id,
        qualityLabel: quality.label,
        opts,
        status: 'queued',
        phase: '',
        progress: 0,
        loaded: 0,
        total: 0,
        error: '',
        warning: '',
        fileName: '',
        format: '',
        size: 0,
        addedAt: Date.now(),
        completedAt: 0,
      })
      added += 1
    }
    if (added) {
      this.emitChange()
      this.pump()
    }
    return { added, skipped }
  }

  pump() {
    if (this.paused) return
    const concurrency = Math.min(4, Math.max(1, Number(this.getSettings().concurrency) || 2))
    while (this.active < concurrency) {
      const next = this.tasks.find((task) => task.status === 'queued')
      if (!next) break
      this.active += 1
      this._run(next)
    }
  }

  async _run(task) {
    const controller = new AbortController()
    this.controllers.set(task.uid, controller)
    const signal = controller.signal
    task.status = 'downloading'
    task.phase = '解析音源'
    task.error = ''
    task.warning = ''
    task.progress = 0
    task.loaded = 0
    task.total = 0
    this.emitChange()

    try {
      const client = this.getClient()
      const info = await client.getSongUrl(task.song.id, task.level, signal)
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')

      const quality = qualityById(task.level)
      if (LOSSLESS_LEVELS.has(task.level) && info.format !== 'flac') {
        throw new Error(`所选「${quality.label}」未返回 FLAC，已取消下载。`)
      }
      if (!['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav'].includes(info.format)) {
        throw new Error(`暂不支持该音频格式：${info.format || '未知'}`)
      }

      task.format = info.format
      task.size = info.size || 0
      task.phase = '下载音频'
      task.total = info.size || 0

      // Download the audio stream with byte-level progress. Some CDN edge
      // hosts do not send CORS headers for FLAC files, so fall back through
      // sibling edge hosts and finally the API gateway's /audio relay.
      const audio = await fetchAudioStream(info.url, {
        signal,
        apiBase: this.getClient().base,
      })
      const response = audio.response
      task.transport = audio.via
      if (audio.via === 'cdn') {
        task.phase = '下载音频（备用 CDN）'
      } else if (audio.via === 'proxy') {
        task.phase = '下载音频（API 中转）'
        this._appendWarning(task, '当前 CDN 节点不允许跨域读取，音频已通过 API 网关中转')
      }
      this.emitProgress(task)
      const headerLength = Number(response.headers.get('content-length') || 0)
      if (headerLength > 0) task.total = headerLength

      const chunks = []
      let loaded = 0
      if (response.body?.getReader) {
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (signal.aborted) {
            try {
              await reader.cancel()
            } catch {
              // ignore
            }
            throw new DOMException('Aborted', 'AbortError')
          }
          chunks.push(value)
          loaded += value.length
          task.loaded = loaded
          if (task.total > 0) task.progress = Math.min(99, Math.round((loaded / task.total) * 100))
          const now = Date.now()
          if (now - (this._progressAt.get(task.uid) || 0) > 100) {
            this._progressAt.set(task.uid, now)
            this.emitProgress(task)
          }
        }
      } else {
        const buffer = await response.arrayBuffer()
        const value = new Uint8Array(buffer)
        chunks.push(value)
        loaded = value.length
      }
      const audioBytes = concatChunks(chunks, loaded)
      if (!audioBytes.length) throw new Error('音频文件为空，请稍后重试。')
      task.loaded = loaded
      task.progress = task.total > 0 ? Math.min(99, Math.round((loaded / task.total) * 100)) : 0
      this.emitProgress(task)

      const opts = task.opts || {}
      const needLyrics = Boolean(opts.embedLyrics || opts.sidecarLyrics)
      const needCover = Boolean(opts.embedCover || opts.sidecarCover)

      let lyrics = ''
      let cover = null
      if (needLyrics || needCover) {
        task.phase = '获取歌词与封面'
        this.emitProgress(task)
        const [lyricResult, coverResult] = await Promise.all([
          needLyrics
            ? client
                .lyric(task.song.id, signal)
                .then((data) => extractLyrics(data, { translation: Boolean(opts.includeTranslation) }))
                .catch((error) => {
                  if (signal.aborted) throw error
                  return ''
                })
            : Promise.resolve(''),
          needCover ? fetchCover(task.song, signal) : Promise.resolve(null),
        ])
        lyrics = lyricResult || ''
        cover = coverResult || null
        if (needCover && !cover) this._appendWarning(task, '封面获取失败，文件未内嵌封面')
      }

      task.phase = opts.embedMeta ? '写入元数据' : '准备保存'
      this.emitProgress(task)

      let outputBytes = audioBytes
      let embedded = false
      if (opts.embedMeta) {
        try {
          const tagged = embedAudioMetadata(audioBytes, {
            format: info.format,
            song: task.song,
            lyrics: opts.embedLyrics ? lyrics : '',
            cover: opts.embedCover ? cover : null,
          })
          outputBytes = tagged.buffer
          embedded = tagged.embedded
          if (!embedded) {
            this._appendWarning(
              task,
              `${info.format.toUpperCase()} 容器暂不支持内嵌元数据，已保存原始音频` + (opts.sidecarLyrics || opts.sidecarCover ? '' : '；可在设置中开启歌词/封面单独保存'),
            )
          } else {
            const parts = ['标题/艺人/专辑']
            if (opts.embedCover && cover) parts.push('封面')
            if (opts.embedLyrics && lyrics) parts.push('歌词')
            task.embeddedSummary = parts.join(' · ')
          }
        } catch (error) {
          if (signal.aborted) throw error
          outputBytes = audioBytes
          embedded = false
          this._appendWarning(task, `元数据写入失败（${shortError(error)}），已保存原始音频`)
        }
      }

      const fileName = filenameFromTemplate(opts.filenameTemplate, task.song, info.format)
      task.phase = '保存文件'
      this.emitProgress(task)
      const saved = await saveFileSmart(new Blob([outputBytes], { type: audioMime(info.format) }), fileName, this.getDirectory())
      if (saved.warning) this._appendWarning(task, saved.warning)

      // Optional sidecar files use the same base name as the audio file.
      if (opts.sidecarLyrics) {
        if (lyrics) {
          const base = saved.finalName.replace(/\.[^.]+$/, '')
          const sidecar = await saveFileSmart(
            new Blob([lyrics], { type: 'text/plain;charset=utf-8' }),
            `${base}.lrc`,
            this.getDirectory(),
          )
          if (sidecar.warning) this._appendWarning(task, `歌词${sidecar.warning}`)
        } else {
          this._appendWarning(task, '没有找到可保存的歌词')
        }
      }
      if (opts.sidecarCover) {
        if (cover) {
          const base = saved.finalName.replace(/\.[^.]+$/, '')
          const sidecar = await saveFileSmart(
            new Blob([cover.bytes], { type: cover.mime }),
            `${base}.${extFromMime(cover.mime)}`,
            this.getDirectory(),
          )
          if (sidecar.warning) this._appendWarning(task, `封面${sidecar.warning}`)
        } else {
          this._appendWarning(task, '没有找到可保存的封面')
        }
      }

      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      task.status = 'done'
      task.phase = ''
      task.fileName = saved.finalName
      task.progress = 100
      task.loaded = outputBytes.length
      task.total = outputBytes.length
      task.size = outputBytes.length
      task.format = info.format
      task.embedded = embedded
      task.completedAt = Date.now()
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') {
        task.status = 'canceled'
        task.phase = ''
        task.error = '已取消'
      } else {
        task.status = 'error'
        task.phase = ''
        task.error = shortError(error)
      }
    } finally {
      task.phase = ''
      this.controllers.delete(task.uid)
      this.active = Math.max(0, this.active - 1)
      this.emitChange()
      this.pump()
    }
  }

  pause() {
    if (this.paused) return
    this.paused = true
    this.emitChange()
  }

  resume() {
    if (!this.paused) return
    this.paused = false
    this.emitChange()
    this.pump()
  }

  cancel(uid) {
    const task = this.tasks.find((item) => item.uid === uid)
    if (!task) return
    if (task.status === 'queued') {
      task.status = 'canceled'
      task.error = '已取消'
      this.emitChange()
      return
    }
    if (task.status === 'downloading') {
      this.controllers.get(uid)?.abort()
    }
  }

  retry(uid) {
    const task = this.tasks.find((item) => item.uid === uid)
    if (!task || !['error', 'canceled'].includes(task.status)) return
    task.status = 'queued'
    task.error = ''
    task.warning = ''
    task.progress = 0
    task.loaded = 0
    task.phase = ''
    this.emitChange()
    this.pump()
  }

  remove(uid) {
    const task = this.tasks.find((item) => item.uid === uid)
    if (!task) return
    if (task.status === 'downloading') this.controllers.get(uid)?.abort()
    this.tasks = this.tasks.filter((item) => item.uid !== uid)
    this.emitChange()
  }

  clearFinished() {
    this.tasks = this.tasks.filter((task) => !['done', 'canceled'].includes(task.status))
    this.emitChange()
  }

  retryFailed() {
    let changed = false
    for (const task of this.tasks) {
      if (task.status === 'error') {
        task.status = 'queued'
        task.error = ''
        task.warning = ''
        task.progress = 0
        task.phase = ''
        changed = true
      }
    }
    if (changed) {
      this.emitChange()
      this.pump()
    }
  }
}

function audioMime(format) {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg'
    case 'flac':
      return 'audio/flac'
    case 'm4a':
      return 'audio/mp4'
    case 'ogg':
      return 'audio/ogg'
    case 'opus':
      return 'audio/opus'
    case 'wav':
      return 'audio/wav'
    default:
      return 'application/octet-stream'
  }
}
