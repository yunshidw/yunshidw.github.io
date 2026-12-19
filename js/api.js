/**
 * Client for a NeteaseCloudMusicApi-compatible gateway (including the bundled
 * `api/` worker / local server). Auth cookies are sent in the POST body, never
 * in a URL, so they do not end up in proxy logs or browser history.
 */
import {
  LOSSLESS_LEVELS,
  formatFromUrl,
  normalizeBaseUrl,
  normalizeSong,
  qualityById,
} from './util.js'

export class ApiError extends Error {
  constructor(message, { code = 0, status = 0, cause = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.cause = cause
  }
}

function mergeSignals(signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

function messageFrom(data, fallback = '请求失败') {
  return (
    data?.msg ||
    data?.message ||
    data?.data?.msg ||
    data?.data?.message ||
    fallback
  )
}

export class NcmClient {
  constructor(base, { cookie = '', timeout = 20000 } = {}) {
    this.base = normalizeBaseUrl(base)
    this.cookie = cookie || ''
    this.timeout = timeout
  }

  withCookie(cookie) {
    return new NcmClient(this.base, { cookie, timeout: this.timeout })
  }

  _url(path) {
    if (!this.base) throw new ApiError('尚未配置 API 网关，请先前往「设置」连接 API。')
    return `${this.base}${path}`
  }

  async _request(path, params = {}, { method = 'POST', signal, timeout = this.timeout, allowHttpError = false } = {}) {
    const url = this._url(path)
    const body = { ...params }
    if (this.cookie) body.cookie = this.cookie
    if (params.cookie !== undefined) body.cookie = params.cookie
    const guard = mergeSignals(signal, timeout)
    let response
    try {
      const init = {
        method,
        headers: { Accept: 'application/json' },
        signal: guard.signal,
      }
      if (method === 'POST') {
        init.headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      response = await fetch(url, init)
    } catch (error) {
      guard.cleanup()
      if (signal?.aborted) throw new ApiError('已取消', { code: 0, cause: error })
      if (guard.timedOut()) throw new ApiError('API 请求超时，请检查网络或稍后重试。', { code: 0, cause: error })
      throw new ApiError('无法连接 API 网关，请检查地址、网络与 HTTPS 证书。', { code: 0, cause: error })
    }
    const raw = await response.text()
    guard.cleanup()
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      if (allowHttpError && !response.ok) return null
      throw new ApiError(
        response.status === 404
          ? 'API 网关返回 404，请检查 API 地址是否填写正确。'
          : `API 返回了无法解析的内容（HTTP ${response.status}）。`,
        { status: response.status },
      )
    }
    if (!response.ok) {
      if (allowHttpError) return null
      throw new ApiError(messageFrom(data, `API 请求失败（HTTP ${response.status}）`), {
        code: Number(data?.code) || response.status,
        status: response.status,
      })
    }
    return data
  }

  /** Check whether an endpoint is a working gateway. */
  async health() {
    if (!this.base) return { ok: false, error: '尚未填写 API 地址' }
    // A dedicated health route is the cleanest signal.
    try {
      const response = await fetch(`${this.base}/health`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok) {
        const data = await response.json().catch(() => null)
        if (data?.ok && data.service === 'yunshi-api') {
          return { ok: true, kind: 'yunshi', version: data.version || '' }
        }
      }
    } catch {
      // Fall through to the NCMAPI probe.
    }
    // Stock NCMAPI has no /health route, so a tiny search is a good probe.
    try {
      const data = await this._request('/cloudsearch', { keywords: '测试', type: 1, limit: 1, offset: 0 }, { timeout: 9000, allowHttpError: true })
      if (data && Number(data.code) === 200) return { ok: true, kind: 'ncmapi' }
      return { ok: false, error: messageFrom(data, 'API 网关响应异常') }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  }

  async search(keywords, type = 1, limit = 30, offset = 0, signal) {
    const data = await this._request('/cloudsearch', { keywords, type, limit, offset }, { signal })
    if (Number(data.code) !== 200) throw new ApiError(messageFrom(data, '搜索失败'), { code: data.code })
    const result = data.result || {}
    return {
      songs: (result.songs || []).map(normalizeSong),
      playlists: result.playlists || [],
      albums: result.albums || [],
      artists: result.artists || [],
      counts: {
        songs: Number(result.songCount || 0),
        playlists: Number(result.playlistCount || 0),
        albums: Number(result.albumCount || 0),
        artists: Number(result.artistCount || 0),
      },
      order: result.order || [],
      raw: data,
    }
  }

  async songDetail(ids, signal) {
    const list = Array.isArray(ids) ? ids : String(ids).split(',')
    const clean = list.map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id))
    if (!clean.length) return []
    const data = await this._request('/song/detail', { ids: clean.join(',') }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取歌曲信息失败'), { code: data.code })
    return (data.songs || []).map(normalizeSong)
  }

  async playlistDetail(id, signal) {
    const data = await this._request('/playlist/detail', { id: String(id) }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取歌单失败'), { code: data.code })
    const playlist = data.playlist || {}
    return {
      id: String(playlist.id ?? id),
      name: playlist.name || '未命名歌单',
      cover: playlist.coverImgUrl || playlist.coverImg || '',
      creator: playlist.creator?.nickname || playlist.creator?.userId || '网易云音乐用户',
      creatorId: playlist.creator?.userId || playlist.userId || '',
      description: playlist.description || '',
      trackCount: Number(playlist.trackCount || (playlist.tracks || []).length),
      playCount: Number(playlist.playCount || 0),
      tags: Array.isArray(playlist.tags) ? playlist.tags : [],
      createTime: playlist.createTime || 0,
      updateTime: playlist.updateTime || 0,
      subscribedCount: Number(playlist.subscribedCount || 0),
      tracks: (playlist.tracks || []).map(normalizeSong),
      trackIds: (playlist.trackIds || []).map((item) => String(item.id)),
      raw: playlist,
    }
  }

  async playlistTrackAll(id, { limit = 1000, offset = 0 } = {}, signal) {
    const data = await this._request('/playlist/track/all', { id: String(id), limit, offset }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取歌单歌曲失败'), { code: data.code })
    return {
      songs: (data.songs || []).map(normalizeSong),
      total: Number(data.total || data.songs?.length || 0),
    }
  }

  /** Load a playlist and make sure the full track list is present. */
  async playlist(id, signal) {
    const playlist = await this.playlistDetail(id, signal)
    const missing = playlist.trackCount > 0 && playlist.tracks.length < playlist.trackCount
    if (missing) {
      try {
        const all = []
        let offset = 0
        let total = playlist.trackCount
        // Fetch in pages; normally the first page already contains everything.
        while (offset < total && offset < 10000) {
          const page = await this.playlistTrackAll(id, { limit: 1000, offset }, signal)
          all.push(...page.songs)
          total = page.total || Math.max(total, page.songs.length + offset)
          if (!page.songs.length) break
          offset += page.songs.length
          if (all.length >= 1000 && page.songs.length < 1000) break
        }
        if (all.length) playlist.tracks = all
      } catch (error) {
        if (!playlist.tracks.length) throw error
      }
    }
    // Some API variants only return track IDs. Resolve them in batches.
    if (!playlist.tracks.length && playlist.trackIds.length) {
      const songs = []
      for (let i = 0; i < playlist.trackIds.length && i < 5000; i += 400) {
        songs.push(...(await this.songDetail(playlist.trackIds.slice(i, i + 400), signal)))
      }
      playlist.tracks = songs
    }
    return playlist
  }

  async album(id, signal) {
    const data = await this._request('/album', { id: String(id) }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取专辑失败'), { code: data.code })
    const album = data.album || {}
    const songs = (data.songs || []).map((song) => {
      const normalized = normalizeSong(song)
      if (!normalized.trackNo && song.no) normalized.trackNo = Number(song.no) || null
      return normalized
    })
    return {
      id: String(album.id ?? id),
      name: album.name || '未命名专辑',
      cover: album.picUrl || album.coverImgUrl || '',
      artist: album.artist?.name || (album.artists || []).map((item) => item.name).join(' / ') || '未知艺人',
      artistId: album.artist?.id || album.artists?.[0]?.id || '',
      description: album.description || album.briefDesc || '',
      publishTime: album.publishTime || 0,
      company: album.company || '',
      trackCount: Number(album.size || songs.length),
      type: album.type || '',
      songs,
      raw: album,
    }
  }

  async artist(id, signal) {
    const data = await this._request('/artists', { id: String(id) }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取艺人失败'), { code: data.code })
    const artist = data.artist || {}
    return {
      id: String(artist.id ?? id),
      name: artist.name || '未知艺人',
      cover: artist.img1v1Url || artist.picUrl || artist.avatar || '',
      alias: Array.isArray(artist.alias) ? artist.alias : [],
      briefDesc: artist.briefDesc || '',
      albumSize: Number(artist.albumSize || 0),
      musicSize: Number(artist.musicSize || 0),
      mvSize: Number(artist.mvSize || 0),
      hotSongs: (data.hotSongs || []).map(normalizeSong),
      raw: artist,
    }
  }

  async artistSongs(id, { limit = 100, offset = 0, order = 'hot' } = {}, signal) {
    const data = await this._request('/artist/songs', { id: String(id), limit, offset, order }, { signal })
    if (data.code && Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取艺人歌曲失败'), { code: data.code })
    return {
      songs: (data.songs || []).map(normalizeSong),
      total: Number(data.total || data.songs?.length || 0),
      more: Boolean(data.more),
    }
  }

  async lyric(id, signal) {
    return this._request('/lyric/new', { id: String(id) }, { signal, timeout: 15000 })
  }

  async comments(id, { limit = 20, offset = 0, before = 0 } = {}, signal) {
    const data = await this._request(
      '/comment/music',
      { id: String(id), limit, offset, before },
      { signal, timeout: 15000 },
    )
    if (Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取评论失败'), { code: data.code })
    return {
      hotComments: data.hotComments || [],
      comments: data.comments || [],
      total: Number(data.total || 0),
      more: Boolean(data.more),
      moreHot: Boolean(data.moreHot),
      topComments: data.topComments || [],
      raw: data,
    }
  }

  async hotComments(id, { limit = 20, offset = 0 } = {}, signal) {
    const data = await this._request(
      '/comment/hot',
      { id: String(id), limit, offset },
      { signal, timeout: 15000 },
    )
    if (Number(data.code) !== 200) throw new ApiError(messageFrom(data, '获取热门评论失败'), { code: data.code })
    return {
      hotComments: data.hotComments || [],
      total: Number(data.total || 0),
      hasMore: Boolean(data.hasMore),
      raw: data,
    }
  }

  async postComment(id, content, signal) {
    const data = await this._request(
      '/comment',
      { t: 1, type: 0, id: String(id), content: String(content) },
      { signal, timeout: 20000 },
    )
    if (Number(data.code) !== 200) {
      const code = Number(data.code)
      if (code === 301) throw new ApiError('发布评论失败：登录状态无效，或网易云要求额外验证。', { code })
      if (code === 250) throw new ApiError('发布评论失败：该账号暂时被限制发布评论。', { code })
      throw new ApiError(messageFrom(data, `发布评论失败（code ${code || '未知'}）`), { code })
    }
    return data
  }

  async account(signal) {
    const data = await this._request('/user/account', {}, { signal, timeout: 15000 })
    const nested = data.data && typeof data.data === 'object' ? data.data : null
    const profile = data.profile || nested?.profile || null
    const account = data.account || nested?.account || null
    if (Number(data.code) !== 200 && Number(nested?.code) !== 200) {
      throw new ApiError(messageFrom(data, '获取账号信息失败'), { code: data.code })
    }
    return {
      loggedIn: Boolean(profile),
      profile,
      account,
      vipLabel: vipLabel(profile),
    }
  }

  async qrKey(signal) {
    const data = await this._request('/login/qr/key', {}, { signal, timeout: 15000 })
    const key = data?.data?.unikey || data?.unikey || data?.data?.data?.unikey
    if (!key) throw new ApiError(messageFrom(data, '获取登录二维码失败'), { code: data.code })
    return key
  }

  async qrCheck(key, signal) {
    return this._request('/login/qr/check', { key }, { signal, timeout: 15000 })
  }

  async resolveLink(url) {
    const data = await this._request('/resolve', { url }, { timeout: 15000 })
    return data?.url || ''
  }

  /**
   * Resolve a usable audio URL and quality metadata.
   * Rejects trial clips and guarantees FLAC for lossless-and-above requests.
   */
  async getSongUrl(id, level, signal) {
    const requested = qualityById(level)
    let info = null
    let downloadError = null

    try {
      const download = await this._request('/song/download/url/v1', { id: String(id), level }, { signal, timeout: 20000 })
      info = download?.data?.[0] || null
      if (!info?.url) {
        const message = messageFrom(download, '')
        if (message) downloadError = new ApiError(message, { code: download?.code })
      }
    } catch (error) {
      downloadError = error
      if (signal?.aborted) throw error
    }

    if (!info?.url) {
      try {
        const player = await this._request('/song/url/v1', { id: String(id), level }, { signal, timeout: 20000 })
        info = player?.data?.[0] || null
        if (!info?.url) {
          const message = messageFrom(player, '')
          throw new ApiError(message || this._unavailableMessage(player, requested), { code: player?.code })
        }
      } catch (error) {
        if (error instanceof ApiError && error.message && !/^API /.test(error.message)) throw error
        throw downloadError || error
      }
    }

    if (info.freeTrialInfo) {
      throw new ApiError('该歌曲当前只能获取试听片段，已取消本次操作。请确认账号会员状态与歌曲版权。')
    }

    let format = String(info.type || formatFromUrl(info.url) || '').toLowerCase()
    if (!format) format = requested.id === 'standard' || requested.id === 'higher' || requested.id === 'exhigh' ? 'mp3' : 'flac'
    format = format === 'mp4' ? 'm4a' : format

    if (LOSSLESS_LEVELS.has(requested.id) && format !== 'flac') {
      throw new ApiError(
        `所选「${requested.label}」音质未返回 FLAC（接口返回 ${format.toUpperCase() || '未知格式'}）。` +
          '请确认账号已登录且具备对应会员权益；已取消本次操作，以免得到假无损文件。',
      )
    }

    return {
      url: info.url.startsWith('http://') ? info.url.replace(/^http:\/\//, 'https://') : info.url,
      format,
      br: Number(info.br || 0),
      size: Number(info.size || 0),
      level: info.level || requested.id,
      requestedLevel: requested.id,
      type: info.type || format,
      md5: info.md5 || '',
      fileNameHint: info.encodeType || '',
    }
  }

  _unavailableMessage(data, quality) {
    const code = Number(data?.code || 0)
    if (code === 301) return '登录状态无效或已过期，请重新登录后再试。'
    return `暂无可用音源（${quality.label}）。可能是会员权益不足、歌曲下架或版权限制。`
  }
}

export function vipLabel(profile) {
  if (!profile) return ''
  const vipType = Number(profile.vipType || profile.account?.vipType || 0)
  if (vipType >= 11) return 'SVIP'
  if (vipType > 0) return 'VIP'
  return ''
}

export function unwrapProfile(accountResult) {
  return {
    profile: accountResult?.profile || accountResult?.data?.profile || null,
    account: accountResult?.account || accountResult?.data?.account || null,
  }
}
