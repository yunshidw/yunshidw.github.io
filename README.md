# 云拾 · 静态 PWA 包

本目录是可直接部署的静态前端：搜索并解析网易云音乐内容，在线听歌、同步歌词、查看与发布评论，按音质批量下载并写入封面、歌词与曲目信息。

- 纯静态：只有 HTML、CSS、JavaScript、图标与 manifest，无构建步骤、无依赖。
- 可安装：带 manifest、Service Worker 与图标，可安装到桌面/手机并离线打开应用外壳。
- 当前版本：**v1.2.0**

功能与部署的完整说明见仓库根目录 [README.md](../README.md)。

## 连接 API 网关

浏览器不能直接跨域请求网易云接口，因此本静态包必须连接一个 API 网关。本目录不含网关代码，可用仓库里的 `server.mjs` 或 Cloudflare Worker，也可使用兼容的 NeteaseCloudMusicApi 服务。

部署前编辑 [config.js](config.js)：

```js
window.YUNSHI_CONFIG = {
  apiBase: 'https://yunshi-api.example.workers.dev',
  defaultQuality: 'lossless',
}
```

- `apiBase`：网关根地址，也可在应用「设置 → API 网关」中填写（设置优先）。
- `defaultQuality`：`standard`、`higher`、`exhigh`、`lossless`、`hires`、`jymaster`。
- 在线播放、歌词与评论需要 API 网关 **v1.2.0 或更高版本**。
- 不要把登录 Cookie 发送给不可信的公共网关。

## 部署

把本目录内容上传到 GitHub Pages、Cloudflare Pages、Netlify、Vercel 等 HTTPS 静态托管即可，支持子路径部署。

- 必须通过 HTTPS 或 `localhost` 访问，Service Worker 与安装能力才可用。
- `_headers` 为 Netlify / Cloudflare Pages 提供 `no-cache` 配置；`.nojekyll` 用于 GitHub Pages。
- 安装：桌面 Chrome/Edge 地址栏「安装应用」；Android 浏览器菜单「安装应用 / 添加到主屏幕」；iOS Safari「分享 → 添加到主屏幕」。
- 更新后如仍是旧界面，请强制刷新或清除站点缓存；缓存版本在 `sw.js` 的 `VERSION` 中维护。
- Service Worker 只缓存应用外壳，不缓存 API 响应、音频与封面；离线时无法搜索、播放或下载。

## 浏览器兼容

推荐较新版本的 Chrome、Edge、Firefox 或 Safari。文件夹保存与部分 PWA 安装增强仅在 Chromium 桌面可用；在线无损播放需要浏览器支持 FLAC 解码。

## 声明

- 本项目代码以 MIT License 开源，许可证见根目录 `LICENSE`（发布包中的 `LICENSE` 为同一文件）。
- 二维码使用 [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT），许可证见 `vendor/qrcode.LICENSE.txt`。
- 本项目为个人学习与技术交流工具，与网易云音乐官方无关，未获其授权或认可，也不提供任何音乐内容。
- 请仅播放或保存你有权使用的内容；本项目不提供绕过付费、会员权益、DRM 或版权保护的能力，因使用产生的版权纠纷或账号风险由使用者自行承担。
- 本项目按“现状”提供，不保证可用性、音质与数据安全。
- 开发过程中使用了 AI 辅助，请注意甄别生成内容。
- 开发过程中使用了 AI 辅助，请注意甄别生成内容。

## 关于更新

- 部分浏览器在版本更新后需要注销 Service Worker才能显示新版本，方法为Ctrl+Shift+R