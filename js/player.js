/**
 * Online playback, synchronized LRC lyrics and song comments.
 * The Player owns its DOM under #player-root, outside the routed views.
 */
import { icon } from './icons.js'
import {
  LOSSLESS_LEVELS,
  esc,
  fmtCount,
  qualityById,
  QUALITIES,
  sizedImageUrl,
} from './util.js'

const LRC_TIMESTAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g

/** Parse LRC into timed lines. Metadata tags and plain text fallback are supported. */
export function parseLrc(input) {
  const timed = []
  const plain = []
  let offset = 0
  const source = String(input || '').replace(/\r\n?/g, '\n')
  for (const raw of source.split('\n')) {
    let line = raw
    line = line.replace(/\[offset:\s*([+-]?\d+)\s*\]/gi, (_match, value) => {
      offset = Number(value) || 0
      return ''
    })
    line = line.replace(/\[(ti|ar|al|by|re|ve|length):[^\]]*\]/gi, '')
    const stamps = []
    line = line.replace(LRC_TIMESTAMP, (_match, minutes, seconds, fraction) => {
      const minuteNumber = Number(minutes)
      const secondNumber = Number(seconds)
      let ms = 0
      if (fraction) {
        const padded = (fraction + '000').slice(0, 3)
        ms = Number(padded)
      }
      if (Number.isFinite(minuteNumber) && Number.isFinite(secondNumber)) {
        stamps.push(minuteNumber * 60 + secondNumber + ms / 1000)
      }
      return ''
    })
    const text = line.trim()
    if (!stamps.length) {
      if (text) plain.push(text)
      continue
    }
    for (const time of stamps) timed.push({ time, text })
  }
  timed.sort((a, b) => a.time - b.time)
  return { timed, plain, offset }
}

/**
 * Combine original and translated LRC into display entries.
 * @returns {{lines: Array<{time:number,text:string,translation:string}>, timed:boolean}}
 */
export function buildLyrics(data, { translation = true } = {}) {
  const original = parseLrc(data?.lrc?.lyric || '')
  const translated = translation ? parseLrc(data?.tlyric?.lyric || '') : { timed: [] }
  const translationByTime = new Map()
  for (const line of translated.timed) {
    if (!line.text) continue
    const key = Math.round(line.time * 1000)
    if (!translationByTime.has(key)) translationByTime.set(key, line.text)
  }
  const lines = original.timed
    .map((line) => ({
      time: line.time,
      text: line.text,
      translation: line.text ? translationByTime.get(Math.round(line.time * 1000)) || '' : '',
    }))
    .filter((line) => line.text || line.translation)
  if (lines.length) return { lines, timed: true }
  const plainLines = (original.plain.length ? original.plain : original.timed.map((line) => line.text)).filter(Boolean)
  return {
    lines: plainLines.map((text) => ({ time: 0, text, translation: '' })),
    timed: false,
  }
}

function fmtTime(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value < 0) return '0:00'
  const total = Math.floor(value)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function fmtCommentTime(timestamp) {
  const time = Number(timestamp || 0)
  if (!time) return ''
  const diff = Date.now() - time
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const date = new Date(time)
  const now = new Date()
  const md = `${date.getMonth() + 1}月${date.getDate()}日`
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}年${md}`
}

function commentAvatar(user) {
  const avatar = sizedImageUrl(user?.avatarUrl || '', 80)
  const initial = String(user?.nickname || '?').slice(0, 1)
  return `<span class="np-comment-avatar"><span aria-hidden="true">${esc(initial)}</span>${
    avatar ? `<img class="cover-img" src="${esc(avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''
  }</span>`
}

function commentItemHtml(comment) {
  const user = comment?.user || {}
  const content = String(comment?.content || comment?.richContent?.text || '（图片评论）')
  const ipLocation =
    typeof comment?.ipLocation === 'string'
      ? comment.ipLocation
      : String(comment?.ipLocation?.location || '')
  const isVip = Number(user?.vipType || 0) > 0 || Number(user?.vipRights?.redVipLevel || 0) > 0
  return `<article class="np-comment ${comment?.local ? 'local' : ''}">
    ${commentAvatar(user)}
    <div class="np-comment-main">
      <div class="np-comment-head">
        <span class="np-comment-name">${esc(user.nickname || '网易云用户')}</span>
        ${isVip ? '<span class="badge badge-vip">VIP</span>' : ''}
        <span class="np-comment-time">${esc(fmtCommentTime(comment?.time))}</span>
      </div>
      <p class="np-comment-text">${esc(content)}</p>
      <div class="np-comment-meta">
        ${ipLocation ? `<span>${icon('music', 12)} ${esc(ipLocation)}</span>` : '<span></span>'}
        <span class="spacer"></span>
        <span class="np-comment-likes" title="点赞数">${icon('sparkle', 12)} ${fmtCount(comment?.likedCount || 0)}</span>
      </div>
    </div>
  </article>`
}

function dedupeComments(list) {
  const seen = new Set()
  const result = []
  for (const comment of list || []) {
    const key = String(comment?.commentId ?? `${comment?.user?.userId || ''}:${comment?.time || ''}:${comment?.content || ''}`)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(comment)
  }
  return result
}

export class Player {
  constructor({ root, getClient, getSettings, getAccount, setPlaybackQuality, onRequireLogin, toast }) {
    this.root = root
    this.getClient = getClient
    this.getSettings = getSettings
    this.getAccount = getAccount
    this.setPlaybackQuality = setPlaybackQuality
    this.onRequireLogin = onRequireLogin
    this.toast = toast || (() => {})

    this.audio = new Audio()
    this.audio.preload = 'none'
    this.audio.setAttribute('aria-hidden', 'true')
    this.audio.style.display = 'none'
    this.root.appendChild(this.audio)

    this.queue = []
    this.index = 0
    this.current = null
    this.info = null
    this.loading = false
    this.playing = false
    this.error = ''
    this.token = 0
    this.controller = null
    this.resumeAt = 0
    this.overlayOpen = false
    this.tab = 'lyrics'
    this.seeking = false
    this.seekingTime = null
    this.lyric = { loading: false, error: '', lines: [], timed: false }
    this.commentState = this.emptyCommentState(null)
    this.lastLyricIndex = -1
    // Register before the first track loads so headphone/lockscreen buttons
    // already reach this player once the browser starts a media session.
    this.initMediaSession()

    this.root.innerHTML = `
      <div class="player-bar" id="player-bar" hidden></div>
      <div class="np-backdrop" id="np-backdrop" hidden></div>
    `
    this.bar = this.root.querySelector('#player-bar')
    this.backdrop = this.root.querySelector('#np-backdrop')

    this.root.addEventListener('click', (event) => this.handleClick(event))
    this.root.addEventListener('input', (event) => this.handleInput(event))
    this.root.addEventListener('change', (event) => this.handleChange(event))
    this.root.addEventListener('submit', (event) => this.handleSubmit(event))

    this.audio.addEventListener('loadedmetadata', () => {
      this.updateTimeUI()
      if (this.resumeAt > 0) {
        try {
          this.audio.currentTime = Math.min(this.resumeAt, Number.isFinite(this.audio.duration) ? Math.max(0, this.audio.duration - 0.2) : this.resumeAt)
        } catch {
          // ignore seek failures
        }
        this.resumeAt = 0
      }
      this.updateActiveLyric()
    })
    this.audio.addEventListener('durationchange', () => this.updateTimeUI())
    this.audio.addEventListener('timeupdate', () => {
      if (!this.seeking) {
        this.updateTimeUI()
        this.updateActiveLyric()
      }
    })
    this.audio.addEventListener('play', () => {
      this.playing = true
      this.loading = false
      this.updatePlayButtons()
      this.updateMediaSessionState()
    })
    this.audio.addEventListener('pause', () => {
      this.playing = false
      this.updatePlayButtons()
      this.updateMediaSessionState()
    })
    this.audio.addEventListener('playing', () => {
      this.loading = false
      this.playing = true
      this.updatePlayButtons()
      this.updateMediaSessionState()
    })
    this.audio.addEventListener('ended', () => this.next({ auto: true }))
    this.audio.addEventListener('error', () => this.handleAudioError())
  }

  emptyCommentState(songId) {
    return {
      songId: songId ? String(songId) : null,
      loading: false,
      loadingMore: false,
      loaded: false,
      error: '',
      hot: [],
      items: [],
      total: 0,
      more: false,
      nextOffset: 0,
      draft: '',
      posting: false,
    }
  }

  // -----------------------------------------------------------------------
  // Public playback API
  // -----------------------------------------------------------------------
  play(songs, index = 0, { open = false } = {}) {
    const list = (songs || []).filter((song) => song && song.id)
    if (!list.length) return
    const start = Math.max(0, Math.min(index, list.length - 1))
    const isSameSong = this.current && String(this.current.id) === String(list[start].id)
    this.queue = list
    this.index = start
    if (isSameSong) {
      if (open) this.openOverlay('lyrics')
      this.togglePlay()
      return
    }
    if (open) {
      this.overlayOpen = true
      this.tab = 'lyrics'
    }
    this.loadAndPlay()
  }

  async loadAndPlay({ resumeAt = 0 } = {}) {
    const song = this.queue[this.index]
    if (!song) return
    const token = ++this.token
    this.controller?.abort()
    this.controller = new AbortController()
    const signal = this.controller.signal
    this.current = song
    this.info = null
    this.error = ''
    this.setMediaSession(song)
    this.loading = true
    this.playing = false
    this.resumeAt = resumeAt
    this.lastLyricIndex = -1
    this.lyric = { loading: true, error: '', lines: [], timed: false }
    const previousComments =
      this.commentState.songId === String(song.id) && this.commentState.loaded ? this.commentState : null
    this.commentState = previousComments || this.emptyCommentState(song.id)

    this.audio.pause()
    this.audio.removeAttribute('src')
    this.audio.load()
    this.renderBar()
    if (this.overlayOpen) this.renderOverlay()
    if (this.overlayOpen && this.tab === 'comments' && !this.commentState.loaded && !this.commentState.loading) {
      this.loadComments({ reset: true })
    }

    this.loadLyrics(token, song, signal)

    try {
      const client = this.getClient()
      if (!client?.base) throw new Error('尚未配置 API 网关，请先前往「设置」连接 API。')
      const quality = this.getSettings().playbackQuality || 'exhigh'
      const info = await client.getSongUrl(song.id, quality, signal)
      if (token !== this.token) return
      this.info = info
      this.audio.src = info.url
      this.audio.load()
      this.renderBar()
      if (this.overlayOpen) this.renderOverlay()
      try {
        await this.audio.play()
      } catch (error) {
        if (token !== this.token) return
        if (error?.name === 'AbortError') return
        throw error
      }
      if (token !== this.token) return
      this.loading = false
      this.playing = !this.audio.paused
      this.error = ''
      this.renderBar()
      if (this.overlayOpen) this.renderOverlay()
    } catch (error) {
      if (token !== this.token) return
      if (error?.name === 'AbortError' || error?.message === '已取消') return
      this.loading = false
      this.playing = false
      this.error = this.friendlyError(error)
      if (this.overlayOpen) this.renderOverlay()
      this.renderBar()
      this.toast(`《${song.name}》播放失败：${this.error}`, 'error', 6000)
    }
  }

  friendlyError(error) {
    const name = error?.name || ''
    const message = String(error?.message || '播放失败')
    if (name === 'NotAllowedError') return '浏览器阻止了自动播放，请点击播放按钮重试。'
    if (name === 'NotSupportedError') {
      return '当前浏览器无法播放该音频格式。可以在播放页把「播放音质」换成 MP3 音质（标准/较高/极高）后重试。'
    }
    if (name === 'AbortError') return '播放已中断，请重试。'
    return message
  }

  handleAudioError() {
    if (!this.current || this.loading) return
    if (!this.audio.getAttribute('src')) return
    const mediaError = this.audio.error
    if (!mediaError) return
    if (mediaError.code === 4 || mediaError.code === 3) {
      const quality = qualityById(this.getSettings().playbackQuality || 'exhigh')
      if (quality.id === 'lossless' || quality.id === 'hires' || quality.id === 'jymaster') {
        this.error = '浏览器无法解码该音质的音频（FLAC 支持因浏览器而异）。可以在本页把播放音质换成 MP3 音质后重试。'
      } else {
        this.error = '音频解码失败，请重试或切换其他歌曲。'
      }
    } else if (mediaError.code === 2) {
      this.error = '音频加载失败，可能是网络、CDN 或链接过期，请重试。'
    } else {
      this.error = '音频加载失败，请稍后重试。'
    }
    this.loading = false
    this.playing = false
    this.updateMediaSessionState()
    if (this.overlayOpen) this.renderOverlay()
    this.renderBar()
    this.toast(`播放失败：${this.error}`, 'error', 6000)
  }

  /** Start or resume playback. Used by the UI button and media-key "play". */
  resumePlayback() {
    if (!this.current) return
    if (this.loading) return
    if (!this.audio.getAttribute('src')) {
      this.loadAndPlay()
      return
    }
    if (!this.audio.paused && !this.audio.ended) return
    this.audio.play().catch((error) => {
      if (error?.name === 'AbortError') return
      const message = this.friendlyError(error)
      this.error = message
      this.renderBar()
      if (this.overlayOpen) this.renderOverlay()
      this.toast(`播放失败：${message}`, 'error', 6000)
    })
  }

  togglePlay() {
    if (!this.current) return
    if (this.loading) return
    if (this.audio.paused) this.resumePlayback()
    else this.audio.pause()
  }

  prev() {
    if (!this.current) return
    if (this.index > 0) {
      this.index -= 1
      this.loadAndPlay()
    } else {
      this.seek(0)
    }
  }

  next({ auto = false } = {}) {
    if (!this.current) return
    if (this.index + 1 < this.queue.length) {
      this.index += 1
      this.loadAndPlay()
      return
    }
    if (auto) {
      this.playing = false
      this.audio.pause()
      this.updatePlayButtons()
      return
    }
    this.toast('已经是播放列表的最后一首。', 'info')
  }

  seek(seconds) {
    if (!this.current) return
    const duration = this.duration()
    if (!duration) return
    const target = Math.max(0, Math.min(Number(seconds) || 0, duration))
    if (this.audio.getAttribute('src')) {
      try {
        this.audio.currentTime = target
      } catch {
        // ignore
      }
    }
    this.updateTimeUI(target)
    this.updateActiveLyric(target)
  }

  duration() {
    const fromAudio = Number(this.audio.duration)
    if (Number.isFinite(fromAudio) && fromAudio > 0) return fromAudio
    return Number(this.current?.duration || 0) / 1000
  }

  stop() {
    this.token += 1
    this.controller?.abort()
    this.audio.pause()
    this.audio.removeAttribute('src')
    this.audio.load()
    this.queue = []
    this.index = 0
    this.current = null
    this.info = null
    this.loading = false
    this.playing = false
    this.error = ''
    this.overlayOpen = false
    this.clearMediaSession()
    this.closeOverlay()
    this.renderBar()
  }

  // -----------------------------------------------------------------------
  // Lyrics
  // -----------------------------------------------------------------------
  async loadLyrics(token, song, signal) {
    if (!song) return
    try {
      const client = this.getClient()
      const data = await client.lyric(song.id, signal)
      if (token !== this.token) return
      const includeTranslation = Boolean(this.getSettings().includeTranslation)
      const built = buildLyrics(data, { translation: includeTranslation })
      this.lyric = { loading: false, error: '', lines: built.lines, timed: built.timed }
    } catch (error) {
      if (token !== this.token) return
      if (error?.name === 'AbortError' || error?.message === '已取消') return
      this.lyric = { loading: false, error: error?.message || '歌词加载失败', lines: [], timed: false }
    }
    if (token !== this.token) return
    this.lastLyricIndex = -1
    if (this.overlayOpen && this.tab === 'lyrics') {
      this.renderOverlay()
    }
  }

  lyricIndexAt(time) {
    if (!this.lyric.timed || !this.lyric.lines.length) return -1
    let low = 0
    let high = this.lyric.lines.length - 1
    let result = -1
    while (low <= high) {
      const middle = (low + high) >> 1
      if (this.lyric.lines[middle].time <= time + 0.12) {
        result = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    return result
  }

  updateActiveLyric(forcedTime) {
    if (!this.overlayOpen || this.tab !== 'lyrics') return
    const container = this.root.querySelector('#np-lyrics')
    if (!container) return
    const lines = container.querySelectorAll('.np-lyric-line')
    if (!lines.length) return
    if (!this.lyric.timed) {
      if (!lines[0].classList.contains('active')) {
        lines[0].classList.add('active')
        container.scrollTop = 0
      }
      return
    }
    const time = forcedTime !== undefined ? Number(forcedTime) : Number(this.seeking ? this.seekingTime : this.audio.currentTime) || 0
    const index = this.lyricIndexAt(time)
    if (index === this.lastLyricIndex) return
    lines.forEach((line, lineIndex) => line.classList.toggle('active', lineIndex === index))
    this.lastLyricIndex = index
    if (index >= 0) {
      const active = lines[index]
      const top = active.offsetTop - container.clientHeight / 2 + active.clientHeight / 2
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }
  }

  // -----------------------------------------------------------------------
  // Comments
  // -----------------------------------------------------------------------
  async loadComments({ reset = false } = {}) {
    const state = this.commentState
    if (!state.songId) return
    if (state.loading || state.loadingMore) return
    if (!reset && !state.more && state.loaded) return
    const token = this.token
    const songId = state.songId
    if (reset) {
      const draft = state.draft
      this.commentState = { ...this.emptyCommentState(songId), draft }
    }
    const current = this.commentState
    if (reset) current.loading = true
    else current.loadingMore = true
    current.error = ''
    if (this.overlayOpen) this.renderOverlay()
    try {
      const client = this.getClient()
      if (!client?.base) throw new Error('尚未配置 API 网关。')
      const offset = reset ? 0 : current.nextOffset
      const data = await client.comments(songId, { limit: 20, offset })
      if (token !== this.token || this.commentState.songId !== songId) return
      if (reset) {
        const hot = dedupeComments(data.hotComments || [])
        const hotIds = new Set(hot.map((comment) => String(comment.commentId)))
        const latest = dedupeComments((data.comments || []).filter((comment) => !hotIds.has(String(comment.commentId))))
        current.hot = hot
        current.items = latest
        current.nextOffset = (data.comments || []).length
        current.total = data.total
        current.more = Boolean(data.more)
        current.loaded = true
      } else {
        const hotIds = new Set(current.hot.map((comment) => String(comment.commentId)))
        const existing = new Set(current.items.map((comment) => String(comment.commentId)))
        const added = dedupeComments(
          (data.comments || []).filter((comment) => !hotIds.has(String(comment.commentId)) && !existing.has(String(comment.commentId))),
        )
        current.items.push(...added)
        current.nextOffset += (data.comments || []).length
        current.total = Math.max(current.total, Number(data.total || 0))
        current.more = Boolean(data.more)
      }
    } catch (error) {
      if (token !== this.token || this.commentState.songId !== songId) return
      current.error = error?.message || '评论加载失败'
      current.loaded = true
      if (reset) current.more = false
    } finally {
      if (token === this.token && this.commentState.songId === songId) {
        current.loading = false
        current.loadingMore = false
        if (this.overlayOpen && this.tab === 'comments') this.renderOverlay()
      }
    }
  }

  async submitComment() {
    const state = this.commentState
    if (state.posting) return
    const content = String(state.draft || '').trim()
    if (!content) {
      this.toast('评论内容不能为空。', 'info')
      return
    }
    if (!this.getAccount()?.profile) {
      this.onRequireLogin?.()
      return
    }
    if (!state.songId) return
    const songId = state.songId
    state.posting = true
    if (this.overlayOpen) this.renderOverlay()
    try {
      const response = await this.getClient().postComment(songId, content)
      if (this.commentState.songId === songId) {
        const fromResponse =
          response?.comment ||
          response?.data?.comment ||
          (response?.data && typeof response.data === 'object' && response.data.content ? response.data : null)
        const profile = this.getAccount()?.profile || {}
        const local = fromResponse
          ? { ...fromResponse, local: true }
          : {
              commentId: `local-${Date.now()}`,
              content,
              time: Date.now(),
              likedCount: 0,
              ipLocation: '',
              user: {
                nickname: profile.nickname || '我',
                avatarUrl: profile.avatarUrl || '',
                vipType: profile.vipType || 0,
                userId: profile.userId,
              },
              local: true,
            }
        if (!local.user) local.user = { nickname: profile.nickname || '我', avatarUrl: profile.avatarUrl || '' }
        const current = this.commentState
        // A comment on a non-first page cannot be inserted reliably; on the
        // first page prepend it so it is immediately visible.
        current.items = [local, ...current.items.filter((item) => String(item.commentId) !== String(local.commentId))]
        current.total += 1
        current.draft = ''
        current.posting = false
        if (this.overlayOpen && this.tab === 'comments') {
          this.renderOverlay()
          requestAnimationFrame(() => {
            const scroller = this.root.querySelector('#np-comments-scroll')
            const localNode = this.root.querySelector('.np-comment.local')
            if (!scroller || !localNode) return
            const scrollerRect = scroller.getBoundingClientRect()
            const localRect = localNode.getBoundingClientRect()
            const top = scroller.scrollTop + localRect.top - scrollerRect.top - 8
            scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
          })
        }
        this.toast('评论已发布。', 'success')
      } else {
        state.posting = false
        this.toast('评论已发布。', 'success')
      }
    } catch (error) {
      state.posting = false
      if (this.overlayOpen) this.renderOverlay()
      this.toast(error?.message || '发布评论失败，请稍后重试。', 'error', 6000)
    }
  }

  // -----------------------------------------------------------------------
  // Overlay tabs & quality
  // -----------------------------------------------------------------------
  openOverlay(tab = 'lyrics') {
    if (!this.current) return
    this.overlayOpen = true
    this.tab = tab
    this.renderOverlay()
    if (tab === 'comments' && !this.commentState.loaded && !this.commentState.loading) {
      this.loadComments({ reset: true })
    } else if (tab === 'lyrics') {
      this.updateActiveLyric()
    }
  }

  closeOverlay() {
    this.overlayOpen = false
    this.seeking = false
    this.seekingTime = null
    this.backdrop.hidden = true
    this.backdrop.innerHTML = ''
    document.body.classList.remove('np-open')
  }

  setTab(tab) {
    if (!this.overlayOpen) return
    if (tab !== 'lyrics' && tab !== 'comments') return
    this.tab = tab
    this.renderOverlay()
    if (tab === 'comments' && !this.commentState.loaded && !this.commentState.loading) {
      this.loadComments({ reset: true })
    } else if (tab === 'lyrics') {
      this.lastLyricIndex = -1
      this.updateActiveLyric()
    }
  }

  async changePlaybackQuality(value) {
    if (!QUALITIES.some((quality) => quality.id === value)) return
    this.setPlaybackQuality?.(value)
    if (!this.current) {
      if (this.overlayOpen) this.renderOverlay()
      return
    }
    const resumeAt = Number(this.audio.currentTime) || 0
    await this.loadAndPlay({ resumeAt })
  }

  // -----------------------------------------------------------------------
  // Rendering
  // -----------------------------------------------------------------------
  qualityBadge() {
    if (!this.info) return ''
    const requested = qualityById(this.getSettings().playbackQuality || this.info.requestedLevel || 'exhigh')
    const format = String(this.info.format || '').toUpperCase()
    const bitrate = this.info.br ? `${Math.round(this.info.br / 1000)} kbps` : ''
    return `<span class="badge ${LOSSLESS_LEVELS.has(requested.id) ? 'badge-accent' : ''}" title="接口实际返回的音频格式">${esc(format)}${bitrate ? ` · ${esc(bitrate)}` : ''}</span>`
  }

  renderBar() {
    document.body.classList.toggle('has-player', Boolean(this.current))
    if (!this.current) {
      this.bar.hidden = true
      this.bar.innerHTML = ''
      return
    }
    const song = this.current
    const cover = sizedImageUrl(song.coverUrl || song.album?.picUrl || '', 160)
    const quality = qualityById(this.getSettings().playbackQuality || 'exhigh')
    const duration = this.duration()
    const time = Math.min(Number(this.audio.currentTime) || 0, duration || 0)
    this.bar.hidden = false
    this.bar.innerHTML = `
      <button class="player-open" type="button" data-player-action="open" aria-label="打开正在播放和歌词">
        <span class="cover player-cover">${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" referrerpolicy="no-referrer">` : ''}</span>
        <span class="player-meta">
          <strong class="ellipsis">${esc(song.name)}</strong>
          <small class="ellipsis">${esc(song.artistNames)}</small>
        </span>
      </button>
      <div class="player-center">
        <div class="player-controls">
          <button class="picon-btn" type="button" data-player-action="prev" aria-label="上一首" title="上一首">${icon('left', 17)}</button>
          <button class="picon-btn player-toggle" type="button" data-player-action="toggle" aria-label="播放或暂停">${this.loading ? '<span class="spinner sm"></span>' : icon(this.playing ? 'pause' : 'play', 19)}</button>
          <button class="picon-btn" type="button" data-player-action="next" aria-label="下一首" title="下一首">${icon('right', 17)}</button>
        </div>
        <div class="player-progress-row">
          <span class="player-time" data-player-current>${fmtTime(time)}</span>
          <input class="player-seek" type="range" min="0" max="${duration || 1}" step="0.1" value="${time}" data-seek aria-label="播放进度">
          <span class="player-time" data-player-duration>${fmtTime(duration)}</span>
        </div>
      </div>
      <div class="player-extra">
        ${this.qualityBadge() || `<span class="badge">${esc(quality.label)}</span>`}
        <button class="picon-btn" type="button" data-player-action="lyrics" aria-label="查看歌词" title="歌词">${icon('lyric', 18)}</button>
        <button class="picon-btn" type="button" data-player-action="comments" aria-label="查看评论" title="评论">${icon('comment', 18)}</button>
      </div>`
    this.updatePlayButtons()
  }

  renderOverlay() {
    if (!this.overlayOpen || !this.current) {
      this.backdrop.hidden = true
      this.backdrop.innerHTML = ''
      document.body.classList.remove('np-open')
      return
    }
    document.body.classList.add('np-open')
    this.backdrop.hidden = false
    const song = this.current
    const cover = sizedImageUrl(song.coverUrl || song.album?.picUrl || '', 640)
    const qualityValue = this.getSettings().playbackQuality || 'exhigh'
    const duration = this.duration()
    const time = Math.min(Number(this.audio.currentTime) || 0, duration || 0)
    const cs = this.commentState
    const commentTabLabel = cs.loaded && cs.total ? `评论 ${fmtCount(cs.total)}` : '评论'
    this.backdrop.innerHTML = `
      <section class="np-panel" role="dialog" aria-modal="true" aria-label="正在播放">
        <header class="np-head">
          <div>
            <span class="np-kicker">NOW PLAYING</span>
            <h2 class="np-heading">正在播放</h2>
          </div>
          <div class="np-head-actions">
            <label class="np-quality-pick">播放音质
              <select data-player-quality aria-label="在线播放音质">
                ${QUALITIES.map((quality) => `<option value="${quality.id}" ${quality.id === qualityValue ? 'selected' : ''}>${esc(quality.label)}${LOSSLESS_LEVELS.has(quality.id) ? ' · FLAC' : ''}</option>`).join('')}
              </select>
            </label>
            <button class="np-close" type="button" data-player-action="close" aria-label="关闭正在播放">${icon('close', 19)}</button>
          </div>
        </header>
        <div class="np-body">
          <aside class="np-left">
            <div class="cover np-cover">${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" referrerpolicy="no-referrer">` : ''}</div>
            <div class="np-song">
              <h3 class="np-title">${esc(song.name)}</h3>
              <p class="np-artist">${esc(song.artistNames)}</p>
              <p class="np-album">${song.album?.name ? esc(song.album.name) : '未知专辑'}</p>
              <div class="np-quality-row">
                ${this.info ? this.qualityBadge() : this.error ? '<span class="badge">未播放</span>' : '<span class="badge">解析音源中…</span>'}
                ${this.error ? `<span class="badge badge-accent" title="${esc(this.error)}">播放异常</span>` : ''}
              </div>
            </div>
            <div class="np-controls">
              <button class="np-skip" type="button" data-player-action="prev" aria-label="上一首">${icon('left', 22)}</button>
              <button class="np-play" type="button" data-player-action="toggle" aria-label="播放或暂停">${this.loading ? '<span class="spinner"></span>' : icon(this.playing ? 'pause' : 'play', 26)}</button>
              <button class="np-skip" type="button" data-player-action="next" aria-label="下一首">${icon('right', 22)}</button>
            </div>
            <div class="np-progress">
              <span data-player-current>${fmtTime(time)}</span>
              <input class="player-seek" type="range" min="0" max="${duration || 1}" step="0.1" value="${time}" data-seek aria-label="播放进度">
              <span data-player-duration>${fmtTime(duration)}</span>
            </div>
            ${this.error ? `<p class="np-error">${esc(this.error)}</p>` : ''}
            <div class="np-hint">${icon('shield', 13)} 歌词会随播放自动定位 · 音质以接口实际返回为准</div>
          </aside>
          <section class="np-right">
            <div class="np-tabs" role="tablist" aria-label="歌曲信息">
              <button class="np-tab ${this.tab === 'lyrics' ? 'active' : ''}" type="button" role="tab" aria-selected="${this.tab === 'lyrics'}" data-player-action="tab" data-tab="lyrics">${icon('lyric', 16)} 歌词</button>
              <button class="np-tab ${this.tab === 'comments' ? 'active' : ''}" type="button" role="tab" aria-selected="${this.tab === 'comments'}" data-player-action="tab" data-tab="comments">${icon('comment', 16)} ${commentTabLabel}</button>
            </div>
            <div class="np-content" id="np-content">${this.tab === 'lyrics' ? this.lyricsHtml() : this.commentsHtml()}</div>
          </section>
        </div>
      </section>`
    this.updatePlayButtons()
    this.updateTimeUI()
    if (this.tab === 'lyrics') {
      this.lastLyricIndex = -1
      this.updateActiveLyric()
    }
  }

  lyricsHtml() {
    if (this.lyric.loading) {
      return `<div class="np-loading"><span class="spinner"></span><span>正在加载歌词…</span></div>`
    }
    if (this.lyric.error) {
      return `<div class="np-empty"><span class="empty-icon">${icon('lyric', 22)}</span><h3>歌词加载失败</h3><p>${esc(this.lyric.error)}</p></div>`
    }
    if (!this.lyric.lines.length) {
      return `<div class="np-empty"><span class="empty-icon">${icon('lyric', 22)}</span><h3>这首歌暂时没有歌词</h3><p>可能是纯音乐或网易云未提供歌词。音乐仍可正常播放。</p></div>`
    }
    const lines = this.lyric.lines.map((line, index) => `<p class="np-lyric-line" data-lyric-index="${index}">
      <span class="np-lyric-text">${esc(line.text || line.translation)}</span>
      ${line.text && line.translation ? `<span class="np-lyric-translation">${esc(line.translation)}</span>` : ''}
    </p>`).join('')
    return `<div class="np-lyrics" id="np-lyrics">${lines}</div>`
  }

  commentsHtml() {
    const cs = this.commentState
    if (cs.loading && !cs.loaded) {
      return `<div class="np-loading"><span class="spinner"></span><span>正在加载评论…</span></div>`
    }
    if (cs.error && !cs.loaded) {
      return `<div class="np-empty"><span class="empty-icon">${icon('comment', 22)}</span><h3>评论加载失败</h3><p>${esc(cs.error)}</p><button class="btn btn-sm" type="button" data-player-action="retry-comments">重试</button></div>`
    }
    const hotBlock = cs.hot.length
      ? `<div class="np-comment-section-title">热门评论</div>${cs.hot.map(commentItemHtml).join('')}`
      : ''
    const latestBlock = cs.items.length
      ? `${cs.hot.length ? '<div class="np-comment-section-title">最新评论</div>' : ''}${cs.items.map(commentItemHtml).join('')}`
      : ''
    const emptyBlock = !cs.hot.length && !cs.items.length
      ? `<div class="np-empty compact"><span class="empty-icon">${icon('comment', 22)}</span><h3>还没有评论</h3><p>来写下第一条评论吧。</p></div>`
      : ''
    const moreBlock = cs.more
      ? `<div class="np-comments-more"><button class="btn btn-sm" type="button" data-player-action="load-more-comments" ${cs.loadingMore ? 'disabled' : ''}>${cs.loadingMore ? '<span class="spinner sm"></span> 加载中…' : '加载更多评论'}</button></div>`
      : cs.loaded && (cs.items.length || cs.hot.length)
        ? '<div class="np-comments-end">已经到底了</div>'
        : ''
    const errorBlock = cs.error && cs.loaded ? `<div class="np-comment-error">${esc(cs.error)}</div>` : ''
    const profile = this.getAccount()?.profile
    const composer = profile
      ? `<form class="np-comment-form" id="np-comment-form">
          <div class="np-comment-compose">
            ${commentAvatar(profile)}
            <textarea id="np-comment-input" class="np-comment-input" rows="2" maxlength="140" placeholder="说点什么…" aria-label="评论内容">${esc(cs.draft || '')}</textarea>
          </div>
          <div class="np-comment-form-foot">
            <span class="np-comment-count" id="np-comment-count">${String(cs.draft || '').length}/140</span>
            <button class="btn btn-primary btn-sm" type="submit" ${cs.posting ? 'disabled' : ''}>${cs.posting ? '<span class="spinner sm"></span> 发布中…' : '发布评论'}</button>
          </div>
        </form>`
      : `<div class="np-comment-login">${icon('info', 15)}<span>登录网易云账号后即可发布评论。</span><button class="btn btn-soft btn-sm" type="button" data-player-action="login">去登录</button></div>`
    return `<div class="np-comments">
      <div class="np-comments-scroll" id="np-comments-scroll">
        ${errorBlock}${hotBlock}${latestBlock}${emptyBlock}${moreBlock}
      </div>
      ${composer}
    </div>`
  }

  updatePlayButtons() {
    const markup = this.loading ? '<span class="spinner sm"></span>' : icon(this.playing ? 'pause' : 'play', 19)
    this.root.querySelectorAll('[data-player-action="toggle"]').forEach((button) => {
      button.innerHTML = markup
      button.setAttribute('aria-label', this.playing ? '暂停' : '播放')
    })
    this.bar.classList.toggle('is-playing', this.playing)
  }

  updateTimeUI(forcedTime) {
    if (!this.current) return
    const duration = this.duration()
    let time = forcedTime !== undefined ? Number(forcedTime) : Number(this.audio.currentTime) || 0
    if (!Number.isFinite(time)) time = 0
    time = Math.max(0, Math.min(time, duration || time))
    for (const node of this.root.querySelectorAll('[data-player-current]')) node.textContent = fmtTime(time)
    for (const node of this.root.querySelectorAll('[data-player-duration]')) node.textContent = fmtTime(duration)
    for (const slider of this.root.querySelectorAll('[data-seek]')) {
      slider.max = String(duration || 1)
      if (document.activeElement !== slider || this.seeking) slider.value = String(time)
    }
    this.updateMediaSessionPosition(time)
  }

  // -----------------------------------------------------------------------
  // Media Session
  // -----------------------------------------------------------------------

  /**
   * Register action handlers before any song is loaded. Bluetooth headsets and
   * system media keys deliver play/pause/next/previous as Media Session
   * actions, so the handlers must be explicit (a "play" action must never
   * toggle into pause) and must exist even if the user presses a headset
   * button before the first song starts.
   */
  initMediaSession() {
    if (!('mediaSession' in navigator)) return
    const session = navigator.mediaSession
    const set = (action, handler) => {
      try {
        session.setActionHandler(action, handler)
      } catch {
        // Browsers ignore actions they do not support.
      }
    }
    set('play', () => this.resumePlayback())
    set('pause', () => {
      if (this.audio.getAttribute('src')) this.audio.pause()
    })
    set('stop', () => {
      if (this.current) this.audio.pause()
    })
    set('previoustrack', () => this.prev())
    set('nexttrack', () => this.next())
    set('seekbackward', (details) => {
      const offset = Number(details?.seekOffset) || 10
      this.seek((Number(this.audio.currentTime) || 0) - offset)
    })
    set('seekforward', (details) => {
      const offset = Number(details?.seekOffset) || 10
      this.seek((Number(this.audio.currentTime) || 0) + offset)
    })
    set('seekto', (details) => {
      if (details?.seekTime != null) this.seek(details.seekTime)
    })
  }

  setMediaSession(song) {
    if (!('mediaSession' in navigator)) return
    try {
      const cover = sizedImageUrl(song.coverUrl || song.album?.picUrl || '', 512)
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: song.name,
          artist: song.artistNames,
          album: song.album?.name || '',
          artwork: cover ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }] : [],
        })
      }
      this.updateMediaSessionState()
    } catch {
      // Media Session is a progressive enhancement.
    }
  }

  clearMediaSession() {
    if (!('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.metadata = null
      navigator.mediaSession.playbackState = 'none'
      if (typeof navigator.mediaSession.setPositionState === 'function') {
        navigator.mediaSession.setPositionState()
      }
    } catch {
      // ignore
    }
  }

  updateMediaSessionState() {
    if (!('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.playbackState = this.current ? (this.playing ? 'playing' : 'paused') : 'none'
    } catch {
      // ignore
    }
    this.updateMediaSessionPosition()
  }

  /** Keep the lockscreen/OS progress bar in sync with the audio element. */
  updateMediaSessionPosition(forcedTime) {
    if (!('mediaSession' in navigator) || !this.current) return
    const session = navigator.mediaSession
    if (typeof session.setPositionState !== 'function') return
    const duration = this.duration()
    if (!Number.isFinite(duration) || duration <= 0) return
    let position = forcedTime !== undefined ? Number(forcedTime) : Number(this.audio.currentTime) || 0
    if (!Number.isFinite(position) || position < 0) position = 0
    position = Math.min(position, duration)
    try {
      session.setPositionState({
        duration,
        playbackRate: Number(this.audio.playbackRate) || 1,
        position,
      })
    } catch {
      // ignore invalid state (for example while the media is being replaced)
    }
  }

  // -----------------------------------------------------------------------
  // Event handlers
  // -----------------------------------------------------------------------
  handleClick(event) {
    if (event.target?.id === 'np-backdrop') {
      this.closeOverlay()
      return
    }
    const actionEl = event.target.closest?.('[data-player-action]')
    if (!actionEl) return
    const action = actionEl.dataset.playerAction
    switch (action) {
      case 'toggle':
        this.togglePlay()
        break
      case 'prev':
        this.prev()
        break
      case 'next':
        this.next()
        break
      case 'open':
        this.openOverlay('lyrics')
        break
      case 'close':
        this.closeOverlay()
        break
      case 'lyrics':
        this.openOverlay('lyrics')
        break
      case 'comments':
        this.openOverlay('comments')
        break
      case 'tab':
        this.setTab(actionEl.dataset.tab)
        break
      case 'load-more-comments':
        this.loadComments({ reset: false })
        break
      case 'retry-comments':
        this.loadComments({ reset: true })
        break
      case 'login':
        this.closeOverlay()
        this.onRequireLogin?.()
        break
      default:
        break
    }
  }

  handleInput(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.matches('[data-seek]')) {
      this.seeking = true
      this.seekingTime = Number(target.value) || 0
      this.updateTimeUI(this.seekingTime)
      this.updateActiveLyric(this.seekingTime)
      return
    }
    if (target.id === 'np-comment-input') {
      this.commentState.draft = target.value
      const counter = this.root.querySelector('#np-comment-count')
      if (counter) counter.textContent = `${target.value.length}/140`
    }
  }

  handleChange(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.matches('[data-seek]')) {
      this.seeking = false
      const value = Number(target.value) || 0
      if (this.audio.getAttribute('src')) {
        try {
          this.audio.currentTime = value
        } catch {
          // ignore
        }
      }
      this.updateTimeUI(value)
      this.updateActiveLyric(value)
      this.seekingTime = null
      return
    }
    if (target.matches('[data-player-quality]')) {
      this.changePlaybackQuality(target.value)
    }
  }

  handleSubmit(event) {
    if (event.target?.id === 'np-comment-form') {
      event.preventDefault()
      this.submitComment()
    }
  }
}

export { fmtTime }
