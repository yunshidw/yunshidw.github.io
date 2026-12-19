/** Shared browser helpers for 云拾. */

export const APP_VERSION = '1.2.0'

export const QUALITIES = [
  { id: 'standard', label: '标准', format: 'MP3', detail: '约 128 kbps', tier: '免费' },
  { id: 'higher', label: '较高', format: 'MP3', detail: '约 192 kbps', tier: '免费' },
  { id: 'exhigh', label: '极高', format: 'MP3', detail: '约 320 kbps', tier: '会员' },
  { id: 'lossless', label: '无损', format: 'FLAC', detail: 'CD 级无损', tier: 'SVIP' },
  { id: 'hires', label: 'Hi-Res', format: 'FLAC', detail: '高解析度无损', tier: 'SVIP' },
  { id: 'jymaster', label: '超清母带', format: 'FLAC', detail: '母带级音质', tier: 'SVIP' },
]

/** Levels that must resolve to a real FLAC stream. */
export const LOSSLESS_LEVELS = new Set(['lossless', 'hires', 'jymaster'])

export function qualityById(id) {
  return QUALITIES.find((quality) => quality.id === id) || QUALITIES[3]
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export const esc = escapeHtml

/** Only allow http(s) URLs in templates; returns '' for anything else. */
export function safeUrl(value) {
  if (!value || typeof value !== 'string') return ''
  try {
    const url = new URL(value, 'https://music.163.com')
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return url.href
  } catch {
    return ''
  }
}

export function httpsUrl(value) {
  const safe = safeUrl(value)
  if (!safe) return ''
  try {
    const url = new URL(safe)
    url.protocol = 'https:'
    return url.href
  } catch {
    return ''
  }
}

export function sizedImageUrl(value, size = 320) {
  const base = httpsUrl(value || '')
  if (!base) return ''
  try {
    const url = new URL(base)
    url.searchParams.set('param', `${size}y${size}`)
    return url.href
  } catch {
    return base
  }
}

export function coverUrl(song, size = 640) {
  return sizedImageUrl(song?.album?.picUrl || '', size)
}

export function artistCoverUrl(artist, size = 640) {
  const base = httpsUrl(artist?.img1v1Url || artist?.picUrl || artist?.avatar || '')
  if (!base) return ''
  try {
    const url = new URL(base)
    url.searchParams.set('param', `${size}y${size}`)
    return url.href
  } catch {
    return base
  }
}

export function fmtDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms || 0) / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function fmtTotalDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms || 0) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分钟`
}

export function fmtBytes(bytes) {
  const n = Number(bytes || 0)
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

export function fmtCount(count) {
  const n = Number(count || 0)
  if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, '')} 亿`
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万`
  return String(n)
}

export function fmtDate(timestamp, withDay = false) {
  const n = Number(timestamp || 0)
  if (!n) return ''
  const date = new Date(n)
  if (Number.isNaN(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return withDay ? `${y}-${m}-${d}` : `${y}`
}

export function yearOf(timestamp) {
  return fmtDate(timestamp, false)
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function sanitizeFileName(name, maxLength = 120) {
  let result = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/g, '')
  if (result.length > maxLength) result = result.slice(0, maxLength).trim()
  return result || '未命名'
}

export function normalizeCookieInput(raw) {
  let text = String(raw || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^cookie:\s*/i, '')
    .trim()
  if (!text) return ''
  text = text
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('; ')
  if (!text.includes('=') && !text.includes(';')) text = `MUSIC_U=${text}`
  return text
}

export function hasAuthCookie(cookie) {
  return /(?:^|;\s*)MUSIC_U=[^;]+/.test(normalizeCookieInput(cookie))
}

/** Extract a NetEase entity link from free-form share text. */
export function extractNeteaseUrl(text) {
  const source = String(text || '')
  const urls = source.match(/https?:\/\/[^\s"'<>，。！？）】]+/gi) || []
  for (const url of urls) {
    try {
      const host = new URL(url).hostname
      if (
        host === 'music.163.com' ||
        host === 'y.music.163.com' ||
        host === 'm.music.163.com' ||
        host === '163cn.tv' ||
        host.endsWith('.music.163.com')
      ) {
        return url.replace(/[),.;]+$/g, '')
      }
    } catch {
      // ignore malformed URL
    }
  }
  return ''
}

/**
 * Parse a music.163.com URL (including hash routes) into {type,id}.
 * type is one of song / playlist / album / artist.
 */
export function parseNeteaseUrl(rawUrl) {
  let url
  try {
    url = new URL(String(rawUrl || '').trim())
  } catch {
    return null
  }
  if (!/(^|\.)music\.163\.com$/i.test(url.hostname)) return null

  // Hash routes (#/song?id=..., #/playlist?id=...) carry the real route.
  let path = url.pathname
  let query = url.searchParams
  if (url.hash && url.hash.startsWith('#/')) {
    const hashUrl = new URL(url.hash.slice(1), 'https://music.163.com')
    path = hashUrl.pathname
    query = hashUrl.searchParams
  }

  const typeMatch = path.match(/(?:^|\/)(song|playlist|album|artist)(?:\/|$)/i)
  let type = typeMatch ? typeMatch[1].toLowerCase() : ''
  if (!type) {
    const typeParam = query.get('type')
    if (['song', 'playlist', 'album', 'artist'].includes(typeParam)) type = typeParam
  }
  let id = query.get('id') || ''
  if (!id) {
    const idMatch = path.match(/\/(song|playlist|album|artist)\/(\d+)/i)
    if (idMatch) {
      type = idMatch[1].toLowerCase()
      id = idMatch[2]
    }
  }
  if (!type || !/^\d+$/.test(id)) return null
  return { type, id }
}

export function parseShareText(text) {
  const url = extractNeteaseUrl(text)
  if (!url) return null
  return { ...(parseNeteaseUrl(url) || {}), url }
}

export function typeLabel(type) {
  return { song: '单曲', playlist: '歌单', album: '专辑', artist: '艺人' }[type] || '音乐'
}

export function normalizeSong(raw) {
  const source = raw || {}
  const album = source.al || source.album || {}
  const artistList = source.ar || source.artists || (source.artist ? [source.artist] : [])
  const artists = (Array.isArray(artistList) ? artistList : [])
    .filter(Boolean)
    .map((artist) => ({
      id: String(artist.id ?? ''),
      name: String(artist.name || '未知艺人'),
    }))
  return {
    id: String(source.id ?? ''),
    name: String(source.name || '未知歌曲'),
    artists: artists.length ? artists : [{ id: '', name: '未知艺人' }],
    artistNames: artists.length ? artists.map((artist) => artist.name).join(' / ') : '未知艺人',
    album: {
      id: String(album.id ?? ''),
      name: String(album.name || ''),
      picUrl: album.picUrl || '',
      publishTime: Number(album.publishTime || source.publishTime || 0),
    },
    duration: Number(source.dt || source.duration || 0),
    fee: source.fee ?? null,
    alias: Array.isArray(source.alia) ? source.alia : Array.isArray(source.alias) ? source.alias : [],
    trackNo: Number(source.no || 0) || null,
    disc: Number(source.disc || source.cd || 0) || null,
    publishTime: Number(source.publishTime || album.publishTime || 0),
    coverUrl: coverUrl({ album }),
  }
}

export function mergeArtistNames(artists) {
  return (artists || []).map((artist) => artist.name).filter(Boolean).join(' / ') || '未知艺人'
}

/** Insert translated lines below their matching original timestamp lines. */
export function mergeTranslatedLyrics(original, translated) {
  if (!original) return ''
  if (!translated) return original
  const translationMap = new Map()
  for (const line of String(translated).split(/\r?\n/)) {
    const match = line.match(/^((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$/)
    if (!match) continue
    const text = match[2].trim()
    if (!text) continue
    const stamps = match[1].match(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g) || []
    for (const stamp of stamps) {
      if (!translationMap.has(stamp)) translationMap.set(stamp, text)
    }
  }
  if (!translationMap.size) return original
  const out = []
  for (const line of String(original).split(/\r?\n/)) {
    out.push(line)
    const match = line.match(/^((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$/)
    if (!match) continue
    const stamps = match[1].match(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g) || []
    const text = stamps.map((stamp) => translationMap.get(stamp)).find(Boolean)
    if (text) out.push(`${stamps[0]}${text}`)
  }
  return out.join('\n')
}

/**
 * Extract the preferred plain LRC from several lyric response shapes.
 */
export function extractLyrics(data, { translation = false } = {}) {
  if (!data) return ''
  const original = typeof data.lrc?.lyric === 'string' ? data.lrc.lyric : ''
  const translated = typeof data.tlyric?.lyric === 'string' ? data.tlyric.lyric : ''
  if (translation) return mergeTranslatedLyrics(original, translated)
  return original
}

export function normalizeBaseUrl(value) {
  let base = String(value || '').trim()
  if (!base) return ''
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`
  try {
    const url = new URL(base)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    url.hash = ''
    url.search = ''
    return url.href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

export function filenameFromTemplate(template, song, ext) {
  const tpl = String(template || '{artists} - {title}') || '{artists} - {title}'
  const values = {
    title: song.name,
    artists: song.artistNames,
    artist: song.artistNames,
    album: song.album?.name || '未知专辑',
    id: song.id,
    track: song.trackNo ? String(song.trackNo).padStart(2, '0') : '',
    year: song.publishTime ? fmtDate(song.publishTime) : '',
  }
  const name = tpl.replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match))
  return `${sanitizeFileName(name)}.${String(ext || 'mp3').replace(/^\./, '')}`
}

export function extFromMime(mime) {
  const clean = String(mime || '').toLowerCase()
  if (clean.includes('png')) return 'png'
  if (clean.includes('webp')) return 'webp'
  if (clean.includes('gif')) return 'gif'
  if (clean.includes('bmp')) return 'bmp'
  return 'jpg'
}

export function formatFromUrl(url) {
  const clean = String(url || '').split('?')[0].toLowerCase()
  const match = clean.match(/\.(mp3|flac|m4a|mp4|aac|ogg|opus|wav)$/)
  return match ? (match[1] === 'mp4' ? 'm4a' : match[1]) : ''
}

export function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ''))
}

export function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}
