[README.md](https://github.com/user-attachments/files/36433712/README.md)
# 云拾 · 网易云音乐搜索与下载 PWA

点击访问[云拾 · 网易云音乐搜索与下载 PWA](https://yunshidw.github.io/)

`pwa/` 是一个可以直接部署到 HTTPS 静态托管的独立 PWA 包：搜索并解析网易云音乐的单曲、歌单、专辑与艺人，选择音质批量下载，把封面、歌词和曲目信息写入音频文件，也可以只保存歌词与封面。

- **纯静态**：本目录只有 HTML、CSS、JavaScript、图标和 manifest，不需要安装依赖，也不需要构建。
- **可安装**：带 manifest、Service Worker 与图标，可安装到桌面/手机，并离线打开应用外壳。
- **可导入账号**：网易云音乐 App 扫码登录，或手动导入浏览器 Cookie。
- **无损质量校验**：无损、Hi-Res、超清母带请求若拿不到真正的 FLAC 会直接失败，不会生成假无损文件。
- 当前版本：**v1.0.1**

> 请仅下载你有权保存的音乐。会员权益、可下载音质和曲目可用性以网易云音乐官方为准；本项目与网易云音乐官方无关，不提供绕过版权保护的功能。

## 先决条件：配置 API 网关

浏览器不能直接跨域请求网易云接口，因此**本静态包必须连接一个 API 网关**。网关只负责转发搜索、解析、歌词、登录和歌曲地址请求；音频由浏览器下载，只有少数 CORS 受限的 CDN 节点才会经网关中转。

本目录不包含网关代码。可以从以下方式获得地址：

1. 使用完整项目里的网关：
   - Windows 双击项目根目录 `start.bat`，或执行 `node server.mjs`，地址填 `http://localhost:8787/api`；
   - 执行 `wrangler deploy` 部署完整项目，得到 Cloudflare Worker 地址；
   - 部署完整项目里的 `api/worker.js`，地址填 Worker 的 HTTPS 地址。
2. 使用自己部署的通用 NeteaseCloudMusicApi 服务，地址填该服务的根 URL。
3. 在应用「设置 → API 网关」中临时填写并「测试并保存」。

也可以在部署前编辑 [config.js](config.js)：

```js
window.YUNSHI_CONFIG = {
  apiBase: 'https://yunshi-api.example.workers.dev',
  defaultQuality: 'lossless',
}
```

- `apiBase`：API 网关地址，可以是根地址，也可以以 `/api` 结尾。
- `defaultQuality`：默认音质，可选 `standard`、`higher`、`exhigh`、`lossless`、`hires`、`jymaster`。
- 一个正常的云拾网关在 `<apiBase>/health` 返回 `{"ok":true,"service":"yunshi-api"}`。设置里保存的地址优先级高于 `config.js`。
- 未配置 API 网关时，应用外壳、设置页面和安装能力仍可使用，但搜索、解析与下载会提示先连接 API。

> **不要使用来路不明的公共网关。** 导入 Cookie 后，网关会看到你的登录凭证。请优先使用自己部署的 API。纯静态托管跨域规则决定了这件事不能只靠静态文件解决。

## 部署

### 静态托管

把本目录的内容上传到 GitHub Pages、Cloudflare Pages、Netlify、Vercel 或其他 HTTPS 静态托管即可。所有资源使用相对路径，放在子路径（例如 `https://user.github.io/yunshi/`）也能工作。

- 必须在 HTTPS 或 `localhost` 下访问，Service Worker 与安装能力才可用。
- 部署前在 `config.js` 填好 API 地址，或部署后在应用设置中填写。
- `_headers` 为 Netlify / Cloudflare Pages 提供了 `sw.js`、`manifest.webmanifest`、`index.html` 的 `no-cache` 配置；其他托管可以忽略。
- `.nojekyll` 用于 GitHub Pages。
- 本目录的 `pwa/README.md` 不会影响应用运行，可以一并部署，也可以不部署。

### 本地预览

本静态包本身不含服务器。完整项目里提供了：

```powershell
# 在完整项目根目录执行
node server.mjs
# 或直接双击 start.bat
```

然后打开 <http://localhost:8787>。`server.mjs` 同时提供静态资源和 `/api` 网关，应用会自动识别同源 API，无需填写地址。

## 功能说明

### 搜索与解析

- 顶部搜索框支持关键词搜索，类型包括单曲、歌单、专辑、艺人，带分页。
- 粘贴网易云分享链接时会自动识别单曲/歌单/专辑/艺人并直接打开；也支持 `163cn.tv` 短链接（由网关跟随跳转）。
- 首页「解析一个链接」面板支持直接输入数字 ID，并手动选择类型。
- 艺人页有「热门 50 首」和「全部歌曲」两个视图；点击全部后按页补全，下载全部时会自动补齐剩余歌曲。
- 歌单和专辑会加载全部曲目；可以逐首勾选、全选、下载所选，或下载全部。

### 账号

- **扫码登录**：在「设置 → 账号与会员」点击「扫码登录」，用网易云音乐 App 扫码并确认。
- **导入 Cookie**：粘贴 `MUSIC_U=...; __csrf=...`，也支持只粘贴 `MUSIC_U` 的值/整段。应用会先请求账号信息验证，再保存登录状态。
- 登录后会显示昵称、头像、用户 ID 和会员标识；再次点击「刷新状态」可更新。
- Cookie 保存在当前浏览器的 `localStorage` 中，并随 POST 请求体发送到你配置的 API 网关；自带网关只转发给网易云，不写入日志、不落盘。
- 退出登录会清除本地保存的 Cookie。公共设备上请勿登录。
- 扫码登录要求网关实现 `/login/qr/key` 与 `/login/qr/check`；云拾网关和通用 NCMAPI 均兼容。

### 音质与 FLAC 规则

| 选项 | 目标格式 | 说明 |
| --- | --- | --- |
| 标准 | MP3 | 约 128 kbps |
| 较高 | MP3 | 约 192 kbps |
| 极高 | MP3 | 约 320 kbps |
| 无损 | FLAC | CD 级无损，必须返回真正的 FLAC |
| Hi-Res | FLAC | 高解析度无损 |
| 超清母带 | FLAC | 母带级音质 |

- 全局音质可在顶部工具栏、歌单/专辑/艺人页面和设置页切换，三处同步。
- 选择无损、Hi-Res、超清母带时，接口必须返回 `type: flac`，且不能是试听片段；否则任务失败并说明原因，不保存假无损文件。
- 实际可用的最高音质取决于账号权益、歌曲版权和网易云接口。
- 歌曲音频地址来自网易云 CDN，**优先由浏览器直连**。部分 FLAC 文件使用 `m704`、`m804` 等不返回 CORS 头的节点，应用会先尝试同路径的备用 CDN 节点，仍失败时经 API 网关 `/audio` 路由流式中转。队列中的「备用 CDN」「API 中转」标记会显示实际线路。

### 批量下载队列

- 队列默认并发 2，可在设置中调整到 1–4。
- 支持暂停/继续、取消任务、重试失败任务、清除已完成任务。
- 关闭页面后未完成任务会保存在本地，下次打开可继续；队列会逐首显示“解析音源”“下载音频”“获取歌词与封面”“写入元数据”“保存文件”等阶段。
- 下载地址过期、账号失效或所选音质不可用时，任务会失败并在队列中显示原因。
- 队列保存在 `localStorage`，不经过服务端。

### 元数据、歌词与封面

- **MP3**：写入 ID3v2.3，包括标题（TIT2）、艺人（TPE1）、专辑（TALB）、专辑艺人（TPE2）、年份（TYER）、音轨（TRCK）、碟号（TPOS）、歌词（USLT）和封面（APIC）。
- **FLAC**：写入/替换 Vorbis Comment 和 PICTURE 元数据块，包括 TITLE、ARTIST、ALBUM、ALBUMARTIST、TRACKNUMBER、DISCNUMBER、DATE、LYRICS 和封面。**音频帧保持原样**。
- 设置里可分别关闭「写入内嵌元数据」「内嵌封面」「内嵌歌词」，也可开启「另存歌词文件」「另存封面文件」「歌词包含翻译」。
- 其他容器（例如接口返回 m4a）会保存原始音频，并在队列中提示用单独的歌词/封面文件补齐。
- 导航中的「歌词与封面」是独立工具：输入单曲链接/ID，或歌单、专辑、艺人链接，解析后勾选歌曲保存 `.lrc` 和封面图片。歌曲列表右侧也提供歌词、封面快捷按钮。
- 文件名模板变量：`{title}`、`{artists}`、`{album}`、`{track}`、`{year}`、`{id}`；非法文件名字符会自动替换。

### 保存位置

- 默认使用浏览器下载。批量下载时浏览器可能询问“是否允许此网站下载多个文件”，请选择允许。
- 在 HTTPS 或 `localhost` 的 Chromium 桌面浏览器中，可在设置里选择本地文件夹（File System Access API），文件直接写入，不需要逐个确认。
- 文件夹句柄不会跨页面刷新保留；刷新后需要重新选择，否则回退为浏览器下载。
- iOS Safari、Firefox 等不支持该文件夹 API，会自动使用浏览器默认下载。

## 安装为 PWA

- 桌面 Chrome / Edge：地址栏或浏览器菜单中出现「安装应用」时点击即可；应用内也会显示安装按钮。
- Android Chrome / Edge：浏览器菜单 →「安装应用」或「添加到主屏幕」。
- iPhone / iPad Safari：「分享」→「添加到主屏幕」。
- 安装需要 HTTPS（`localhost` 例外）。

Service Worker 只缓存应用外壳（HTML、CSS、JS、图标、指南），**不缓存** API 响应、音频与封面。离线时可以打开应用外壳和设置页，但搜索、登录与下载需要网络。

## 更新与缓存

- 应用静态资源（JS/CSS/HTML）采用网络优先策略，联网刷新通常会拿到新版本；`/api/*`、音频和封面不会被 Service Worker 缓存。
- 更新版本时请同步修改 `sw.js` 顶部的 `VERSION`（当前为 `yunshi-v1.0.1`），以清理旧缓存。
- 如果刷新后仍是旧界面：先普通刷新；仍无效时使用强制刷新（Ctrl+F5），或在浏览器开发者工具中注销 Service Worker / 清除此站点的缓存后重新打开。
- 如果使用单独部署的 API 网关（例如 Cloudflare Worker），更新前端时也要重新部署网关，才能获得 `/audio` 等新路由。

## 常见问题

**提示“API 连接异常”**：确认 API 地址可在浏览器中访问、使用 HTTPS（HTTPS 页面里不能请求 HTTP API），并检查 `<API 地址>/health`。如果网关是通用 NCMAPI，可能没有 `/health`，应用会自动改用一次搜索探测。

**提示“尚未配置 API 网关”**：纯静态部署后需要先填写 API 地址，方法见上文。

**部分无损歌曲提示“音频文件请求失败”**：通常是音频 CDN 节点不返回 CORS 头。v1.0.1 已支持备用 CDN 节点和 API `/audio` 中转；如果仍失败，请确认 API 网关是更新后的版本，或稍后重试（地址可能过期）。队列中的「备用 CDN」「API 中转」标记可帮助判断线路。

**无损/Hi-Res 下载失败**：常见原因是未登录、会员权益不足、歌曲下架或版权限制，接口只返回 MP3 或试听片段。先确认登录状态，再降低音质或换歌。

**批量下载只出现第一个文件**：允许站点“下载多个文件”，或改用本地文件夹保存。

**一直提示登录已过期**：登录 Cookie 失效，退出登录后重新扫码或重新复制 Cookie。

**二维码加载失败**：确认网关支持 `/login/qr/key`，并检查网络是否能访问网易云音乐。二维码过期后点击刷新即可。

**封面或歌词缺失**：不是每首歌都有可用歌词/封面；接口未返回时任务会给出提示，音频本身仍会保存。

**Windows 上提示“无法将 node 识别为 cmdlet…”**：说明 Node.js 不在系统 PATH 中。请在完整项目根目录双击 `start.bat`，它会自动查找 Node（包括 DeepSeek Harness 自带的运行时）并启动服务；也可以安装 Node.js 18+ 并加入 PATH。纯静态 PWA 包不需要 Node，只有本地预览/自托管服务器才需要。

## 目录结构

```text
pwa/
├─ index.html               # 应用外壳
├─ styles.css               # 界面样式
├─ config.js                # 部署配置（API 地址、默认音质）
├─ manifest.webmanifest     # PWA 清单
├─ sw.js                    # Service Worker（离线外壳缓存）
├─ guide.html               # 应用内使用/部署指南
├─ README.md                # 本文件
├─ js/
│  ├─ app.js                # 视图、路由、登录、设置与事件
│  ├─ api.js                # NCMAPI 兼容客户端与音质校验
│  ├─ queue.js              # 下载队列与 CDN 回退
│  ├─ tags.js               # MP3/FLAC 标签写入
│  ├─ files.js              # 浏览器下载与文件夹保存
│  ├─ util.js               # 解析、格式化、链接识别
│  └─ icons.js              # 内联 SVG 图标
├─ vendor/
│  ├─ qrcode.js             # qrcode-generator（MIT）
│  └─ qrcode.LICENSE.txt
├─ icons/                   # PWA 图标（192/512/maskable/apple-touch/favicon）
├─ _headers                 # Netlify / Cloudflare Pages 缓存头
└─ .nojekyll                # GitHub Pages 支持
```

## 浏览器兼容

- 推荐使用较新版本的 Chrome、Edge、Firefox 或 Safari。
- 文件夹保存与部分 PWA 安装增强只在 Chromium 桌面浏览器中可用；其他浏览器会自动回退。
- 浏览器必须支持 ES Modules、Web Streams、`AbortSignal.timeout`、`localStorage` 与 Service Worker（现代浏览器均支持）。

## 第三方与声明

- 二维码使用 [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT），许可证见 `vendor/qrcode.LICENSE.txt`。
- 本项目仅用于个人学习与备份你有权保存的音乐，不提供绕过付费/版权保护的能力。
- 网易云音乐相关商标与内容归其权利人所有；本项目与网易云音乐官方无关。
