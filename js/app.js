import { icon } from './icons.js'
import {
  APP_VERSION,
  LOSSLESS_LEVELS,
  QUALITIES,
  clamp,
  esc,
  extractLyrics,
  extractNeteaseUrl,
  filenameFromTemplate,
  fmtBytes,
  fmtCount,
  fmtDate,
  fmtDuration,
  httpsUrl,
  normalizeBaseUrl,
  normalizeCookieInput,
  normalizeSong,
  parseNeteaseUrl,
  qualityById,
  sizedImageUrl,
  typeLabel,
  uid as makeUid,
  hasAuthCookie,
} from './util.js'
import { NcmClient, ApiError, vipLabel } from './api.js'
import { DownloadManager } from './queue.js'
import { Player } from './player.js'
import { saveFileSmart } from './files.js'

const CONFIG = window.YUNSHI_CONFIG || {}
const STORAGE = {
  settings: 'yunshi.settings.v1',
  session: 'yunshi.session.v1',
  queue: 'yunshi.queue.v1',
}
const PAGE_SIZE = 30
const DEFAULT_TEMPLATE = '{artists} - {title}'
const SEARCH_TYPES = {
  songs: { label: '单曲', apiType: 1, countKey: 'songs', icon: 'music' },
  playlists: { label: '歌单', apiType: 1000, countKey: 'playlists', icon: 'playlist' },
  albums: { label: '专辑', apiType: 10, countKey: 'albums', icon: 'album' },
  artists: { label: '艺人', apiType: 100, countKey: 'artists', icon: 'artist' },
}
const HOT_PLAYLISTS = [
  { name: '热歌榜', desc: '此刻大家都在听', id: '3778678', rank: '01' },
  { name: '新歌榜', desc: '新鲜发行，每日更新', id: '3779629', rank: '02' },
  { name: '飙升榜', desc: '热度上涨最快的歌', id: '19723756', rank: '03' },
]
const EXAMPLE_SONG = normalizeSong({
  id: '186016',
  name: '晴天',
  ar: [{ name: '周杰伦' }],
  al: { name: '叶惠美', picUrl: '' },
  dt: 269000,
  publishTime: 1059676800000,
})

function readJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function loadSettings() {
  const defaults = {
    apiBase: normalizeBaseUrl(CONFIG.apiBase || ''),
    quality: QUALITIES.some((quality) => quality.id === CONFIG.defaultQuality) ? CONFIG.defaultQuality : 'lossless',
    playbackQuality: 'exhigh',
    concurrency: 2,
    embedMeta: true,
    embedCover: true,
    embedLyrics: true,
    sidecarLyrics: false,
    sidecarCover: false,
    includeTranslation: false,
    filenameTemplate: DEFAULT_TEMPLATE,
    saveMode: 'browser',
  }
  const saved = readJson(STORAGE.settings, {}) || {}
  const settings = { ...defaults, ...saved }
  settings.apiBase = normalizeBaseUrl(settings.apiBase || defaults.apiBase)
  if (!QUALITIES.some((quality) => quality.id === settings.quality)) settings.quality = defaults.quality
  if (!QUALITIES.some((quality) => quality.id === settings.playbackQuality)) settings.playbackQuality = defaults.playbackQuality
  settings.concurrency = clamp(Number(settings.concurrency) || 2, 1, 4)
  if (!settings.filenameTemplate) settings.filenameTemplate = DEFAULT_TEMPLATE
  if (settings.saveMode !== 'folder') settings.saveMode = 'browser'
  settings.embedMeta = settings.embedMeta !== false
  settings.embedCover = settings.embedCover !== false
  settings.embedLyrics = settings.embedLyrics !== false
  settings.sidecarLyrics = Boolean(settings.sidecarLyrics)
  settings.sidecarCover = Boolean(settings.sidecarCover)
  settings.includeTranslation = Boolean(settings.includeTranslation)
  return settings
}

function avatarHtml(profile, size = '') {
  const nickname = String(profile?.nickname || profile?.userName || '')
  const initial = nickname ? Array.from(nickname)[0] : ''
  const img = sizedImageUrl(profile?.avatarUrl || '', size === 'lg' ? 180 : 96)
  const fallback = initial ? esc(initial) : icon('artist', size === 'lg' ? 30 : 16)
  return `<span class="avatar ${size}"><span aria-hidden="true">${fallback}</span>${
    img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''
  }</span>`
}

function qualitySelectHtml(selected, extraClass = '') {
  return `<label class="quality-pick ${extraClass}" title="下载音质">
    <span class="quality-pick-label">音质</span>
    <select data-quality-select aria-label="下载音质">
      ${QUALITIES.map((quality) => `<option value="${quality.id}" ${quality.id === selected ? 'selected' : ''}>${esc(quality.label)}</option>`).join('')}
    </select>
  </label>`
}

function qualityPill(quality) {
  return `<span class="badge ${LOSSLESS_LEVELS.has(quality.id) ? 'badge-accent' : ''}">${esc(quality.label)}${LOSSLESS_LEVELS.has(quality.id) ? ' · FLAC' : ''}</span>`
}

function vipBadgeFor(profile) {
  const label = vipLabel(profile)
  if (!label) return ''
  return `<span class="badge badge-vip" title="会员状态来自网易云接口返回">${esc(label)}</span>`
}

function feeBadges(song) {
  const fee = Number(song?.fee)
  if (fee === 1 || fee === 8) return '<span class="badge badge-vip" title="该歌曲可能需要会员或购买">VIP</span>'
  if (fee === 4) return '<span class="badge" title="数字专辑">专辑</span>'
  return ''
}

function songRowHtml(song, { selectable = false, checked = false, showAlbum = true } = {}) {
  const photo = sizedImageUrl(song.coverUrl || song.album?.picUrl || '', 240)
  const albumName = song.album?.name || '未知专辑'
  const albumLink = song.album?.id
    ? `<a href="#/entity/album/${esc(song.album.id)}" title="打开专辑：《${esc(albumName)}》">${esc(albumName)}</a>`
    : esc(albumName)
  return `<div class="song-row ${selectable ? 'selectable' : ''}" data-song-row="${esc(song.id)}">
    ${selectable ? `<label class="song-check"><input type="checkbox" class="song-checkbox song-select" data-song-select="${esc(song.id)}" ${checked ? 'checked' : ''} aria-label="选择《${esc(song.name)}》"></label>` : ''}
    <div class="cover song-cover">${photo ? `<img class="cover-img" src="${esc(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>
    <div class="song-main">
      <div class="song-title-line">
        <span class="song-title" title="${esc(song.name)}">${esc(song.name)}</span>
        ${feeBadges(song)}
      </div>
      <div class="song-artists" title="${esc(song.artistNames)}">${esc(song.artistNames)}</div>
    </div>
    ${showAlbum ? `<div class="song-album">${albumLink}</div>` : ''}
    <div class="song-duration">${song.duration ? fmtDuration(song.duration) : ''}</div>
    <div class="song-actions">
      <button class="icon-btn play" type="button" data-action="play-song" data-id="${esc(song.id)}" title="在线播放" aria-label="在线播放《${esc(song.name)}》">${icon('play', 15)}</button>
      <button class="btn btn-soft btn-sm" type="button" data-action="download-song" data-id="${esc(song.id)}" title="按当前音质下载这首歌">
        ${icon('download', 15)}<span class="btn-label">下载</span>
      </button>
      <button class="icon-btn primary" type="button" data-action="save-lyric" data-id="${esc(song.id)}" title="单独保存歌词" aria-label="保存《${esc(song.name)}》的歌词">${icon('lyric', 17)}</button>
      <button class="icon-btn primary" type="button" data-action="save-cover" data-id="${esc(song.id)}" title="单独保存封面" aria-label="保存《${esc(song.name)}》的封面">${icon('image', 17)}</button>
    </div>
  </div>`
}

function songHeadHtml({ selectable = false, showAlbum = true } = {}) {
  return `<div class="song-head ${selectable ? 'selectable' : ''}">
    ${selectable ? '<span></span>' : ''}
    <span></span>
    <span>歌曲</span>
    ${showAlbum ? '<span>专辑</span>' : ''}
    <span class="song-duration">时长</span>
    <span></span>
  </div>`
}

function searchTabHtml(type, active, counts, queryPresent) {
  const def = SEARCH_TYPES[type]
  const count = counts ? Number(counts[def.countKey] || 0) : 0
  return `<button class="tab ${active === type ? 'active' : ''}" type="button" role="tab" aria-selected="${active === type}" data-action="search-tab" data-type="${type}">
    ${icon(def.icon, 15)} ${def.label}${queryPresent && count > 0 ? `<span class="tab-count">${fmtCount(count)}</span>` : ''}
  </button>`
}

function searchHash(query, type, page = 1) {
  return `#/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(type)}&page=${page}`
}

function parseHash(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '')
  const [pathPart, queryPart = ''] = raw.split('?')
  const parts = pathPart.split('/').filter(Boolean)
  const params = new URLSearchParams(queryPart)
  const name = parts[0] || 'search'
  if (name === 'entity') {
    const type = parts[1] || 'song'
    const id = parts[2] || ''
    return ['song', 'playlist', 'album', 'artist'].includes(type) && /^\d+$/.test(id)
      ? { name: 'entity', type, id }
      : { name: 'search', q: '', type: 'songs', page: 1 }
  }
  if (name === 'tool' || name === 'queue' || name === 'settings') return { name }
  const q = params.get('q') || ''
  let type = params.get('type') || 'songs'
  if (!SEARCH_TYPES[type]) type = 'songs'
  const page = Math.max(1, Number(params.get('page')) || 1)
  return { name: 'search', q, type, page }
}

function routeTitle(route, entity) {
  if (route.name === 'search') return route.q ? `搜索「${route.q}」 · 云拾` : '云拾 · 网易云音乐搜索与下载'
  if (route.name === 'queue') return '下载队列 · 云拾'
  if (route.name === 'tool') return '歌词与封面 · 云拾'
  if (route.name === 'settings') return '设置 · 云拾'
  if (route.name === 'entity') {
    if (entity?.data) {
      if (route.type === 'song') return `${entity.data.name} · 云拾`
      if (route.type === 'playlist') return `${entity.data.name} · 云拾`
      if (route.type === 'album') return `${entity.data.name} · 云拾`
      if (route.type === 'artist') return `${entity.data.name} · 云拾`
    }
    return `${typeLabel(route.type)} · 云拾`
  }
  return '云拾'
}

function taskStatusInfo(task) {
  if (task.status === 'queued') return { label: '排队中', className: 'queued' }
  if (task.status === 'downloading') return { label: task.phase || '下载中', className: 'active' }
  if (task.status === 'done') return { label: '已完成', className: 'done' }
  if (task.status === 'error') return { label: '下载失败', className: 'error' }
  if (task.status === 'canceled') return { label: '已取消', className: 'canceled' }
  return { label: task.status, className: '' }
}

function statusChip(task) {
  const info = taskStatusInfo(task)
  return `<span class="status-chip ${info.className}">${esc(info.label)}</span>`
}

function mediaImage(url, iconName = 'music') {
  const src = sizedImageUrl(url || '', 360)
  if (!src) return `<div class="entity-cover-fallback">${icon(iconName, 42)}</div>`
  return `<img class="cover-img" src="${esc(src)}" alt="" loading="eager" fetchpriority="high" referrerpolicy="no-referrer">`
}

function debounce(fn, ms) {
  let timer = null
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

class App {
  constructor() {
    this.state = {
      settings: loadSettings(),
      apiStatus: 'checking',
      apiKind: '',
      cookie: '',
      account: null,
      route: null,
      lastSearchHash: '#/search',
      lastSearchType: 'songs',
      searchKey: '',
      search: { loading: false, error: '', data: null },
      entity: null,
      entityToken: 0,
      tool: this.emptyTool(),
      dirHandle: null,
      installPrompt: null,
      searchSeq: 0,
      modalOpen: false,
      modalToken: 0,
      modalTimer: null,
      quickBusy: new Set(),
      notifiedErrors: new Set(),
      notifiedWarnings: new Set(),
      lastQueueStats: null,
    }
    this.view = document.getElementById('view')
    this.modalRoot = document.getElementById('modal-root')
    this.toastRoot = document.getElementById('toasts')
    this.notifiedErrors = this.state.notifiedErrors
    this.notifiedWarnings = this.state.notifiedWarnings
    this.client = new NcmClient(this.state.settings.apiBase)

    this.persistQueueDebounced = debounce(() => this.persistQueue(), 350)
    this.manager = new DownloadManager({
      getClient: () => this.client,
      getSettings: () => this.state.settings,
      getDirectory: () => (this.state.settings.saveMode === 'folder' ? this.state.dirHandle : null),
    })
    this.manager.addEventListener('change', () => this.onQueueChange())
    this.manager.addEventListener('progress', (event) => this.onTaskProgress(event.detail.task))
    this.queueRenderQueued = false

    this.player = new Player({
      root: document.getElementById('player-root'),
      getClient: () => this.client,
      getSettings: () => this.state.settings,
      getAccount: () => this.state.account,
      setPlaybackQuality: (value) => this.setPlaybackQuality(value),
      onRequireLogin: () => {
        this.player.closeOverlay()
        this.toast('登录网易云账号后才能发布评论。', 'info')
        if (location.hash !== '#/settings') location.hash = '#/settings'
      },
      toast: (message, type, duration) => this.toast(message, type, duration),
    })
  }

  emptyTool() {
    return {
      input: '',
      items: [],
      selected: new Set(),
      options: { lyrics: true, cover: true, translation: false },
      loading: false,
      busy: false,
      error: '',
    }
  }

  // -----------------------------------------------------------------------
  // Boot
  // -----------------------------------------------------------------------
  async init() {
    this.restoreSession()
    this.manager.hydrate(readJson(STORAGE.queue, []) || [])
    this.prefillHeaderQuality()
    this.renderShellAccount()
    this.renderSidebarStatus()
    this.bindGlobalEvents()
    this.setupPwa()

    // Restore cache of the last queue error notifications so old errors do
    // not re-toast after a reload.
    for (const task of this.manager.tasks) {
      if (task.status === 'error') this.notifiedErrors.add(task.uid)
      if (task.warning) this.notifiedWarnings.add(task.uid)
    }
    this.state.lastQueueStats = this.manager.stats()
    this.updateQueueBadges()

    await this.detectAndConnect()

    if (!location.hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}#/search`)
    }
    await this.handleRoute({ initial: true })

    if (this.state.cookie && this.client.base) this.validateSession().catch(() => {})
    this.manager.pump()

    // Avoid surprising navigation away while downloads are still running.
    window.addEventListener('beforeunload', (event) => {
      if (this.manager.stats().downloading > 0) {
        event.preventDefault()
        event.returnValue = ''
      }
    })
  }

  async detectAndConnect() {
    const state = this.state
    if (state.settings.apiBase) {
      this.client = new NcmClient(state.settings.apiBase, { cookie: state.cookie })
      state.apiStatus = 'checking'
      this.renderSidebarStatus()
      // Do not block first paint on an unreachable saved endpoint.
      this.refreshApiStatus().catch(() => {})
      return
    }
    const candidates = []
    if (/^https?:$/.test(location.protocol)) {
      try {
        candidates.push(new URL('./api', location.href).href.replace(/\/+$/, ''))
        const originApi = `${location.origin}/api`
        if (!candidates.includes(originApi)) candidates.push(originApi)
      } catch {
        // ignore
      }
    }
    for (const base of candidates) {
      try {
        const response = await fetch(`${base}/health`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(4000),
        })
        if (!response.ok) continue
        const data = await response.json().catch(() => null)
        if (data?.ok && data.service === 'yunshi-api') {
          state.settings.apiBase = base
          this.persistSettings()
          this.client = new NcmClient(base, { cookie: state.cookie })
          state.apiStatus = 'ok'
          state.apiKind = 'yunshi'
          this.renderSidebarStatus()
          if (this.state.route?.name === 'settings') this.renderSettings()
          return
        }
      } catch {
        // try the next candidate
      }
    }
    this.client = new NcmClient('', { cookie: state.cookie })
    state.apiStatus = 'none'
    this.renderSidebarStatus()
  }

  restoreSession() {
    const saved = readJson(STORAGE.session, null)
    if (!saved || !saved.cookie || !hasAuthCookie(saved.cookie)) return
    this.state.cookie = normalizeCookieInput(saved.cookie)
    this.state.account = saved.profile ? { profile: saved.profile, account: saved.account || null } : null
    this.client = new NcmClient(this.state.settings.apiBase, { cookie: this.state.cookie })
  }

  persistSettings() {
    writeJson(STORAGE.settings, this.state.settings)
  }

  persistSession() {
    if (!this.state.cookie) {
      localStorage.removeItem(STORAGE.session)
      return
    }
    writeJson(STORAGE.session, {
      cookie: this.state.cookie,
      profile: this.state.account?.profile || null,
      account: this.state.account?.account || null,
    })
  }

  persistQueue() {
    const all = this.manager.serialize()
    let keep = all
    if (all.length > 600) {
      const active = all.filter((task) => !['done', 'error', 'canceled'].includes(task.status))
      const finished = all.filter((task) => ['done', 'error', 'canceled'].includes(task.status)).slice(-400)
      keep = [...active, ...finished]
    }
    const ok = writeJson(STORAGE.queue, keep)
    if (!ok) {
      // Never let localStorage pressure break downloads; just keep in memory.
      console.warn('[yunshi] 无法持久化下载队列，可能是本地存储空间不足。')
    }
  }

  // -----------------------------------------------------------------------
  // Shell
  // -----------------------------------------------------------------------
  prefillHeaderQuality() {
    const header = document.getElementById('header-quality')
    if (!header) return
    header.innerHTML = QUALITIES.map((quality) => `<option value="${quality.id}">${esc(quality.label)}</option>`).join('')
    header.value = this.state.settings.quality
  }

  syncQualityControls() {
    const value = this.state.settings.quality
    document.querySelectorAll('[data-quality-select]').forEach((select) => {
      select.value = value
    })
    document.querySelectorAll('[data-quality-radio]').forEach((radio) => {
      radio.checked = radio.value === value
    })
  }

  renderShellAccount() {
    const profile = this.state.account?.profile || null
    const vip = vipBadgeFor(profile)
    const name = profile?.nickname || (this.state.cookie ? '账号验证中…' : '未登录')
    const sidebar = document.getElementById('sidebar-account')
    if (sidebar) {
      sidebar.innerHTML = `<div class="side-account">
        <div class="side-account-main">
          ${avatarHtml(profile, 'sm')}
          <div class="side-account-text">
            <div class="side-account-name">${esc(name)}</div>
            <div class="side-account-tier">${profile ? `${vip || '已登录'}${profile.userId ? ` · ID ${esc(profile.userId)}` : ''}` : '登录后使用会员音质'}</div>
          </div>
        </div>
        <a class="side-account-link" href="#/settings">${profile ? '管理账号与会员' : '登录 / 导入 Cookie'}</a>
      </div>`
    }
    const header = document.getElementById('header-account')
    if (header) {
      header.innerHTML = `${avatarHtml(profile)}<span class="topbar-account-name">${esc(name)}</span>${vip}`
      header.title = profile ? `已登录：${profile.nickname}` : '登录或导入账号'
    }
  }

  renderSidebarStatus() {
    const el = document.getElementById('sidebar-status')
    if (!el) return
    const status = this.state.apiStatus
    let cls = ''
    let text = '正在检测 API…'
    if (status === 'ok') {
      cls = 'ok'
      text = this.state.apiKind === 'yunshi' ? 'API 已连接 · 云拾网关' : 'API 已连接'
    } else if (status === 'bad') {
      cls = 'bad'
      text = 'API 连接异常 · 前往设置'
    } else if (status === 'none') {
      cls = 'warn'
      text = '尚未配置 API · 前往设置'
    }
    el.innerHTML = `<span class="status-dot ${cls}"></span><span>${text}</span>`
    if (status === 'bad' || status === 'none') {
      el.style.cursor = 'pointer'
      el.onclick = () => {
        location.hash = '#/settings'
      }
    } else {
      el.style.cursor = ''
      el.onclick = null
    }
  }

  updateInstallButton() {
    const btn = document.getElementById('install-btn')
    if (!btn) return
    btn.hidden = !this.state.installPrompt
  }

  setupPwa() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('./sw.js')
          .then((registration) => {
            registration.addEventListener('updatefound', () => {
              const newWorker = registration.installing
              if (!newWorker) return
              newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                  this.toast('新版本已就绪，刷新页面后生效。', 'info', 5000)
                }
              })
            })
          })
          .catch((error) => console.warn('[yunshi] Service Worker 注册失败', error))
      })
    }
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault()
      this.state.installPrompt = event
      this.updateInstallButton()
    })
    window.addEventListener('appinstalled', () => {
      this.state.installPrompt = null
      this.updateInstallButton()
      this.toast('云拾已安装到设备。', 'success')
    })
  }

  // -----------------------------------------------------------------------
  // API / session
  // -----------------------------------------------------------------------
  async refreshApiStatus() {
    if (!this.client.base) {
      this.state.apiStatus = 'none'
      this.renderSidebarStatus()
      return
    }
    const previous = this.state.apiStatus
    this.state.apiStatus = 'checking'
    this.renderSidebarStatus()
    const result = await this.client.health()
    this.state.apiStatus = result.ok ? 'ok' : 'bad'
    this.state.apiKind = result.ok ? result.kind : ''
    this.renderSidebarStatus()
    if (previous !== 'checking' || !result.ok) {
      // Reflect the new state on views that show API hints.
      if (this.state.route?.name === 'settings') this.renderSettings()
      else if (this.state.route?.name === 'search' && !this.state.route.q) this.renderDiscover()
    } else if (this.state.route?.name === 'search' && !this.state.route.q) {
      this.renderDiscover()
    }
  }

  async acceptCookie(rawCookie) {
    const cookie = normalizeCookieInput(rawCookie)
    if (!hasAuthCookie(cookie)) {
      throw new ApiError('未找到有效的 MUSIC_U，请检查 Cookie 是否完整。')
    }
    if (!this.state.settings.apiBase) {
      throw new ApiError('请先在「设置」中连接 API 网关。')
    }
    const tester = new NcmClient(this.state.settings.apiBase, { cookie })
    const result = await tester.account()
    if (!result.loggedIn || !result.profile) {
      throw new ApiError('Cookie 无效或已过期，请重新获取后重试。')
    }
    const profile = { ...result.profile }
    if (!profile.vipType && result.account?.vipType) profile.vipType = result.account.vipType
    this.state.cookie = cookie
    this.state.account = { profile, account: result.account || null }
    this.client = new NcmClient(this.state.settings.apiBase, { cookie })
    this.persistSession()
    this.renderShellAccount()
    if (this.state.route?.name === 'settings') this.renderSettings()
    return { profile, account: result.account, vipLabel: vipLabel(profile) }
  }

  clearSession() {
    this.state.cookie = ''
    this.state.account = null
    localStorage.removeItem(STORAGE.session)
    this.client = new NcmClient(this.state.settings.apiBase)
    this.renderShellAccount()
    if (this.state.route?.name === 'settings') this.renderSettings()
  }

  async validateSession({ manual = false } = {}) {
    if (!this.state.cookie) {
      if (manual) this.toast('当前尚未登录。', 'info')
      return false
    }
    if (!this.client.base) {
      if (manual) this.toast('请先连接 API 网关。', 'error')
      return false
    }
    try {
      const result = await this.client.account()
      if (!result.loggedIn || !result.profile) {
        this.clearSession()
        if (manual) this.toast('登录状态已失效，请重新登录。', 'error')
        else this.toast('登录状态已过期，请重新登录。', 'error')
        return false
      }
      const profile = { ...result.profile }
      if (!profile.vipType && result.account?.vipType) profile.vipType = result.account.vipType
      this.state.account = { profile, account: result.account || null }
      this.persistSession()
      this.renderShellAccount()
      if (this.state.route?.name === 'settings') this.renderSettings()
      if (manual) this.toast(`账号状态有效：${profile.nickname}`, 'success')
      return true
    } catch (error) {
      // A network/API error is not proof that the cookie is invalid.
      if (manual) this.toast(`校验失败：${error.message}`, 'error')
      return false
    }
  }

  async applyApiBase(inputValue) {
    const base = normalizeBaseUrl(inputValue)
    if (!base) throw new ApiError('请输入有效的 API 地址（http:// 或 https://）。')
    const temp = new NcmClient(base)
    const result = await temp.health()
    if (!result.ok) throw new ApiError(result.error || '无法连接该 API 网关。')
    this.state.settings.apiBase = base
    this.persistSettings()
    this.client = new NcmClient(base, { cookie: this.state.cookie })
    this.state.apiStatus = 'ok'
    this.state.apiKind = result.kind
    this.renderSidebarStatus()
    this.syncQualityControls()
  }

  // -----------------------------------------------------------------------
  // Routing
  // -----------------------------------------------------------------------
  async handleRoute({ initial = false, force = false } = {}) {
    const previous = this.state.route
    if (previous?.name === 'search') {
      this.state.lastSearchHash = previous.q
        ? searchHash(previous.q, previous.type, previous.page)
        : '#/search'
    }
    const route = parseHash(location.hash)
    this.state.route = route
    if (this.player?.overlayOpen) {
      const changed =
        !previous ||
        previous.name !== route.name ||
        previous.type !== route.type ||
        previous.id !== route.id ||
        previous.q !== route.q ||
        previous.page !== route.page
      if (changed) this.player.closeOverlay()
    }
    const navName = route.name === 'entity' ? 'search' : route.name
    document.querySelectorAll('[data-nav]').forEach((item) => {
      const active = item.dataset.nav === navName
      item.classList.toggle('active', active)
      if (item.classList.contains('nav-item') || item.classList.contains('bottom-item')) {
        if (active) item.setAttribute('aria-current', 'page')
        else item.removeAttribute('aria-current')
      }
    })

    if (route.name === 'search') {
      this.state.lastSearchType = route.type
      this.state.lastSearchHash = route.q ? searchHash(route.q, route.type, route.page) : '#/search'
      this.setSearchInput(route.q)
      if (!route.q) {
        this.state.search = { loading: false, error: '', data: null }
        this.state.searchKey = ''
        document.title = routeTitle(route)
        this.renderDiscover()
        return
      }
      const key = `${route.q}\u0001${route.type}\u0001${route.page}`
      if (!force && key === this.state.searchKey && this.state.search.data) {
        document.title = routeTitle(route)
        this.renderSearch()
        return
      }
      await this.loadSearch(route)
      return
    }

    if (route.name === 'entity') {
      document.title = routeTitle(route)
      await this.loadEntity(route.type, route.id, { force })
      return
    }

    if (route.name === 'queue') {
      document.title = routeTitle(route)
      this.renderQueueView()
      return
    }

    if (route.name === 'tool') {
      document.title = routeTitle(route)
      this.renderTool()
      return
    }

    if (route.name === 'settings') {
      document.title = routeTitle(route)
      this.renderSettings()
      return
    }

    if (!initial) window.scrollTo({ top: 0, behavior: 'auto' })
  }

  setSearchInput(value) {
    const input = document.getElementById('search-input')
    const clear = document.getElementById('search-clear')
    if (input && input.value !== value) input.value = value
    if (clear) clear.hidden = !value
  }

  syncSearchClear() {
    const input = document.getElementById('search-input')
    const clear = document.getElementById('search-clear')
    if (input && clear) clear.hidden = !input.value
  }

  // -----------------------------------------------------------------------
  // Search & discover
  // -----------------------------------------------------------------------
  async handleSearchSubmit(event) {
    event.preventDefault()
    const input = document.getElementById('search-input')
    const raw = (input?.value || '').trim()
    if (!raw) {
      location.hash = '#/search'
      return
    }
    const embeddedUrl = extractNeteaseUrl(raw)
    if (embeddedUrl) {
      let parsed = parseNeteaseUrl(embeddedUrl)
      if (!parsed && /163cn\.tv/i.test(embeddedUrl)) {
        try {
          if (!this.client.base) throw new ApiError('请先在「设置」中连接 API 网关。')
          const resolved = await this.client.resolveLink(embeddedUrl)
          parsed = parseNeteaseUrl(resolved)
        } catch (error) {
          this.toast(`短链接解析失败：${error.message}`, 'error')
          return
        }
      }
      if (parsed) {
        this.setSearchInput('')
        location.hash = `#/entity/${parsed.type}/${parsed.id}`
        return
      }
      this.toast('只支持网易云音乐链接，已按关键词搜索。', 'info')
    }
    const hash = searchHash(raw, this.state.lastSearchType || 'songs', 1)
    if (location.hash === hash) {
      await this.loadSearch({ name: 'search', q: raw, type: this.state.lastSearchType || 'songs', page: 1 }, { force: true })
    } else {
      location.hash = hash
    }
  }

  async handleLinkSubmit(event) {
    event.preventDefault()
    const input = document.getElementById('link-input')
    const raw = (input?.value || '').trim()
    if (!raw) {
      this.toast('请输入网易云链接或数字 ID。', 'info')
      return
    }
    const embeddedUrl = extractNeteaseUrl(raw)
    if (embeddedUrl) {
      let parsed = parseNeteaseUrl(embeddedUrl)
      if (!parsed && /163cn\.tv/i.test(embeddedUrl)) {
        try {
          if (!this.client.base) throw new ApiError('请先连接 API 网关。')
          parsed = parseNeteaseUrl(await this.client.resolveLink(embeddedUrl))
        } catch (error) {
          this.toast(`短链接解析失败：${error.message}`, 'error')
          return
        }
      }
      if (parsed) {
        location.hash = `#/entity/${parsed.type}/${parsed.id}`
        return
      }
      this.toast('未能识别该链接中的音乐信息。', 'error')
      return
    }
    if (/^\d+$/.test(raw)) {
      const type = document.getElementById('link-type')?.value || 'song'
      location.hash = `#/entity/${type}/${raw}`
      return
    }
    this.toast('请输入带 ID 的网易云链接，或直接输入数字 ID。', 'info')
  }

  async loadSearch(route, { force = false } = {}) {
    const { q, type, page } = route
    if (!q) return
    if (!SEARCH_TYPES[type]) return
    const seq = ++this.state.searchSeq
    const key = `${q}\u0001${type}\u0001${page}`
    this.state.searchKey = key
    this.state.search = { loading: true, error: '', data: null }
    this.setSearchInput(q)
    document.title = routeTitle(route)
    this.renderSearch()
    try {
      if (!this.client.base) throw new ApiError('尚未配置 API 网关，请前往「设置」连接 API。')
      const def = SEARCH_TYPES[type]
      const data = await this.client.search(q, def.apiType, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      if (seq !== this.state.searchSeq) return
      for (const song of data.songs) this.cacheSong(song)
      this.state.search = { loading: false, error: '', data }
      if (this.state.route?.name === 'search') this.renderSearch()
    } catch (error) {
      if (seq !== this.state.searchSeq) return
      this.state.search = { loading: false, error: error.message || '搜索失败', data: null }
      if (this.state.route?.name === 'search') this.renderSearch()
      if (/无法连接 API|API 请求超时|配置 API/.test(error.message || '')) {
        this.state.apiStatus = 'bad'
        this.renderSidebarStatus()
      }
    }
  }

  cacheSong(song) {
    if (song?.id) this.cache = this.cache || new Map()
    if (song?.id) this.cache.set(String(song.id), song)
  }

  getSongFromCache(id) {
    return this.cache?.get(String(id)) || null
  }

  getPlaybackQueue(id) {
    const route = this.state.route
    let list = []
    if (route?.name === 'entity') list = this.getEntityTracks()
    else if (route?.name === 'search') list = this.state.search.data?.songs || []
    let index = list.findIndex((song) => String(song.id) === String(id))
    if (index < 0) {
      const song = this.getSongFromCache(id)
      if (song) {
        list = [song, ...list]
        index = 0
      }
    }
    return { list, index }
  }

  renderDiscover() {
    const state = this.state
    const disconnected = state.apiStatus === 'bad' || state.apiStatus === 'none' || !state.settings.apiBase
    const statusNotice = disconnected
      ? `<div class="notice" style="margin-bottom:18px">
          ${icon('info', 18)}
          <div style="flex:1">
            <strong>${state.settings.apiBase ? 'API 网关暂时无法连接' : '先连接 API 网关'}</strong>
            <p>搜索、解析与下载都需要一个 API 网关来处理跨域和登录 Cookie。可运行仓库自带的 <code>node server.mjs</code>，或部署自带的 Cloudflare Worker 后在设置中填入地址。</p>
          </div>
          <a class="btn btn-sm notice-action" href="#/settings">前往设置</a>
        </div>`
      : ''
    const profile = state.account?.profile
    const heroNote = profile
      ? `已登录 ${esc(profile.nickname)}${vipBadgeFor(profile) ? ` · ${vipLabel(profile)}` : ''}。无损及以上音质会严格校验 FLAC 格式。`
      : '无损及以上音质需要登录具备相应权益的账号；可在「设置」中扫码登录或导入 Cookie。'
    const charts = HOT_PLAYLISTS.map(
      (chart) => `<a class="quick-card" href="#/entity/playlist/${chart.id}">
        <span class="quick-rank">${chart.rank}</span>
        <span class="quick-text"><strong>${esc(chart.name)}</strong><small>${esc(chart.desc)}</small></span>
        <span class="quick-arrow">${icon('right', 19)}</span>
      </a>`,
    ).join('')

    this.view.innerHTML = `
      <section class="discover">
        ${statusNotice}
        <div class="discover-hero">
          <div class="hero-copy">
            <span class="eyebrow">NETEASE CLOUD MUSIC · PWA</span>
            <h1 class="hero-title">把喜欢的声音，<span>留在本地。</span></h1>
            <p class="hero-text">搜索单曲、歌单、专辑与艺人，按你选择的音质批量下载。无损及以上只接受真正的 FLAC；封面、歌词与曲目信息可以写入文件标签，也可以分别保存。</p>
            <div class="hero-chips">
              <span class="hero-chip">${icon('sparkle', 14)} 单曲 / 歌单 / 专辑 / 艺人</span>
              <span class="hero-chip">${icon('queue', 14)} 批量队列</span>
              <span class="hero-chip">${icon('shield', 14)} 无损强制 FLAC</span>
              <span class="hero-chip">${icon('install', 14)} 可安装离线壳</span>
            </div>
          </div>
          <div class="hero-panel">
            <h2 class="panel-title">解析一个链接</h2>
            <p class="panel-sub">粘贴网易云分享链接，或直接输入数字 ID。单曲、歌单、专辑、艺人链接会自动识别。</p>
            <form id="link-form" class="link-form" autocomplete="off">
              <input id="link-input" class="input" type="text" inputmode="url" placeholder="https://music.163.com/song?id=..." aria-label="网易云链接或数字 ID">
              <div class="field-row">
                <div class="field">
                  <label for="link-type">只填数字 ID 时按</label>
                  <select id="link-type" class="select">
                    <option value="song">单曲</option>
                    <option value="playlist">歌单</option>
                    <option value="album">专辑</option>
                    <option value="artist">艺人</option>
                  </select>
                </div>
                <button class="btn btn-primary" type="submit">${icon('external', 16)} 打开</button>
              </div>
            </form>
            <div class="hero-note">${icon('info', 15)}<span>${heroNote}</span></div>
          </div>
        </div>

        <div class="quick-grid">${charts}</div>

        <div class="section-head">
          <div>
            <h2 class="section-title">一份文件，完整的音乐</h2>
            <p class="section-sub">下载的不只是音频，还有可以带走的封面、歌词与标签。</p>
          </div>
          <a class="section-link" href="#/tool">单独下载歌词 / 封面 ${icon('right', 14)}</a>
        </div>
        <div class="feature-grid">
          <article class="feature-card">
            <span class="feature-icon">${icon('sparkle', 19)}</span>
            <div><h3>无损及以上，只认真 FLAC</h3><p>选择无损、Hi-Res 或超清母带时，接口没有返回真正的 FLAC 就会停止并说明原因，不生成假无损。</p></div>
          </article>
          <article class="feature-card">
            <span class="feature-icon">${icon('lyric', 19)}</span>
            <div><h3>封面、歌词、标签一并写入</h3><p>MP3 写入 ID3v2.3，FLAC 写入 Vorbis Comment 与 PICTURE；音频帧保持原样。也可以另存 .lrc 与封面。</p></div>
          </article>
          <article class="feature-card">
            <span class="feature-icon">${icon('folder', 19)}</span>
            <div><h3>批量队列，直接保存到文件夹</h3><p>队列支持并发、暂停、重试与批量保存。兼容的 Chromium 浏览器可选择本地文件夹，避免逐个弹下载提示。</p></div>
          </article>
        </div>
        <div class="discover-foot">${icon('shield', 14)} 请仅下载你有权保存的音乐。本应用与网易云音乐官方无关。</div>
      </section>`
  }

  renderSearch() {
    const { q, type, page } = this.state.route || {}
    if (!q) {
      this.renderDiscover()
      return
    }
    const def = SEARCH_TYPES[type] || SEARCH_TYPES.songs
    const search = this.state.search
    const counts = search.data?.counts || {}
    const tabs = Object.keys(SEARCH_TYPES)
      .map((key) => searchTabHtml(key, type, counts, true))
      .join('')
    let content
    if (search.loading) {
      content = this.searchSkeleton(type)
    } else if (search.error) {
      content = `<div class="notice error">
        ${icon('info', 18)}
        <div style="flex:1"><strong>搜索没有完成</strong><p>${esc(search.error)}</p></div>
        <button class="btn btn-sm notice-action" type="button" data-action="search-retry">重试</button>
      </div>`
    } else if (search.data) {
      content = this.renderSearchData(search.data, type, page)
    } else {
      content = ''
    }
    this.view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="page-kicker">SEARCH</div>
          <h1 class="page-title">搜索「${esc(q)}」</h1>
          <p class="page-sub">在网易云音乐曲库中查找${def.label}。点击歌曲右侧的下载按钮会使用当前全局音质；也可以在设置中调整。</p>
        </div>
      </div>
      <div class="tabs" role="tablist" aria-label="搜索类型">${tabs}</div>
      <div class="toolbar">
        <span class="toolbar-meta">${search.loading ? '正在搜索…' : search.data ? `找到约 <strong>${fmtCount(search.data.counts?.[def.countKey] || (search.data?.[type]?.length ?? 0))}</strong> 个${def.label}` : ''}</span>
      </div>
      <div class="results">${content}</div>`
  }

  searchSkeleton(type) {
    if (type === 'songs') {
      const rows = Array.from({ length: 7 }, () => `<div class="skeleton-row">
        <div class="skeleton skeleton-cover"></div>
        <div class="skeleton-lines"><div class="skeleton skeleton-line w60"></div><div class="skeleton skeleton-line w40"></div></div>
      </div>`).join('')
      return `<div class="song-list">${rows}</div>`
    }
    const cards = Array.from({ length: 8 }, () => `<div class="media-card">
      <div class="skeleton" style="aspect-ratio:1;border-radius:15px"></div>
      <div class="skeleton skeleton-line w80" style="margin-top:12px"></div>
      <div class="skeleton skeleton-line w40" style="margin-top:8px;height:9px"></div>
    </div>`).join('')
    return `<div class="${type === 'artists' ? 'artist-grid' : 'card-grid'}">${cards}</div>`
  }

  renderSearchData(data, type, page) {
    const def = SEARCH_TYPES[type]
    const items = data[type] || []
    const total = Math.max(Number(data.counts?.[def.countKey] || 0), items.length)
    if (!items.length) {
      return `<div class="empty">
        <span class="empty-icon">${icon('search', 24)}</span>
        <h3 class="empty-title">没有找到相关${def.label}</h3>
        <p class="empty-text">换个关键词，或者确认搜索类型。也可以直接粘贴网易云分享链接来精确定位。</p>
      </div>`
    }
    let listHtml
    if (type === 'songs') {
      listHtml = `<div class="song-list">${songHeadHtml()}${items.map((song) => songRowHtml(song)).join('')}</div>`
    } else if (type === 'playlists') {
      listHtml = `<div class="card-grid">${items
        .map((playlist) => {
          const cover = sizedImageUrl(playlist.coverImgUrl || '', 360)
          return `<a class="media-card" href="#/entity/playlist/${esc(playlist.id)}">
            <div class="media-cover">
              ${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
              <span class="media-tag">${fmtCount(playlist.playCount || 0)} 次播放</span>
              <span class="media-play">${icon('play', 16)}</span>
            </div>
            <div class="media-body">
              <div class="media-title">${esc(playlist.name || '未命名歌单')}</div>
              <div class="media-sub">${esc(playlist.creator?.nickname || '网易云音乐用户')}</div>
              <div class="media-meta"><span>${icon('music', 12)} ${fmtCount(playlist.trackCount || 0)} 首</span></div>
            </div>
          </a>`
        })
        .join('')}</div>`
    } else if (type === 'albums') {
      listHtml = `<div class="card-grid">${items
        .map((album) => {
          const cover = sizedImageUrl(album.picUrl || '', 360)
          const artist = album.artist?.name || album.artists?.map((item) => item.name).join(' / ') || '未知艺人'
          return `<a class="media-card" href="#/entity/album/${esc(album.id)}">
            <div class="media-cover">
              ${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
              ${album.publishTime ? `<span class="media-tag">${esc(fmtDate(album.publishTime))}</span>` : ''}
              <span class="media-play">${icon('play', 16)}</span>
            </div>
            <div class="media-body">
              <div class="media-title">${esc(album.name || '未命名专辑')}</div>
              <div class="media-sub">${esc(artist)}</div>
              <div class="media-meta"><span>${icon('album', 12)} ${fmtCount(album.size || 0)} 首</span></div>
            </div>
          </a>`
        })
        .join('')}</div>`
    } else {
      listHtml = `<div class="artist-grid">${items
        .map((artist) => {
          const cover = sizedImageUrl(artist.picUrl || artist.img1v1Url || '', 300)
          const alias = Array.isArray(artist.alias) && artist.alias.length ? artist.alias[0] : ''
          return `<a class="artist-card" href="#/entity/artist/${esc(artist.id)}">
            <div class="artist-avatar">${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>
            <div class="artist-name" title="${esc(artist.name || '')}">${esc(artist.name || '未知艺人')}</div>
            <div class="artist-meta">${alias ? `${esc(alias)}<br>` : ''}${fmtCount(artist.musicSize || 0)} 首歌曲 · ${fmtCount(artist.albumSize || 0)} 张专辑</div>
          </a>`
        })
        .join('')}</div>`
    }
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
    const pagination =
      total > PAGE_SIZE
        ? `<div class="pagination">
            <button class="btn btn-sm" type="button" data-action="search-page" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('left', 15)} 上一页</button>
            <span class="page-info">第 ${page} / ${pageCount} 页</span>
            <button class="btn btn-sm" type="button" data-action="search-page" data-page="${page + 1}" ${page >= pageCount ? 'disabled' : ''}>下一页 ${icon('right', 15)}</button>
          </div>`
        : ''
    return `${listHtml}${pagination}`
  }

  // -----------------------------------------------------------------------
  // Entity loading & rendering
  // -----------------------------------------------------------------------
  async loadEntity(type, id, { force = false } = {}) {
    const state = this.state
    const previous = state.entity
    if (
      !force &&
      previous &&
      previous.type === type &&
      String(previous.id) === String(id) &&
      previous.data &&
      !previous.error
    ) {
      this.renderEntity()
      return
    }
    if (!['song', 'playlist', 'album', 'artist'].includes(type)) {
      this.toast('不支持的解析类型。', 'error')
      location.hash = '#/search'
      return
    }
    const token = ++state.entityToken
    const entity = {
      type,
      id: String(id),
      loading: true,
      error: '',
      data: null,
      selected: new Set(),
      artistMode: 'hot',
      artistAll: null,
      artistLoading: false,
      artistTotal: 0,
      artistLoadingPromise: null,
    }
    state.entity = entity
    document.title = `${typeLabel(type)} · 云拾`
    this.renderEntity()
    try {
      if (!this.client.base) throw new ApiError('尚未配置 API 网关，请先前往「设置」连接 API。')
      let data
      if (type === 'song') {
        const songs = await this.client.songDetail([id])
        if (!songs.length) throw new ApiError('没有找到这首歌，可能已下架或 ID 有误。')
        data = songs[0]
        this.cacheSong(data)
      } else if (type === 'playlist') {
        data = await this.client.playlist(id)
        data.tracks.forEach((song) => this.cacheSong(song))
      } else if (type === 'album') {
        data = await this.client.album(id)
        data.songs.forEach((song) => this.cacheSong(song))
      } else {
        data = await this.client.artist(id)
        data.hotSongs.forEach((song) => this.cacheSong(song))
        entity.artistTotal = Number(data.musicSize || data.hotSongs.length)
      }
      if (token !== state.entityToken) return
      entity.data = data
      entity.loading = false
      document.title = routeTitle({ name: 'entity', type, id }, entity)
      if (state.route?.name === 'entity' && String(state.route.id) === String(id) && state.route.type === type) {
        this.renderEntity()
      }
    } catch (error) {
      if (token !== state.entityToken) return
      entity.loading = false
      entity.error = error.message || '加载失败'
      this.renderEntity()
    }
  }

  getEntityTracks() {
    const entity = this.state.entity
    if (!entity?.data) return []
    if (entity.type === 'song') return [entity.data]
    if (entity.type === 'playlist') return entity.data.tracks || []
    if (entity.type === 'album') return entity.data.songs || []
    if (entity.type === 'artist') {
      if (entity.artistMode === 'all') return entity.artistAll || []
      return entity.data.hotSongs || []
    }
    return []
  }

  renderEntity() {
    const entity = this.state.entity
    if (!entity) return
    const backHref = this.state.lastSearchHash || '#/search'
    const backLink = `<a class="back-link" href="${esc(backHref)}">${icon('left', 16)} 返回搜索</a>`
    if (entity.loading) {
      this.view.innerHTML = `${backLink}
        <div class="entity-head">
          <div class="skeleton" style="aspect-ratio:1;border-radius:22px"></div>
          <div class="entity-info">
            <div class="skeleton skeleton-line" style="width:84px;height:22px"></div>
            <div class="skeleton" style="width:70%;height:44px;margin-top:16px"></div>
            <div class="skeleton skeleton-line w40" style="margin-top:16px"></div>
            <div class="skeleton skeleton-line w80" style="margin-top:12px"></div>
          </div>
        </div>
        <div class="skeleton-row"><div class="skeleton skeleton-cover"></div><div class="skeleton-lines"><div class="skeleton skeleton-line w60"></div><div class="skeleton skeleton-line w40"></div></div></div>`
      return
    }
    if (entity.error || !entity.data) {
      const errorText = entity.error || '没有找到内容。'
      const needsApi = !this.state.client.base
      this.view.innerHTML = `${backLink}
        <div class="empty">
          <span class="empty-icon">${icon('info', 24)}</span>
          <h2 class="empty-title">${entity.type === 'song' ? '无法打开这首歌' : `无法打开这个${typeLabel(entity.type)}`}</h2>
          <p class="empty-text">${esc(errorText)}</p>
          <div class="row wrap" style="justify-content:center">
            ${needsApi ? '<a class="btn btn-primary" href="#/settings">连接 API</a>' : '<button class="btn btn-primary" type="button" data-action="entity-retry">重试</button>'}
            <a class="btn" href="#/search">返回搜索</a>
          </div>
        </div>`
      return
    }

    const data = entity.data
    const settings = this.state.settings
    const qualitySelect = qualitySelectHtml(settings.quality)
    if (entity.type === 'song') {
      const song = data
      this.view.innerHTML = `${backLink}
        <article class="entity">
          <div class="entity-head">
            <div class="entity-cover">${mediaImage(song.album?.picUrl || '', 'music')}</div>
            <div class="entity-info">
              <span class="entity-type">${icon('music', 13)} 单曲</span>
              <h1 class="entity-title">${esc(song.name)}</h1>
              <div class="entity-sub"><span>${esc(song.artistNames)}</span>${song.album?.name ? `<span class="dot">·</span><span>${esc(song.album.name)}</span>` : ''}${song.publishTime ? `<span class="dot">·</span><span>${esc(fmtDate(song.publishTime))}</span>` : ''}</div>
              <div class="entity-stats">
                <span class="pill">${icon('music', 13)} ${esc(fmtDuration(song.duration))}</span>
                ${feeBadges(song) ? `<span class="pill gold">${feeBadges(song)} 可能需要会员</span>` : ''}
              </div>
              <div class="entity-actions">
                <button class="btn btn-lg" type="button" data-action="play-all" data-scope="single">${icon('play', 17)} 在线播放</button>
                <button class="btn btn-primary btn-lg" type="button" data-action="download-song" data-id="${esc(song.id)}">${icon('download', 17)} 下载这首歌</button>
                ${qualitySelect}
                <button class="btn btn-lg" type="button" data-action="entity-to-tool" data-scope="single">${icon('lyric', 17)} 歌词 / 封面</button>
              </div>
            </div>
          </div>
          <div class="section-head"><div><h2 class="section-title">曲目信息</h2><p class="section-sub">下载时会把下列信息一并写入标签，具体音质以当前全局设置为准。</p></div></div>
          <div class="song-list">${songRowHtml(song, { selectable: false })}</div>
          <div class="notice info" style="margin-top:18px">${icon('info', 18)}<div><strong>无损及以上音质</strong><p>选择无损、Hi-Res 或超清母带后，若接口没有返回 FLAC，任务会停止而不会保存 MP3 冒充无损。</p></div></div>
        </article>`
      return
    }

    const isArtist = entity.type === 'artist'
    const tracks = this.getEntityTracks()
    const selectedCurrent = tracks.filter((song) => entity.selected.has(String(song.id))).length
    const title = data.name
    const coverHtml = isArtist
      ? mediaImage(data.cover || '', 'artist')
      : mediaImage(data.cover || '', 'music')
    const desc = data.description || data.briefDesc || ''
    let subtitle = ''
    let stats = ''
    let actions = ''
    let toolbar = ''
    let tabsHtml = ''

    if (entity.type === 'playlist') {
      subtitle = `<span>${esc(data.creator || '网易云音乐用户')}</span><span class="dot">·</span><span>${fmtCount(data.playCount)} 次播放</span>`
      stats = `<span class="pill">${icon('music', 13)} ${fmtCount(data.trackCount)} 首</span><span class="pill">${icon('playlist', 13)} 歌单</span>${data.tags
        .slice(0, 3)
        .map((tag) => `<span class="pill"># ${esc(tag)}</span>`)
        .join('')}`
      actions = `<button class="btn btn-lg" type="button" data-action="play-all">${icon('play', 17)} 播放全部</button><button class="btn btn-primary btn-lg" type="button" data-action="download-all">${icon('download', 17)} 下载全部（${tracks.length} 首）</button>${qualitySelect}`
    } else if (entity.type === 'album') {
      subtitle = `<span>${esc(data.artist || '未知艺人')}</span>${data.publishTime ? `<span class="dot">·</span><span>${esc(fmtDate(data.publishTime))}</span>` : ''}`
      stats = `<span class="pill">${icon('music', 13)} ${fmtCount(data.trackCount || tracks.length)} 首</span>${data.company ? `<span class="pill">${esc(data.company)}</span>` : ''}`
      actions = `<button class="btn btn-lg" type="button" data-action="play-all">${icon('play', 17)} 播放全部</button><button class="btn btn-primary btn-lg" type="button" data-action="download-all">${icon('download', 17)} 下载全部（${tracks.length} 首）</button>${qualitySelect}`
    } else if (isArtist) {
      const alias = data.alias?.length ? `（${data.alias.slice(0, 2).join(' / ')}）` : ''
      subtitle = `<span>${esc(alias || '网易云音乐艺人')}</span>`
      stats = `<span class="pill">${icon('music', 13)} ${fmtCount(data.musicSize)} 首歌曲</span><span class="pill">${icon('album', 13)} ${fmtCount(data.albumSize)} 张专辑</span>`
      const count = entity.artistMode === 'all' ? entity.artistTotal || data.musicSize : data.hotSongs.length
      actions = `<button class="btn btn-lg" type="button" data-action="play-all">${icon('play', 17)} 播放全部</button><button class="btn btn-primary btn-lg" type="button" data-action="download-all">${icon('download', 17)} 下载全部（${entity.artistMode === 'all' ? `共 ${count} 首` : `热门 ${count} 首`}）</button>${qualitySelect}`
      tabsHtml = `<div class="entity-tabs">
        <button class="tab ${entity.artistMode === 'hot' ? 'active' : ''}" type="button" data-action="artist-mode" data-mode="hot">${icon('sparkle', 15)} 热门 ${data.hotSongs.length} 首</button>
        <button class="tab ${entity.artistMode === 'all' ? 'active' : ''}" type="button" data-action="artist-mode" data-mode="all">${icon('music', 15)} 全部 ${fmtCount(entity.artistAll?.length && entity.artistAll.length >= entity.artistTotal ? entity.artistTotal : data.musicSize)} 首${entity.artistLoading ? ' <span class="spinner sm"></span>' : ''}</button>
      </div>`
    }

    if (!isArtist || entity.artistMode) {
      toolbar = `<div class="entity-toolbar">
        <label class="check"><input type="checkbox" id="entity-select-all" class="native-check"> 全选</label>
        <span class="selection-info" id="selection-info">已选 <strong>${selectedCurrent}</strong> / ${tracks.length} 首</span>
        <span class="spacer"></span>
        <button class="btn btn-primary btn-sm" type="button" id="download-selected-btn" data-action="download-selected" ${selectedCurrent === 0 ? 'disabled' : ''}>${icon('download', 15)} 下载所选</button>
        <button class="btn btn-sm" type="button" id="tool-selected-btn" data-action="entity-to-tool" data-scope="selected" ${selectedCurrent === 0 ? 'disabled' : ''}>${icon('lyric', 15)} 歌词 / 封面</button>
      </div>`
    }

    let listHtml
    if (isArtist && entity.artistLoading) {
      listHtml = `<div class="empty compact"><span class="spinner"></span><p class="empty-text">正在加载全部歌曲，请稍候…</p></div>`
    } else if (isArtist && entity.artistMode === 'all' && !tracks.length) {
      listHtml = `<div class="empty compact"><span class="empty-icon">${icon('artist', 24)}</span><h3 class="empty-title">暂时没有可列出的歌曲</h3><p class="empty-text">网易云接口没有返回该艺人的全部歌曲，可以回到热门列表继续下载。</p></div>`
    } else if (!tracks.length) {
      listHtml = `<div class="empty"><span class="empty-icon">${icon('music', 24)}</span><h3 class="empty-title">这里还没有歌曲</h3><p class="empty-text">接口返回了空内容，可能是歌单/专辑为空，或当前区域受限。</p></div>`
    } else if (tracks.length > 500) {
      // Large lists are fully selectable but the DOM would be heavy with every
      // row present. Render all rows for correctness; the browser handles it.
      listHtml = `<div class="song-list">${songHeadHtml({ selectable: true })}${tracks
        .map((song) => songRowHtml(song, { selectable: true, checked: entity.selected.has(String(song.id)) }))
        .join('')}</div>`
    } else {
      listHtml = `<div class="song-list">${songHeadHtml({ selectable: true })}${tracks
        .map((song) => songRowHtml(song, { selectable: true, checked: entity.selected.has(String(song.id)) }))
        .join('')}</div>`
    }

    const allLoaded = isArtist && entity.artistMode === 'all' && entity.artistAll && entity.artistAll.length >= entity.artistTotal
    const listNote = isArtist && entity.artistMode === 'all' && !allLoaded && !entity.artistLoading && tracks.length
      ? `<div class="notice info" style="margin-top:14px">${icon('info', 18)}<div><strong>已加载 ${tracks.length} / ${entity.artistTotal} 首</strong><p>点击上方「下载全部」会自动补齐剩余歌曲后再加入队列；也可以先用当前列表勾选下载。</p></div></div>`
      : ''
    this.view.innerHTML = `${backLink}
      <article class="entity">
        <div class="entity-head">
          <div class="entity-cover ${isArtist ? 'round' : ''}">${coverHtml}</div>
          <div class="entity-info">
            <span class="entity-type">${icon(isArtist ? 'artist' : entity.type === 'playlist' ? 'playlist' : 'album', 13)} ${typeLabel(entity.type)}</span>
            <h1 class="entity-title">${esc(title)}</h1>
            <div class="entity-sub">${subtitle}</div>
            ${desc ? `<p class="entity-desc" title="${esc(desc)}">${esc(desc)}</p>` : ''}
            <div class="entity-stats">${stats}</div>
            <div class="entity-actions">${actions}</div>
          </div>
        </div>
        ${tabsHtml}
        ${toolbar}
        ${listHtml}
        ${listNote}
      </article>`
    this.updateEntitySelectionUI()
  }

  getSelectedEntitySongs() {
    const entity = this.state.entity
    if (!entity || !entity.data) return []
    if (entity.type === 'song') return [entity.data]
    return this.getEntityTracks().filter((song) => entity.selected.has(String(song.id)))
  }

  updateEntitySelectionUI() {
    const entity = this.state.entity
    if (!entity || !entity.data || entity.type === 'song') return
    const tracks = this.getEntityTracks()
    const selected = tracks.filter((song) => entity.selected.has(String(song.id))).length
    const selectAll = document.getElementById('entity-select-all')
    if (selectAll) {
      selectAll.checked = tracks.length > 0 && selected === tracks.length
      selectAll.indeterminate = selected > 0 && selected < tracks.length
      selectAll.disabled = tracks.length === 0
    }
    const info = document.getElementById('selection-info')
    if (info) info.innerHTML = `已选 <strong>${selected}</strong> / ${tracks.length} 首`
    const downloadBtn = document.getElementById('download-selected-btn')
    const toolBtn = document.getElementById('tool-selected-btn')
    if (downloadBtn) downloadBtn.disabled = selected === 0
    if (toolBtn) toolBtn.disabled = selected === 0
    document.querySelectorAll('[data-song-select]').forEach((checkbox) => {
      checkbox.checked = entity.selected.has(String(checkbox.dataset.songSelect))
    })
  }

  async ensureAllArtistTracks() {
    const entity = this.state.entity
    if (!entity || entity.type !== 'artist' || !entity.data) return []
    const target = Number(entity.artistTotal || entity.data.musicSize || 0)
    if (entity.artistAll && entity.artistAll.length >= target) return entity.artistAll
    if (entity.artistLoadingPromise) return entity.artistLoadingPromise
    const token = this.state.entityToken
    entity.artistLoading = true
    this.renderEntity()
    const promise = (async () => {
      let all = [...(entity.artistAll || [])]
      // artist.musicSize can differ from the paginated song-list total (for
      // example it may count collaborations or unavailable tracks). Start
      // with it as a hint, then trust the page's reported total.
      let total = Math.max(target, all.length)
      let firstPage = true
      let exhausted = false
      let guard = 0
      while ((firstPage || all.length < total) && guard < 80) {
        firstPage = false
        const page = await this.client.artistSongs(entity.id, { limit: 100, offset: all.length, order: 'hot' })
        const reported = Number(page.total || 0)
        if (reported > 0) total = reported
        if (!page.songs.length) {
          exhausted = true
          break
        }
        all.push(...page.songs)
        if (!page.more && page.songs.length < 100) {
          exhausted = true
          break
        }
        guard += 1
      }
      const unique = []
      const seen = new Set()
      for (const song of all) {
        if (seen.has(String(song.id))) continue
        seen.add(String(song.id))
        unique.push(song)
        this.cacheSong(song)
      }
      if (exhausted) total = Math.min(total, unique.length)
      entity.artistAll = unique
      entity.artistTotal = Math.max(total, unique.length)
      entity.artistLoading = false
      if (token === this.state.entityToken) {
        if (this.state.route?.name === 'entity' && this.state.entity === entity) this.renderEntity()
      }
      return unique
    })()
      .catch((error) => {
        entity.artistLoading = false
        if (token === this.state.entityToken) {
          this.toast(`加载艺人全部歌曲失败：${error.message}`, 'error')
          if (this.state.route?.name === 'entity' && this.state.entity === entity) this.renderEntity()
        }
        throw error
      })
      .finally(() => {
        entity.artistLoadingPromise = null
      })
    entity.artistLoadingPromise = promise
    return promise
  }

  async handleArtistMode(mode) {
    const entity = this.state.entity
    if (!entity || entity.type !== 'artist') return
    if (mode === 'hot') {
      entity.artistMode = 'hot'
      this.renderEntity()
      return
    }
    entity.artistMode = 'all'
    if (!entity.artistAll || entity.artistAll.length < (entity.artistTotal || entity.data.musicSize || 0)) {
      this.renderEntity()
      try {
        await this.ensureAllArtistTracks()
      } catch {
        // toast already shown
      }
    } else {
      this.renderEntity()
    }
  }

  queueSongs(songs, { level } = {}) {
    const unique = []
    const seen = new Set()
    for (const song of songs || []) {
      if (!song?.id || seen.has(String(song.id))) continue
      seen.add(String(song.id))
      unique.push(song)
    }
    if (!unique.length) {
      this.toast('没有可下载的歌曲。', 'info')
      return
    }
    const result = this.manager.addSongs(unique, { level: level || this.state.settings.quality })
    if (result.added > 0) {
      const suffix = result.skipped ? `，跳过 ${result.skipped} 首已在队列中的歌曲` : ''
      this.toast(`已加入下载队列：${result.added} 首${suffix}`, 'success')
      if (this.manager.paused) this.toast('队列当前处于暂停状态，点击「继续队列」开始下载。', 'info')
    } else {
      this.toast(`所选歌曲已在队列中（${result.skipped} 首），未重复添加。`, 'info')
    }
  }

  async downloadEntityAll() {
    const entity = this.state.entity
    if (!entity?.data) return
    if (entity.type === 'song') {
      this.queueSongs([entity.data])
      return
    }
    if (entity.type === 'artist' && entity.artistMode === 'all') {
      const target = Number(entity.artistTotal || entity.data.musicSize || 0)
      if (!entity.artistAll || entity.artistAll.length < target) {
        try {
          await this.ensureAllArtistTracks()
        } catch {
          return
        }
      }
    }
    this.queueSongs(this.getEntityTracks())
  }

  // -----------------------------------------------------------------------
  // Queue view
  // -----------------------------------------------------------------------
  onQueueChange() {
    this.persistQueueDebounced()
    const stats = this.manager.stats()
    this.updateQueueBadges(stats)
    const previous = this.state.lastQueueStats
    for (const task of this.manager.tasks) {
      if (task.status === 'error') {
        if (!this.notifiedErrors.has(task.uid)) {
          this.notifiedErrors.add(task.uid)
          this.toast(`《${task.song.name}》下载失败：${task.error || '未知错误'}`, 'error', 6000)
        }
      } else {
        this.notifiedErrors.delete(task.uid)
      }
      if (task.status === 'done' && task.warning && !this.notifiedWarnings.has(task.uid)) {
        this.notifiedWarnings.add(task.uid)
        this.toast(`《${task.song.name}》${task.warning}`, 'info', 6000)
      }
      if (task.status !== 'done') this.notifiedWarnings.delete(task.uid)
    }
    this.state.lastQueueStats = stats
    if (this.state.route?.name === 'queue') {
      if (this.queueRenderQueued) return
      this.queueRenderQueued = true
      requestAnimationFrame(() => {
        this.queueRenderQueued = false
        if (this.state.route?.name === 'queue') this.renderQueueView()
      })
    }
    void previous
  }

  onTaskProgress(task) {
    if (this.state.route?.name !== 'queue') return
    const row = document.querySelector(`[data-task-uid="${task.uid}"]`)
    if (!row) return
    const fill = row.querySelector('.progress-fill')
    const percent = task.total > 0 ? Math.min(99, Math.round((task.loaded / task.total) * 100)) : 0
    if (fill) fill.style.width = `${percent}%`
    const left = row.querySelector('[data-progress-left]')
    const right = row.querySelector('[data-progress-right]')
    if (left) left.textContent = task.phase || '下载中'
    if (right) right.textContent = task.total > 0 ? `${fmtBytes(task.loaded)} / ${fmtBytes(task.total)} · ${percent}%` : `${fmtBytes(task.loaded)}`
  }

  updateQueueBadges(stats = this.manager.stats()) {
    const active = stats.queued + stats.downloading
    for (const id of ['nav-queue-badge', 'bottom-queue-badge']) {
      const badge = document.getElementById(id)
      if (!badge) continue
      badge.hidden = active <= 0
      badge.textContent = active > 99 ? '99+' : String(active)
    }
  }

  renderQueueView() {
    this.updateQueueBadges()
    const stats = this.manager.stats()
    const paused = this.manager.paused
    const tasks = this.manager.tasks
    const taskRows = tasks
      .map((task) => {
        const info = taskStatusInfo(task)
        const percent = task.status === 'done' ? 100 : Math.min(99, Math.max(0, Number(task.progress) || 0))
        const cover = sizedImageUrl(task.song.coverUrl || task.song.album?.picUrl || '', 160)
        const quality = qualityById(task.level)
        const sidecar = task.opts?.sidecarLyrics || task.opts?.sidecarCover
        const subParts = [
          esc(task.song.artistNames),
          qualityPill(quality),
          task.format ? `<span class="badge">${esc(String(task.format).toUpperCase())}</span>` : '',
          task.transport === 'cdn' ? '<span class="badge badge-green" title="原 CDN 节点不允许跨域读取，已改用同一路径的备用节点">备用 CDN</span>' : '',
          task.transport === 'proxy' ? '<span class="badge badge-accent" title="CDN 不允许跨域读取，音频经由你配置的 API 网关中转">API 中转</span>' : '',
          task.opts?.embedMeta ? '<span class="badge">内嵌元数据</span>' : '',
          sidecar ? '<span class="badge">附歌词/封面</span>' : '',
        ].filter(Boolean)
        const actions = []
        if (task.status === 'queued' || task.status === 'downloading') {
          actions.push(`<button class="icon-btn icon-btn-danger" type="button" data-action="task-cancel" data-uid="${esc(task.uid)}" title="取消任务" aria-label="取消任务">${icon('close', 17)}</button>`)
        } else {
          if (task.status === 'error' || task.status === 'canceled') {
            actions.push(`<button class="icon-btn primary" type="button" data-action="task-retry" data-uid="${esc(task.uid)}" title="重试" aria-label="重试">${icon('retry', 17)}</button>`)
          }
          actions.push(`<button class="icon-btn icon-btn-danger" type="button" data-action="task-remove" data-uid="${esc(task.uid)}" title="移除记录" aria-label="移除记录">${icon('trash', 17)}</button>`)
        }
        return `<div class="task ${esc(task.status)}" data-task-uid="${esc(task.uid)}">
          <div class="cover task-cover">${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>
          <div class="task-main">
            <div class="task-title" title="${esc(task.song.name)}">${esc(task.song.name)}</div>
            <div class="task-sub">${subParts.join('')}</div>
            <div class="task-progress">
              <div class="progress-bar"><div class="progress-fill" style="width:${percent}%"></div></div>
              <div class="progress-meta">
                <span data-progress-left>${esc(info.label)}${task.fileName ? ` · ${esc(task.fileName)}` : ''}</span>
                <span data-progress-right>${task.total > 0 ? `${fmtBytes(task.loaded || 0)} / ${fmtBytes(task.total)} · ${percent}%` : ''}${task.status === 'error' && task.error ? '' : ''}</span>
              </div>
            </div>
            ${task.error && task.status !== 'canceled' ? `<div class="task-error">${esc(task.error)}</div>` : ''}
            ${task.warning ? `<div class="task-warning">${icon('info', 13)}<span>${esc(task.warning)}</span></div>` : ''}
          </div>
          <div class="task-actions">
            ${statusChip(task)}
            ${actions.join('')}
          </div>
        </div>`
      })
      .join('')

    this.view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="page-kicker">DOWNLOADS</div>
          <h1 class="page-title">下载队列</h1>
          <p class="page-sub">队列会逐首解析音源、下载音频、写入标签，并按设置保存歌词与封面。关闭页面后未完成任务会保留，下次打开可继续。</p>
        </div>
        <div class="page-actions">
          <a class="btn" href="#/search">${icon('plus', 16)} 继续找歌</a>
        </div>
      </div>
      <div class="queue-stats">
        <div class="stat active"><div class="stat-value">${stats.queued + stats.downloading}</div><div class="stat-label">进行 / 排队</div></div>
        <div class="stat done"><div class="stat-value">${stats.done}</div><div class="stat-label">已完成</div></div>
        <div class="stat error"><div class="stat-value">${stats.error}</div><div class="stat-label">失败</div></div>
        <div class="stat"><div class="stat-value">${stats.total}</div><div class="stat-label">全部任务</div></div>
      </div>
      <div class="queue-panel">
        <div class="queue-controls">
          ${paused
            ? `<button class="btn btn-primary" type="button" data-action="queue-resume">${icon('play', 16)} 继续队列</button>`
            : `<button class="btn" type="button" data-action="queue-pause" ${stats.queued + stats.downloading === 0 ? 'disabled' : ''}>${icon('pause', 16)} 暂停队列</button>`}
          <button class="btn" type="button" data-action="queue-retry-all" ${stats.error === 0 ? 'disabled' : ''}>${icon('retry', 16)} 重试失败</button>
          <button class="btn btn-ghost" type="button" data-action="queue-clear-finished" ${stats.done + stats.canceled === 0 ? 'disabled' : ''}>${icon('trash', 16)} 清除已完成</button>
          <span class="spacer"></span>
          <span class="toolbar-meta">并发 ${this.state.settings.concurrency} · 音质 ${esc(qualityById(this.state.settings.quality).label)}</span>
        </div>
        ${tasks.length
          ? taskRows
          : `<div class="empty" style="border:0;border-radius:0;background:transparent">
              <span class="empty-icon">${icon('queue', 24)}</span>
              <h2 class="empty-title">队列还是空的</h2>
              <p class="empty-text">从搜索结果、歌单、专辑或艺人页面点击下载，歌曲就会排进这里。也可以先选好音质，再一次加入多首。</p>
              <a class="btn btn-primary" href="#/search">去找歌 ${icon('right', 15)}</a>
            </div>`}
      </div>
      <div class="queue-footnote">${icon('info', 14)}<span>浏览器下载模式下，批量保存时 Chrome 可能会询问“是否允许此网站下载多个文件”，请选择允许。选择本地文件夹可避免逐首提示。无损及以上任务若拿不到 FLAC 会失败，不会写入假无损文件。</span></div>`
  }

  // -----------------------------------------------------------------------
  // Lyrics & cover tool
  // -----------------------------------------------------------------------
  toolItemStateHtml(item) {
    if (item.status === 'working') return `<span class="spinner sm" aria-hidden="true"></span> 处理中`
    if (item.status === 'done') return `<span class="green">${esc(item.message || '已保存')}</span>`
    if (item.status === 'error') return `<span class="red">${esc(item.message || '失败')}</span>`
    return '待处理'
  }

  renderTool() {
    const tool = this.state.tool
    const selectedCount = tool.items.filter((item) => tool.selected.has(item.uid)).length
    const listHtml = tool.items.length
      ? tool.items
          .map((item) => {
            const song = item.song
            const cover = sizedImageUrl(song.coverUrl || song.album?.picUrl || '', 160)
            return `<div class="tool-item" data-tool-uid="${esc(item.uid)}">
              <input class="native-check" type="checkbox" data-tool-select="${esc(item.uid)}" ${tool.selected.has(item.uid) ? 'checked' : ''} aria-label="选择《${esc(song.name)}》">
              <div class="cover song-cover">${cover ? `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>
              <div class="tool-item-main">
                <div class="tool-item-title">${esc(song.name)}</div>
                <div class="tool-item-sub">${esc(song.artistNames)}${song.album?.name ? ` · ${esc(song.album.name)}` : ''}</div>
              </div>
              <span class="tool-item-state ${esc(item.status)}" data-tool-state>${this.toolItemStateHtml(item)}</span>
            </div>`
          })
          .join('')
      : `<div class="empty compact" style="margin-top:14px">
          <span class="empty-icon">${icon('lyric', 24)}</span>
          <h3 class="empty-title">还没有待处理的歌曲</h3>
          <p class="empty-text">在左侧输入单曲链接/ID，或直接粘贴歌单、专辑、艺人链接，解析后就可以单独下载歌词和封面。</p>
        </div>`
    this.view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="page-kicker">LYRICS & COVER</div>
          <h1 class="page-title">歌词与封面</h1>
          <p class="page-sub">不下载音频，只取歌词与封面。支持单曲、歌单、专辑、艺人链接，以及多个单曲数字 ID；歌词保存为 .lrc，封面保留原始图片格式。</p>
        </div>
      </div>
      <div class="tool-layout">
        <section class="tool-card">
          <h2>解析歌曲</h2>
          <p>每行一个链接或数字 ID，也可以用空格、逗号分隔。艺人链接会解析热门歌曲，歌单和专辑会解析全部曲目。</p>
          <form id="tool-form" class="form-stack" autocomplete="off">
            <textarea id="tool-input" class="textarea" rows="7" placeholder="示例：&#10;https://music.163.com/song?id=186016&#10;https://music.163.com/playlist?id=3778678&#10;或直接输入：186016">${esc(tool.input)}</textarea>
            <div class="form-actions">
              <button class="btn btn-primary" type="submit" ${tool.loading ? 'disabled' : ''}>${tool.loading ? '<span class="spinner sm"></span> 正在解析…' : `${icon('search', 15)} 解析歌曲`}</button>
              <button class="btn btn-ghost" type="button" data-action="tool-clear">清空</button>
            </div>
          </form>
          <div class="security-note">${icon('shield', 16)}<span>这些请求只读取公开的歌词与封面信息，不会下载音频，也不会写入内嵌标签。若选择了本地文件夹，文件会直接保存到其中。</span></div>
          ${tool.error ? `<div class="notice error" style="margin-top:12px">${icon('info', 18)}<div><strong>解析遇到问题</strong><p>${esc(tool.error)}</p></div></div>` : ''}
        </section>
        <section class="tool-card">
          <div class="row" style="align-items:flex-start;gap:12px">
            <div style="flex:1;min-width:0">
              <h2>待下载列表</h2>
              <p>${tool.items.length ? `共解析 ${tool.items.length} 首，已选择 ${selectedCount} 首。` : '解析后在这里勾选要保存歌词或封面的歌曲。'}</p>
            </div>
            ${tool.items.length ? `<label class="check"><input type="checkbox" id="tool-select-all" class="native-check" ${selectedCount === tool.items.length ? 'checked' : ''}> 全选</label>` : ''}
          </div>
          <div class="tool-options">
            <label class="check"><input class="native-check" type="checkbox" data-tool-option="lyrics" ${tool.options.lyrics ? 'checked' : ''}> 歌词 .lrc</label>
            <label class="check"><input class="native-check" type="checkbox" data-tool-option="translation" ${tool.options.translation ? 'checked' : ''}> 歌词包含翻译</label>
            <label class="check"><input class="native-check" type="checkbox" data-tool-option="cover" ${tool.options.cover ? 'checked' : ''}> 封面图片</label>
          </div>
          <div class="tool-list">${listHtml}</div>
          <div class="tool-actions">
            <button class="btn btn-primary" type="button" data-action="tool-start" ${!tool.items.length || selectedCount === 0 || tool.busy ? 'disabled' : ''}>${tool.busy ? '<span class="spinner sm"></span> 正在保存…' : `${icon('download', 15)} 保存所选（${selectedCount}）`}</button>
          </div>
        </section>
      </div>`
  }

  updateToolSelectionUI() {
    const tool = this.state.tool
    const selectedCount = tool.items.filter((item) => tool.selected.has(item.uid)).length
    const selectAll = document.getElementById('tool-select-all')
    if (selectAll) {
      selectAll.checked = tool.items.length > 0 && selectedCount === tool.items.length
      selectAll.indeterminate = selectedCount > 0 && selectedCount < tool.items.length
    }
    const start = document.querySelector('[data-action="tool-start"]')
    if (start) {
      start.disabled = !tool.items.length || selectedCount === 0 || tool.busy
      if (!tool.busy) start.innerHTML = `${icon('download', 15)} 保存所选（${selectedCount}）`
    }
    const startDisabled = !tool.items.length || selectedCount === 0
    if (start && tool.busy) start.disabled = true
    if (startDisabled && !tool.busy) start.disabled = true
  }

  updateToolItemDom(item) {
    const row = document.querySelector(`[data-tool-uid="${item.uid}"] [data-tool-state]`)
    if (!row) return
    row.className = `tool-item-state ${item.status}`
    row.innerHTML = this.toolItemStateHtml(item)
  }

  async resolveToolInput() {
    const tool = this.state.tool
    const raw = (document.getElementById('tool-input')?.value ?? tool.input).trim()
    tool.input = raw
    if (!raw) {
      tool.error = '请输入至少一个链接或数字 ID。'
      this.renderTool()
      return
    }
    if (!this.client.base) {
      tool.error = '尚未配置 API 网关，请先前往「设置」连接 API。'
      this.renderTool()
      return
    }
    tool.loading = true
    tool.error = ''
    tool.busy = false
    this.renderTool()
    const tokens = raw
      .split(/[\s,，;；]+/)
      .map((token) => token.trim())
      .filter(Boolean)
    const songIds = []
    const songsByEntity = []
    const errors = []
    const seenSongs = new Set()
    const requestedIds = new Set()
    const addSong = (song) => {
      if (!song?.id || seenSongs.has(String(song.id))) return
      seenSongs.add(String(song.id))
      songsByEntity.push(song)
    }
    const addSongId = (id) => {
      if (requestedIds.has(id)) return
      requestedIds.add(id)
      songIds.push(id)
    }
    try {
      for (const token of tokens) {
        if (songIds.length + songsByEntity.length > 4000) {
          errors.push('歌曲数量过多，已截断到 4000 首')
          break
        }
        const maybeUrl = extractNeteaseUrl(token) || (/^https?:\/\//i.test(token) ? token : '')
        if (maybeUrl) {
          let url = maybeUrl
          let parsed = parseNeteaseUrl(url)
          if (!parsed && /163cn\.tv/i.test(url)) {
            try {
              const resolved = await this.client.resolveLink(url)
              parsed = parseNeteaseUrl(resolved)
              if (resolved) url = resolved
            } catch (error) {
              errors.push(`短链接解析失败：${error.message}`)
              continue
            }
          }
          if (!parsed) {
            errors.push('存在无法识别的链接')
            continue
          }
          if (parsed.type === 'song') {
            addSongId(parsed.id)
          } else if (parsed.type === 'playlist') {
            try {
              const playlist = await this.client.playlist(parsed.id)
              playlist.tracks.forEach(addSong)
            } catch (error) {
              errors.push(`歌单 ${parsed.id}：${error.message}`)
            }
          } else if (parsed.type === 'album') {
            try {
              const album = await this.client.album(parsed.id)
              album.songs.forEach(addSong)
            } catch (error) {
              errors.push(`专辑 ${parsed.id}：${error.message}`)
            }
          } else if (parsed.type === 'artist') {
            try {
              const artist = await this.client.artist(parsed.id)
              artist.hotSongs.forEach(addSong)
            } catch (error) {
              errors.push(`艺人 ${parsed.id}：${error.message}`)
            }
          }
        } else if (/^\d+$/.test(token)) {
          addSongId(token)
        } else {
          errors.push(`无法识别：${token.slice(0, 24)}`)
        }
      }
      // Resolve numeric song IDs (and any songs from links) via song detail.
      const uniqueIds = [...new Set(songIds)]
      for (let i = 0; i < uniqueIds.length; i += 400) {
        try {
          const details = await this.client.songDetail(uniqueIds.slice(i, i + 400))
          details.forEach(addSong)
        } catch (error) {
          errors.push(`歌曲详情：${error.message}`)
        }
      }
      tool.items = songsByEntity.slice(0, 4000).map((song) => ({
        uid: makeUid('tool'),
        song,
        status: 'idle',
        message: '',
      }))
      tool.items.forEach((item) => this.cacheSong(item.song))
      tool.selected = new Set(tool.items.map((item) => item.uid))
      tool.loading = false
      if (errors.length) {
        tool.error = errors.slice(0, 3).join('；') + (errors.length > 3 ? `；另有 ${errors.length - 3} 个问题` : '')
      }
      if (!tool.items.length) {
        tool.error = tool.error || '没有解析到可用的歌曲。'
      }
      this.renderTool()
      if (tool.items.length) this.toast(`已解析 ${tool.items.length} 首歌曲。`, 'success')
    } catch (error) {
      tool.loading = false
      tool.error = error.message || '解析失败'
      this.renderTool()
    }
  }

  clearTool() {
    const previous = this.state.tool
    this.state.tool = this.emptyTool()
    this.state.tool.input = ''
    // Keep a running task list if a batch is still saving.
    if (previous.busy) {
      this.state.tool = previous
      this.toast('当前仍有文件正在保存，完成后再清空。', 'info')
      return
    }
    this.renderTool()
  }

  async fetchToolCover(song) {
    const url = httpsUrl(song.coverUrl || song.album?.picUrl || '')
    if (!url) return null
    try {
      const response = await fetch(url, { credentials: 'omit' })
      if (!response.ok) return null
      const mime = (response.headers.get('content-type') || 'image/jpeg').split(';')[0].trim()
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (!bytes.length) return null
      const extFromMime = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg'
      return { bytes, mime: mime.startsWith('image/') ? mime : 'image/jpeg', ext: extFromMime }
    } catch {
      return null
    }
  }

  async runToolDownload() {
    const tool = this.state.tool
    if (tool.busy) return
    const items = tool.items.filter((item) => tool.selected.has(item.uid))
    if (!items.length) {
      this.toast('请先勾选要保存的歌曲。', 'info')
      return
    }
    if (!tool.options.lyrics && !tool.options.cover) {
      this.toast('请至少选择“歌词”或“封面”中的一项。', 'info')
      return
    }
    tool.busy = true
    this.updateToolSelectionUI()
    const startButton = document.querySelector('[data-action="tool-start"]')
    if (startButton) {
      startButton.disabled = true
      startButton.innerHTML = '<span class="spinner sm"></span> 正在保存…'
    }
    let success = 0
    let failed = 0
    let warningCount = 0
    const concurrency = Math.min(3, Math.max(1, Number(this.state.settings.concurrency) || 2))
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const index = cursor
        cursor += 1
        if (index >= items.length) return
        const item = items[index]
        if (!tool.selected.has(item.uid)) continue
        item.status = 'working'
        item.message = '处理中'
        this.updateToolItemDom(item)
        try {
          const song = item.song
          const savedNames = []
          let lyricMissing = false
          let coverMissing = false
          let lyric = ''
          if (tool.options.lyrics) {
            try {
              const lyricData = await this.client.lyric(song.id)
              lyric = extractLyrics(lyricData, { translation: tool.options.translation })
            } catch (error) {
              lyric = ''
            }
            if (lyric) {
              const name = filenameFromTemplate(this.state.settings.filenameTemplate, song, 'lrc')
              const result = await saveFileSmart(new Blob([lyric], { type: 'text/plain;charset=utf-8' }), name, this.getSaveDirectory())
              if (result.warning) warningCount += 1
              savedNames.push(name)
            } else {
              lyricMissing = true
            }
          }
          if (tool.options.cover) {
            const cover = await this.fetchToolCover(song)
            if (cover) {
              const name = filenameFromTemplate(this.state.settings.filenameTemplate, song, cover.ext)
              const result = await saveFileSmart(new Blob([cover.bytes], { type: cover.mime }), name, this.getSaveDirectory())
              if (result.warning) warningCount += 1
              savedNames.push(name)
            } else {
              coverMissing = true
            }
          }
          if (savedNames.length) {
            item.status = 'done'
            item.message = `已保存${tool.options.lyrics && !lyricMissing ? '歌词' : ''}${tool.options.lyrics && !lyricMissing && tool.options.cover && !coverMissing ? '、' : ''}${tool.options.cover && !coverMissing ? '封面' : ''}`
            if (lyricMissing && tool.options.lyrics) item.message += '（无歌词）'
            if (coverMissing && tool.options.cover) item.message += '（无封面）'
            success += 1
          } else {
            item.status = 'error'
            item.message = lyricMissing && coverMissing ? '歌词与封面均不存在' : !tool.options.lyrics && coverMissing ? '没有可用封面' : '没有可用歌词'
            failed += 1
          }
        } catch (error) {
          item.status = 'error'
          item.message = error.message || '保存失败'
          failed += 1
        }
        this.updateToolItemDom(item)
      }
    }
    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()))
    } finally {
      tool.busy = false
      if (startButton?.isConnected) {
        // Re-render to update disabled state and selection count reliably.
        this.renderTool()
      } else if (this.state.route?.name === 'tool') {
        this.renderTool()
      }
      const parts = []
      if (success) parts.push(`成功 ${success} 首`)
      if (failed) parts.push(`失败 ${failed} 首`)
      if (warningCount) parts.push(`${warningCount} 个文件回退为浏览器下载`)
      this.toast(`歌词 / 封面任务完成：${parts.join('，') || '没有生成文件'}`, failed ? 'error' : 'success', 6000)
    }
  }

  getSaveDirectory() {
    return this.state.settings.saveMode === 'folder' ? this.state.dirHandle : null
  }

  openToolWithSongs(songs) {
    if (!songs?.length) {
      this.toast('请先选择歌曲。', 'info')
      return
    }
    const tool = this.emptyTool()
    tool.input = songs.map((song) => song.id).join('\n')
    tool.items = songs.map((song) => ({ uid: makeUid('tool'), song, status: 'idle', message: '' }))
    tool.selected = new Set(tool.items.map((item) => item.uid))
    this.state.tool = tool
    location.hash = '#/tool'
  }

  async quickSaveLyric(id) {
    const song = this.getSongFromCache(id)
    if (!song) return
    const key = `lyric:${id}`
    if (this.state.quickBusy.has(key)) return
    this.state.quickBusy.add(key)
    const button = document.querySelector(`[data-action="save-lyric"][data-id="${String(id).replace(/"/g, '')}"]`)
    if (button) button.disabled = true
    try {
      if (!this.client.base) throw new ApiError('尚未配置 API 网关，请先前往「设置」连接 API。')
      const data = await this.client.lyric(song.id)
      const lyric = extractLyrics(data, { translation: this.state.settings.includeTranslation })
      if (!lyric) throw new ApiError('这首歌暂时没有可保存的歌词。')
      const name = filenameFromTemplate(this.state.settings.filenameTemplate, song, 'lrc')
      const result = await saveFileSmart(new Blob([lyric], { type: 'text/plain;charset=utf-8' }), name, this.getSaveDirectory())
      this.toast(`歌词已保存：${result.finalName}${result.warning ? `（${result.warning}）` : ''}`, 'success')
    } catch (error) {
      this.toast(`保存歌词失败：${error.message}`, 'error')
    } finally {
      this.state.quickBusy.delete(key)
      if (button?.isConnected) button.disabled = false
    }
  }

  async quickSaveCover(id) {
    const song = this.getSongFromCache(id)
    if (!song) return
    const key = `cover:${id}`
    if (this.state.quickBusy.has(key)) return
    this.state.quickBusy.add(key)
    const button = document.querySelector(`[data-action="save-cover"][data-id="${String(id).replace(/"/g, '')}"]`)
    if (button) button.disabled = true
    try {
      const cover = await this.fetchToolCover(song)
      if (!cover) throw new ApiError('这首歌没有可保存的封面。')
      const name = filenameFromTemplate(this.state.settings.filenameTemplate, song, cover.ext)
      const result = await saveFileSmart(new Blob([cover.bytes], { type: cover.mime }), name, this.getSaveDirectory())
      this.toast(`封面已保存：${result.finalName}${result.warning ? `（${result.warning}）` : ''}`, 'success')
    } catch (error) {
      this.toast(`保存封面失败：${error.message}`, 'error')
    } finally {
      this.state.quickBusy.delete(key)
      if (button?.isConnected) button.disabled = false
    }
  }

  // -----------------------------------------------------------------------
  // Settings
  // -----------------------------------------------------------------------
  apiStateHtml() {
    const status = this.state.apiStatus
    if (status === 'ok') return `<span class="status-dot ok"></span> 已连接${this.state.apiKind === 'yunshi' ? ' · 云拾网关' : ' · NCMAPI 兼容接口'}`
    if (status === 'bad') return `<span class="status-dot bad"></span> 连接异常，请检查地址或网络`
    if (status === 'none') return `<span class="status-dot warn"></span> 尚未连接 API`
    return `<span class="spinner sm"></span> 正在检测连接…`
  }

  qualityOptionHtml(quality) {
    const checked = this.state.settings.quality === quality.id
    const badge = LOSSLESS_LEVELS.has(quality.id)
      ? `<span class="badge badge-accent">FLAC</span><span class="badge badge-vip">SVIP</span>`
      : `<span class="badge">${esc(quality.format)} · ${esc(quality.tier)}</span>`
    return `<label class="quality-option">
      <input type="radio" name="settings-quality" data-quality-radio value="${quality.id}" ${checked ? 'checked' : ''}>
      <span class="quality-option-body">
        <span class="quality-option-name">${esc(quality.label)} ${badge}</span>
        <span class="quality-option-meta">${esc(quality.detail)}${LOSSLESS_LEVELS.has(quality.id) ? ' · 必须返回真正的 FLAC' : ''}</span>
      </span>
    </label>`
  }

  toggleRowHtml(key, title, desc) {
    const checked = this.state.settings[key]
    return `<div class="toggle-row">
      <div class="toggle-copy"><strong>${title}</strong><small>${desc}</small></div>
      <label class="toggle"><input type="checkbox" data-setting="${key}" ${checked ? 'checked' : ''} aria-label="${esc(title)}"><span class="toggle-track"></span></label>
    </div>`
  }

  renderSettings() {
    const s = this.state.settings
    const profile = this.state.account?.profile || null
    const supportsFolder = typeof window.showDirectoryPicker === 'function'
    const dirName = this.state.dirHandle?.name || ''
    const folderMode = s.saveMode === 'folder'
    const apiStateClass = this.state.apiStatus === 'ok' ? 'ok' : this.state.apiStatus === 'bad' ? 'bad' : ''
    const qualityOptions = QUALITIES.map((quality) => this.qualityOptionHtml(quality)).join('')
    const exampleName = filenameFromTemplate(s.filenameTemplate, EXAMPLE_SONG, 'flac')

    const accountCard = profile
      ? `<div class="login-card">
          <span class="login-avatar">${avatarHtml(profile, 'lg')}</span>
          <div class="login-text">
            <div class="login-name">${esc(profile.nickname || '网易云用户')}${vipBadgeFor(profile)}</div>
            <div class="login-meta">${profile.userId ? `用户 ID ${esc(profile.userId)}` : '已登录'} · 会员状态来自网易云接口${this.state.account?.account?.createTime ? ` · 注册于 ${esc(fmtDate(this.state.account.account.createTime))}` : ''}</div>
          </div>
          <div class="login-actions">
            <button class="btn" type="button" data-action="account-refresh">${icon('retry', 15)} 刷新状态</button>
            <button class="btn" type="button" data-action="copy-cookie" title="复制登录信息，发送到另一台设备的云拾中导入">${icon('link', 15)} 复制登录信息</button>
            <button class="btn btn-danger" type="button" data-action="logout">${icon('logout', 15)} 退出登录</button>
          </div>
        </div>
        <div class="security-note">${icon('info', 16)}<span>在手机上使用？可以点击「复制登录信息」，把它发送到手机，然后在手机端「设置 → 账号与会员 → 手动导入 Cookie」中粘贴。复制的内容等同于登录凭证，请只发送到你自己的设备，并在导入后删除聊天记录。</span></div>`
      : `<div class="login-card">
          <span class="login-avatar">${avatarHtml(null, 'lg')}</span>
          <div class="login-text">
            <div class="login-name">尚未登录</div>
            <div class="login-meta">扫码登录最安全；也可以在下方粘贴浏览器 Cookie。无损及以上音质需要具备对应权益的账号。</div>
          </div>
          <div class="login-actions">
            <button class="btn btn-primary" type="button" data-action="login-qr">${icon('qr', 15)} 扫码登录</button>
            <button class="btn" type="button" data-action="focus-cookie">${icon('link', 15)} 导入 Cookie</button>
          </div>
        </div>`

    const cookieForm = profile
      ? ''
      : `<div class="field" id="cookie-box" style="margin-top:14px">
          <label for="cookie-input">手动导入 Cookie</label>
          <textarea id="cookie-input" class="textarea mono" rows="3" spellcheck="false" placeholder="MUSIC_U=...; __csrf=..."></textarea>
          <div class="form-actions">
            <button class="btn btn-primary" type="button" data-action="import-cookie">${icon('check', 15)} 验证并导入</button>
            <span class="hint">也可以在浏览器中登录 music.163.com，从开发者工具 → Application → Cookies 复制 <code>MUSIC_U</code> 和 <code>__csrf</code>。</span>
          </div>
        </div>`
    const cookieNote = `<div class="security-note">${icon('shield', 16)}<span>Cookie 等同于登录凭证，只保存在当前浏览器的本地存储中，并随请求发送到你在上方配置的 API 网关；网关不会保存或记录它。请勿在公共设备上登录，也不要把 Cookie 发给他人。</span></div>`

    this.view.innerHTML = `
      <div class="page-head">
        <div>
          <div class="page-kicker">PREFERENCES</div>
          <h1 class="page-title">设置</h1>
          <p class="page-sub">连接 API、导入账号、选择默认音质与下载方式。所有登录信息只保存在这台设备的浏览器中。</p>
        </div>
        <div class="page-actions">
          <a class="btn btn-ghost" href="./guide.html" target="_blank" rel="noopener">${icon('help', 16)} 部署与使用说明</a>
        </div>
      </div>
      <div class="settings-grid">
        <section class="settings-card wide">
          <div class="card-head">
            <span class="card-icon">${icon('link', 19)}</span>
            <div>
              <h2 class="card-title">API 网关</h2>
              <p class="card-desc">浏览器直接请求网易云接口会遇到跨域限制，需要一个 CORS 网关。网关只转发搜索、解析、歌曲地址和歌词请求，不保存 Cookie。</p>
            </div>
          </div>
          <div class="api-row">
            <input id="api-base" class="input mono" type="url" value="${esc(s.apiBase)}" placeholder="http://localhost:8787/api 或 https://你的-worker.workers.dev" spellcheck="false" autocomplete="off">
            <button class="btn btn-primary" type="button" data-action="api-save">测试并保存</button>
          </div>
          <div class="form-actions" style="margin-top:11px">
            <span class="api-state ${apiStateClass}" id="api-state">${this.apiStateHtml()}</span>
            <span class="spacer"></span>
            <a class="help-link" href="./guide.html" target="_blank" rel="noopener">如何部署 API ${icon('external', 13)}</a>
          </div>
          <p class="hint" style="margin-top:10px">使用本仓库的 <code>node server.mjs</code> 或在 Cloudflare Worker 中同时托管 PWA 时，可以留空让应用自动连接同源 <code>/api</code>。纯静态托管（GitHub Pages、Netlify 等）必须填写一个可访问的 API 网关地址。它也兼容通用 NeteaseCloudMusicApi 服务。</p>
        </section>

        <section class="settings-card">
          <div class="card-head">
            <span class="card-icon">${icon('artist', 19)}</span>
            <div>
              <h2 class="card-title">账号与会员</h2>
              <p class="card-desc">扫码登录会自动取得 Cookie；导入 Cookie 适合扫码不方便时使用。</p>
            </div>
          </div>
          ${accountCard}
          ${cookieForm}
          ${cookieNote}
        </section>

        <section class="settings-card">
          <div class="card-head">
            <span class="card-icon">${icon('sparkle', 19)}</span>
            <div>
              <h2 class="card-title">默认下载音质</h2>
              <p class="card-desc">所有下载入口都会使用这里的设置。歌曲实际可用的最高音质取决于账号权益、版权和歌曲本身。</p>
            </div>
          </div>
          <div class="quality-options">${qualityOptions}</div>
          <div class="field" style="margin-top:16px">
            <label for="playback-quality">在线播放音质</label>
            <select id="playback-quality" class="select" data-playback-quality>
              ${QUALITIES.map((quality) => `<option value="${quality.id}" ${quality.id === s.playbackQuality ? 'selected' : ''}>${esc(quality.label)}${LOSSLESS_LEVELS.has(quality.id) ? ' · FLAC' : ''}（${esc(quality.detail)}）</option>`).join('')}
            </select>
            <span class="hint">仅影响在线听歌，不影响下载。默认「极高」兼容性最好；选择无损及以上时，若接口只返回 MP3 或浏览器无法解码 FLAC，会明确提示失败，不会静默降级。实际音质仍受会员权益、版权和音源限制。</span>
          </div>
          <div class="notice info" style="margin-top:14px">${icon('shield', 17)}<div><strong>无损及以上只保存真正的 FLAC</strong><p>若接口为无损、Hi-Res 或超清母带请求返回 MP3，任务会被标记为失败，不会生成后缀为 .flac 的假无损文件。在线播放使用同样严格的音质校验。</p></div></div>
        </section>

        <section class="settings-card wide">
          <div class="card-head">
            <span class="card-icon">${icon('settings', 19)}</span>
            <div>
              <h2 class="card-title">下载与元数据</h2>
              <p class="card-desc">设置下载时如何处理音频文件、歌词与封面。MP3 使用 ID3v2.3，FLAC 使用 Vorbis Comment 与 PICTURE。</p>
            </div>
          </div>
          <div class="download-options-grid">
            <div>
              ${this.toggleRowHtml('embedMeta', '写入内嵌元数据', '把标题、艺人、专辑、音轨号等写入 MP3 / FLAC 文件标签。关闭后只保存原始音频。')}
              ${this.toggleRowHtml('embedCover', '内嵌封面', '在音频文件中嵌入专辑封面。需要开启“写入内嵌元数据”。')}
              ${this.toggleRowHtml('embedLyrics', '内嵌歌词', '把歌词写入 MP3 的 USLT 或 FLAC 的 LYRICS 字段，适合本地播放器显示。')}
              ${this.toggleRowHtml('sidecarLyrics', '另存歌词文件', '在音频文件旁额外保存一份 .lrc，文件名与音频一致。')}
              ${this.toggleRowHtml('sidecarCover', '另存封面文件', '在音频文件旁额外保存一份封面图片。')}
              ${this.toggleRowHtml('includeTranslation', '歌词包含翻译', '存在翻译歌词时，在原文下一行追加对应时间的译文。')}
            </div>
            <div class="form-stack">
              <div class="field">
                <label for="filename-template">文件名模板</label>
                <input id="filename-template" class="input mono" type="text" value="${esc(s.filenameTemplate)}" maxlength="160" spellcheck="false" autocomplete="off">
                <span class="hint">可用变量：<code>{title}</code> <code>{artists}</code> <code>{album}</code> <code>{track}</code> <code>{year}</code> <code>{id}</code>。非法字符会自动替换。</span>
                <span class="hint">示例：<strong id="filename-preview">${esc(exampleName)}</strong></span>
              </div>
              <div class="field-row">
                <div class="field">
                  <label for="concurrency">同时下载数量</label>
                  <select id="concurrency" class="select" data-setting-number="concurrency">
                    ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${Number(s.concurrency) === n ? 'selected' : ''}>${n} 首</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>浏览器下载</label>
                  <div class="hint" style="padding-top:6px">每首音频会作为一个独立文件保存；批量时请允许浏览器下载多个文件。</div>
                </div>
              </div>
              <div class="field">
                <span class="field-label">保存位置</span>
                ${supportsFolder
                  ? `<div class="folder-status">${icon('folder', 16)} <span>${folderMode ? (dirName ? `已选择文件夹：<strong>${esc(dirName)}</strong>` : '已选择文件夹模式，但尚未选择文件夹（会回退为浏览器下载）') : '浏览器默认下载目录'}</span></div>
                     <div class="form-actions">
                       <button class="btn" type="button" data-action="folder-pick">${icon('folder', 15)} ${dirName ? '更换文件夹' : '选择下载文件夹'}</button>
                       ${folderMode ? `<button class="btn btn-ghost" type="button" data-action="folder-clear">改用浏览器下载</button>` : ''}
                     </div>
                     <span class="hint">选择文件夹使用 File System Access API，仅在 HTTPS 或 localhost 的 Chromium 浏览器可用；页面刷新后需要重新选择。其他浏览器会自动使用默认下载目录。</span>`
                  : `<div class="folder-status">${icon('folder', 16)} <span>当前浏览器不支持直接选择文件夹，将使用浏览器默认下载目录。</span></div>
                     <span class="hint">批量保存时，请在浏览器询问时允许“下载多个文件”。Chrome / Edge 桌面版支持选择文件夹。</span>`}
              </div>
            </div>
          </div>
        </section>

        <section class="settings-card wide">
          <div class="card-head">
            <span class="card-icon">${icon('info', 19)}</span>
            <div>
              <h2 class="card-title">关于云拾</h2>
              <p class="card-desc">一个不依赖框架与构建步骤的网易云音乐 PWA。</p>
            </div>
          </div>
          <div class="about-text">
            <p>云拾使用你配置的 API 网关调用网易云音乐网页接口，并在浏览器本地完成在线播放、同步歌词、评论查看与发布、音频下载、标签写入和文件保存。服务端不保存任务，音频也不会经过 API 网关。</p>
            <p>在线播放的音质以接口实际返回为准：会员权益、版权和音源决定可用音质，浏览器是否支持 FLAC 解码也会影响无损播放。发布评论必须登录网易云账号，并可能受到网易云风控或账号限制。</p>
            <p><strong>请仅下载你有权保存的音乐。</strong>会员权益、可下载音质与曲目可用性以网易云音乐官方为准；本项目与网易云音乐官方无关，也不提供绕过版权保护的功能。</p>
          </div>
          <dl class="kv" style="margin-top:14px">
            <dt>版本</dt><dd>v${esc(APP_VERSION)}</dd>
            <dt>音频标签</dt><dd>MP3 · ID3v2.3 ｜ FLAC · Vorbis Comment + PICTURE</dd>
            <dt>登录方式</dt><dd>网易云 App 扫码 ｜ 手动导入 Cookie</dd>
            <dt>界面语言</dt><dd>简体中文</dd>
          </dl>
        </section>
      </div>`
  }

  setQuality(value) {
    if (!QUALITIES.some((quality) => quality.id === value)) return
    this.state.settings.quality = value
    this.persistSettings()
    this.syncQualityControls()
    const preview = document.getElementById('filename-preview')
    if (preview) preview.textContent = filenameFromTemplate(this.state.settings.filenameTemplate, EXAMPLE_SONG, 'flac')
  }

  setPlaybackQuality(value) {
    if (!QUALITIES.some((quality) => quality.id === value)) return
    this.state.settings.playbackQuality = value
    this.persistSettings()
    document.querySelectorAll('[data-playback-quality]').forEach((select) => {
      select.value = value
    })
  }

  setSetting(key, value) {
    if (!(key in this.state.settings)) return
    this.state.settings[key] = value
    this.persistSettings()
    if (key === 'concurrency') this.manager.pump()
  }

  // -----------------------------------------------------------------------
  // Login flows
  // -----------------------------------------------------------------------
  renderQrModal() {
    this.modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="qr-title">
        <div class="modal-head">
          <div>
            <h2 class="modal-title" id="qr-title">扫码登录</h2>
            <p class="modal-sub">使用网易云音乐 App 扫描二维码，并在手机上确认登录。</p>
          </div>
          <button class="modal-close" type="button" data-action="modal-close" aria-label="关闭">${icon('close', 17)}</button>
        </div>
        <div class="modal-body">
          <div class="qr-box" id="qr-box"><span class="spinner"></span></div>
          <div class="qr-status" id="qr-status">正在生成二维码…</div>
          <p class="qr-hint">二维码由网易云音乐登录接口生成，仅用于本次登录。登录成功后，Cookie 会保存在当前浏览器本地。</p>
          <div style="display:flex;justify-content:center">
            <button class="btn btn-soft btn-sm" id="qr-refresh" type="button" data-action="qr-refresh" hidden>${icon('retry', 15)} 刷新二维码</button>
          </div>
        </div>
      </div>
    </div>`
  }

  closeModal() {
    if (this.state.modalTimer) {
      clearTimeout(this.state.modalTimer)
      this.state.modalTimer = null
    }
    this.state.modalToken += 1
    this.state.modalOpen = false
    this.modalRoot.innerHTML = ''
  }

  setQrStatus(text, className = '') {
    const el = document.getElementById('qr-status')
    if (!el) return
    el.className = `qr-status ${className}`
    el.textContent = text
  }

  showQrRefresh() {
    const button = document.getElementById('qr-refresh')
    if (button) button.hidden = false
  }

  async startQrFlow() {
    if (!this.client.base) {
      this.toast('请先在设置中连接 API 网关。', 'error')
      location.hash = '#/settings'
      return
    }
    this.closeModal()
    const token = ++this.state.modalToken
    this.state.modalOpen = true
    this.renderQrModal()
    try {
      const key = await this.client.qrKey()
      if (token !== this.state.modalToken) return
      this.qrKey = key
      const url = `https://music.163.com/login?codekey=${encodeURIComponent(key)}`
      let svg = ''
      try {
        const qr = window.qrcode(0, 'M')
        qr.addData(url)
        qr.make()
        svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true })
      } catch (error) {
        console.warn('[yunshi] QR render failed', error)
      }
      const box = document.getElementById('qr-box')
      if (box) {
        box.innerHTML = svg || `<div style="color:#1a1111;font-size:12px;padding:20px;text-align:center;word-break:break-all">无法生成二维码图片，请刷新重试。<br>${esc(url)}</div>`
      }
      this.setQrStatus('请打开网易云音乐 App，扫一扫登录', '')
      this.pollQr(key, token)
    } catch (error) {
      if (token !== this.state.modalToken) return
      this.setQrStatus(`生成二维码失败：${error.message}`, 'error')
      this.showQrRefresh()
    }
  }

  pollQr(key, token) {
    const tick = async () => {
      if (token !== this.state.modalToken) return
      const client = this.client
      try {
        const result = await client.qrCheck(key)
        if (token !== this.state.modalToken) return
        const code = Number(result.code ?? result.data?.code)
        if (code === 800) {
          this.setQrStatus('二维码已过期，请点击刷新。', 'error')
          this.showQrRefresh()
          return
        }
        if (code === 801) {
          this.setQrStatus('等待扫码…', '')
        } else if (code === 802) {
          this.setQrStatus('已扫码，请在手机上确认登录。', 'scanned')
        } else if (code === 803) {
          this.setQrStatus('登录成功，正在验证账号…', 'success')
          const rawCookie = Array.isArray(result.cookie) ? result.cookie.join('; ') : result.cookie || result.data?.cookie || ''
          try {
            const account = await this.acceptCookie(rawCookie)
            if (token === this.state.modalToken) this.closeModal()
            this.toast(`已登录：${account.profile.nickname}`, 'success')
          } catch (error) {
            if (token === this.state.modalToken) {
              this.setQrStatus(`登录失败：${error.message}`, 'error')
              this.showQrRefresh()
            }
          }
          return
        } else {
          this.setQrStatus(result.message || result.msg || '登录状态异常，请刷新二维码重试。', 'error')
          this.showQrRefresh()
          return
        }
      } catch (error) {
        if (token !== this.state.modalToken) return
        this.setQrStatus(`查询登录状态失败：${error.message}`, 'error')
        this.showQrRefresh()
        return
      }
      this.state.modalTimer = setTimeout(tick, 2000)
    }
    this.state.modalTimer = setTimeout(tick, 1500)
  }

  // -----------------------------------------------------------------------
  // Toasts
  // -----------------------------------------------------------------------
  toast(message, type = 'info', duration = 4200) {
    const host = this.toastRoot
    if (!host) return
    const el = document.createElement('div')
    el.className = `toast ${type}`
    el.setAttribute('role', type === 'error' ? 'alert' : 'status')
    const iconName = type === 'success' ? 'check' : type === 'error' ? 'info' : 'info'
    el.innerHTML = `${icon(iconName, 17)}<div>${esc(message)}</div>`
    host.appendChild(el)
    while (host.children.length > 4) host.firstElementChild?.remove()
    setTimeout(() => {
      el.classList.add('leaving')
      setTimeout(() => el.remove(), 220)
    }, duration)
  }

  // -----------------------------------------------------------------------
  // Events
  // -----------------------------------------------------------------------
  bindGlobalEvents() {
    document.addEventListener('click', (event) => this.handleClick(event))
    document.addEventListener('change', (event) => this.handleChange(event))
    document.addEventListener('input', (event) => this.handleInput(event))
    document.addEventListener('submit', (event) => this.handleSubmit(event))
    document.addEventListener('keydown', (event) => this.handleKeydown(event))
    // Broken cover/avatar images hide themselves so the gradient fallback shows.
    document.addEventListener(
      'error',
      (event) => {
        const target = event.target
        if (target instanceof HTMLImageElement && target.classList.contains('cover-img')) {
          target.style.display = 'none'
        }
      },
      true,
    )
    window.addEventListener('hashchange', () => {
      window.scrollTo({ top: 0, behavior: 'auto' })
      this.handleRoute().catch((error) => console.error('[yunshi] route failed', error))
    })
  }

  async handleClick(event) {
    if (event.target?.id === 'modal-backdrop') {
      this.closeModal()
      return
    }
    const element = event.target.closest?.('[data-action]')
    if (!element) return
    const action = element.dataset.action
    const run = async () => {
      switch (action) {
        case 'modal-close':
          this.closeModal()
          break
        case 'qr-refresh':
          await this.startQrFlow()
          break
        case 'search-tab': {
          const type = element.dataset.type
          const q = this.state.route?.q || ''
          if (!q) return
          location.hash = searchHash(q, type, 1)
          break
        }
        case 'search-page': {
          const page = Math.max(1, Number(element.dataset.page) || 1)
          const q = this.state.route?.q || ''
          const type = this.state.route?.type || 'songs'
          if (!q) return
          location.hash = searchHash(q, type, page)
          break
        }
        case 'search-retry':
          if (this.state.route?.name === 'search') await this.loadSearch(this.state.route, { force: true })
          break
        case 'download-song': {
          const song = this.getSongFromCache(element.dataset.id)
          if (song) this.queueSongs([song])
          break
        }
        case 'play-song': {
          const { list, index } = this.getPlaybackQueue(element.dataset.id)
          if (!list.length) {
            this.toast('找不到可播放的歌曲，请刷新页面后重试。', 'info')
            break
          }
          this.player.play(list, index)
          break
        }
        case 'play-all': {
          let songs = []
          if (element.dataset.scope === 'single') {
            const entity = this.state.entity
            songs = entity?.data ? [entity.data] : []
          } else if (this.state.route?.name === 'entity') {
            songs = this.getEntityTracks()
          }
          if (!songs.length) {
            this.toast('当前没有可播放的歌曲。', 'info')
            break
          }
          this.player.play(songs, 0)
          break
        }
        case 'save-lyric':
          await this.quickSaveLyric(element.dataset.id)
          break
        case 'save-cover':
          await this.quickSaveCover(element.dataset.id)
          break
        case 'entity-retry':
          if (this.state.route?.name === 'entity') await this.loadEntity(this.state.route.type, this.state.route.id, { force: true })
          break
        case 'artist-mode':
          await this.handleArtistMode(element.dataset.mode)
          break
        case 'download-selected': {
          const songs = this.getSelectedEntitySongs()
          if (!songs.length) this.toast('请先勾选歌曲。', 'info')
          else this.queueSongs(songs)
          break
        }
        case 'download-all':
          await this.downloadEntityAll()
          break
        case 'entity-to-tool': {
          const scope = element.dataset.scope
          const entity = this.state.entity
          let songs = []
          if (scope === 'single') songs = entity?.data ? [entity.data] : []
          else if (scope === 'selected') songs = this.getSelectedEntitySongs()
          this.openToolWithSongs(songs)
          break
        }
        case 'tool-parse':
          if (this.state.tool.loading) return
          await this.resolveToolInput()
          break
        case 'tool-clear':
          this.clearTool()
          break
        case 'tool-start':
          await this.runToolDownload()
          break
        case 'queue-pause':
          this.manager.pause()
          break
        case 'queue-resume':
          this.manager.resume()
          break
        case 'queue-retry-all':
          this.manager.retryFailed()
          break
        case 'queue-clear-finished':
          this.manager.clearFinished()
          break
        case 'task-cancel':
          this.manager.cancel(element.dataset.uid)
          break
        case 'task-retry':
          this.manager.retry(element.dataset.uid)
          break
        case 'task-remove':
          this.manager.remove(element.dataset.uid)
          break
        case 'login-qr':
          await this.startQrFlow()
          break
        case 'focus-cookie': {
          const box = document.getElementById('cookie-input')
          if (box) {
            box.scrollIntoView({ behavior: 'smooth', block: 'center' })
            box.focus({ preventScroll: true })
          }
          break
        }
        case 'import-cookie': {
          const textarea = document.getElementById('cookie-input')
          const raw = textarea?.value || ''
          if (!raw.trim()) {
            this.toast('请先粘贴 Cookie。', 'info')
            break
          }
          element.disabled = true
          const original = element.innerHTML
          element.innerHTML = '<span class="spinner sm"></span> 验证中…'
          try {
            const account = await this.acceptCookie(raw)
            this.toast(`已登录：${account.profile.nickname}`, 'success')
          } catch (error) {
            this.toast(`导入失败：${error.message}`, 'error')
          } finally {
            if (element.isConnected) {
              element.disabled = false
              element.innerHTML = original
            }
          }
          break
        }
        case 'copy-cookie': {
          if (!this.state.cookie) {
            this.toast('当前没有可复制的登录信息。', 'info')
            break
          }
          let copied = false
          try {
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(this.state.cookie)
              copied = true
            }
          } catch {
            copied = false
          }
          if (!copied) {
            const area = document.createElement('textarea')
            area.value = this.state.cookie
            area.setAttribute('readonly', '')
            area.style.position = 'fixed'
            area.style.left = '-9999px'
            area.style.opacity = '0'
            document.body.appendChild(area)
            area.select()
            try {
              copied = document.execCommand('copy')
            } catch {
              copied = false
            }
            area.remove()
          }
          this.toast(
            copied
              ? '登录信息已复制。请只发送到你自己的设备，在手机端「手动导入 Cookie」中粘贴，导入后删除聊天记录。'
              : '复制失败，请检查浏览器剪贴板权限后重试。',
            copied ? 'success' : 'error',
            7000,
          )
          break
        }
        case 'logout':
          this.clearSession()
          this.toast('已退出登录，本地保存的 Cookie 已清除。', 'success')
          break
        case 'account-refresh':
          await this.validateSession({ manual: true })
          break
        case 'api-save': {
          const input = document.getElementById('api-base')
          const base = input?.value || ''
          const original = element.innerHTML
          element.disabled = true
          element.innerHTML = '<span class="spinner sm"></span> 测试中…'
          try {
            await this.applyApiBase(base)
            this.toast('API 已连接并保存。', 'success')
            if (this.state.route?.name === 'settings') this.renderSettings()
          } catch (error) {
            this.toast(`连接失败：${error.message}`, 'error')
            if (element.isConnected) {
              element.disabled = false
              element.innerHTML = original
            }
            const apiState = document.getElementById('api-state')
            if (apiState) apiState.innerHTML = `<span class="status-dot bad"></span> ${esc(error.message)}`
          }
          break
        }
        case 'folder-pick': {
          if (typeof window.showDirectoryPicker !== 'function') {
            this.toast('当前浏览器不支持选择文件夹。', 'info')
            break
          }
          try {
            const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'yunshi-downloads' })
            this.state.dirHandle = handle
            this.state.settings.saveMode = 'folder'
            this.persistSettings()
            this.toast(`下载文件夹已设为：${handle.name}`, 'success')
            if (this.state.route?.name === 'settings') this.renderSettings()
          } catch (error) {
            if (error?.name !== 'AbortError') this.toast(`无法选择文件夹：${error.message}`, 'error')
          }
          break
        }
        case 'folder-clear':
          this.state.dirHandle = null
          this.state.settings.saveMode = 'browser'
          this.persistSettings()
          this.toast('已改用浏览器默认下载。', 'success')
          if (this.state.route?.name === 'settings') this.renderSettings()
          break
        case 'install': {
          if (!this.state.installPrompt) {
            this.toast('请在浏览器菜单中选择“安装应用”或“添加到主屏幕”。', 'info')
            break
          }
          const promptEvent = this.state.installPrompt
          this.state.installPrompt = null
          this.updateInstallButton()
          promptEvent.prompt()
          await promptEvent.userChoice.catch(() => null)
          break
        }
        default:
          break
      }
    }
    try {
      // Let form submissions proceed through the submit handler, but prevent
      // default behavior for in-page action buttons (none are links here).
      await run()
    } catch (error) {
      console.error('[yunshi] action failed', action, error)
      this.toast(error.message || '操作失败，请重试。', 'error')
    }
  }

  async handleChange(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.matches('[data-song-select]')) {
      const entity = this.state.entity
      if (!entity) return
      const id = String(target.dataset.songSelect)
      if (target.checked) entity.selected.add(id)
      else entity.selected.delete(id)
      this.updateEntitySelectionUI()
      return
    }
    if (target.id === 'entity-select-all') {
      const entity = this.state.entity
      if (!entity) return
      const tracks = this.getEntityTracks()
      for (const song of tracks) {
        if (target.checked) entity.selected.add(String(song.id))
        else entity.selected.delete(String(song.id))
      }
      this.updateEntitySelectionUI()
      return
    }
    if (target.matches('[data-tool-select]')) {
      const tool = this.state.tool
      const uidValue = target.dataset.toolSelect
      if (target.checked) tool.selected.add(uidValue)
      else tool.selected.delete(uidValue)
      this.updateToolSelectionUI()
      return
    }
    if (target.id === 'tool-select-all') {
      const tool = this.state.tool
      if (target.checked) tool.selected = new Set(tool.items.map((item) => item.uid))
      else tool.selected.clear()
      document.querySelectorAll('[data-tool-select]').forEach((checkbox) => {
        checkbox.checked = tool.selected.has(checkbox.dataset.toolSelect)
      })
      this.updateToolSelectionUI()
      return
    }
    if (target.matches('[data-tool-option]')) {
      const key = target.dataset.toolOption
      if (key in this.state.tool.options) this.state.tool.options[key] = target.checked
      return
    }
    if (target.matches('[data-quality-select]')) {
      this.setQuality(target.value)
      return
    }
    if (target.matches('[data-quality-radio]')) {
      this.setQuality(target.value)
      return
    }
    if (target.matches('[data-playback-quality]')) {
      this.setPlaybackQuality(target.value)
      return
    }
    if (target.matches('[data-setting]')) {
      this.setSetting(target.dataset.setting, target.checked)
      return
    }
    if (target.matches('[data-setting-number]')) {
      this.setSetting(target.dataset.settingNumber, Number(target.value))
      return
    }
    if (target.id === 'filename-template') {
      const value = target.value.trim() || DEFAULT_TEMPLATE
      this.setSetting('filenameTemplate', value)
      this.updateFilenamePreview()
      return
    }
  }

  handleInput(event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (target.id === 'search-input') {
      this.syncSearchClear()
      return
    }
    if (target.id === 'tool-input') {
      this.state.tool.input = target.value
      return
    }
    if (target.id === 'filename-template') {
      this.state.settings.filenameTemplate = target.value || DEFAULT_TEMPLATE
      this.updateFilenamePreview()
    }
  }

  updateFilenamePreview() {
    const preview = document.getElementById('filename-preview')
    if (preview) preview.textContent = filenameFromTemplate(this.state.settings.filenameTemplate, EXAMPLE_SONG, 'flac')
  }

  async handleSubmit(event) {
    const form = event.target
    if (!(form instanceof HTMLFormElement)) return
    if (form.id === 'search-form') {
      await this.handleSearchSubmit(event)
      return
    }
    if (form.id === 'link-form') {
      await this.handleLinkSubmit(event)
      return
    }
    if (form.id === 'tool-form') {
      event.preventDefault()
      await this.resolveToolInput()
    }
  }

  handleKeydown(event) {
    if (event.key === 'Escape' && this.state.modalOpen) {
      this.closeModal()
      return
    }
    if (event.key === 'Escape' && this.player?.overlayOpen) {
      this.player.closeOverlay()
      return
    }
    const target = event.target
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target?.isContentEditable
    if ((event.key === 'k' && (event.ctrlKey || event.metaKey)) || (event.key === '/' && !isTyping)) {
      if (event.key === '/' && isTyping) return
      const input = document.getElementById('search-input')
      if (input) {
        event.preventDefault()
        input.focus()
        input.select()
      }
    }
  }
}

const app = new App()
window.__YUNSHI_APP__ = app
app.init().catch((error) => {
  console.error('[yunshi] boot failed', error)
  const view = document.getElementById('view')
  if (view) {
    view.innerHTML = `<div class="empty"><span class="empty-icon">${icon('info', 24)}</span><h2 class="empty-title">应用启动失败</h2><p class="empty-text">${esc(error.message || '未知错误')}</p><a class="btn btn-primary" href="./">重新加载</a></div>`
  }
})
