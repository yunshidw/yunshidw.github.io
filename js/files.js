/** File-save helpers shared by the queue and standalone lyric/cover tools. */

export function triggerBrowserDownload(blob, fileName) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function uniqueNameInDirectory(directory, fileName) {
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot) : ''
  for (let index = 1; index < 500; index += 1) {
    const candidate = index === 1 ? fileName : `${stem} (${index})${ext}`
    try {
      await directory.getFileHandle(candidate)
      // Exists: try the next suffix.
    } catch {
      return candidate
    }
  }
  throw new Error('文件夹中同名文件过多')
}

/** Write into a File System Access directory. Throws on permission/IO errors. */
export async function saveToDirectory(directory, blob, fileName) {
  if (directory.requestPermission) {
    const permission = await directory.requestPermission({ mode: 'readwrite' })
    if (permission !== 'granted') throw new Error('文件夹写入权限被拒绝')
  }
  const finalName = await uniqueNameInDirectory(directory, fileName)
  const handle = await directory.getFileHandle(finalName, { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(blob)
    await writable.close()
  } catch (error) {
    try {
      await writable.abort()
    } catch {
      // ignore
    }
    throw error
  }
  return finalName
}

/**
 * Prefer the chosen folder; silently fall back to a browser download.
 * @returns {Promise<{finalName: string, mode: 'folder'|'browser', warning?: string}>}
 */
export async function saveFileSmart(blob, fileName, directory) {
  if (directory) {
    try {
      const finalName = await saveToDirectory(directory, blob, fileName)
      return { finalName, mode: 'folder' }
    } catch (error) {
      triggerBrowserDownload(blob, fileName)
      return {
        finalName: fileName,
        mode: 'browser',
        warning: `无法写入所选文件夹（${error?.message || '权限或写入错误'}），已改为浏览器下载`,
      }
    }
  }
  triggerBrowserDownload(blob, fileName)
  return { finalName: fileName, mode: 'browser' }
}
