/**
 * 云拾 · 部署配置
 * ---------------------------------------------------------------------------
 * 纯静态部署时，把 apiBase 改成你的 API 网关地址，例如：
 *   window.YUNSHI_CONFIG = { apiBase: 'https://yunshi-api.example.workers.dev' }
 *
 * 部署在自带 API 的全栈环境（本仓库的 server.mjs 或 Cloudflare Worker + Assets）
 * 时可以留空，应用会尝试自动连接同源的 /api。
 * 也可以让用户随后在应用「设置」中填写，设置会覆盖这里的值。
 */
window.YUNSHI_CONFIG = {
  apiBase: '',
  defaultQuality: 'lossless',
}
