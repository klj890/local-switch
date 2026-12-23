# LocalSwitch 隐私声明

[English](#localswitch-privacy-notice)

适用于 2.1.0、2.1.1、2.2.0、2.2.1、2.3.0 和 2.4.0 版，更新于 2026 年 12 月 23 日。

LocalSwitch 用于在直连和本机代理之间切换、按域名分流，并可由用户主动启用失败请求诊断。扩展本身不向开发者、统计服务或其他外部接收方上传数据，不使用云同步、广告、用户追踪、远程代码或在线规则服务。

## 必需权限和本机数据

- proxy 用于查看和设置 Chrome 普通窗口的代理。自动切换时，Chrome 在本机执行扩展生成的代理自动配置脚本（PAC）。脚本包含用于分流的域名、模式和本机端点。Chrome 可将其保存在本机浏览器配置中。
- storage 用于在本机保存代理名称、协议、回环地址、端口、规则、默认目标、所选代理、忽略域名、监控偏好、超时提醒秒数及配置版本。界面语言偏好单独保存在本机，不写入代理配置备份。选择跟随浏览器时会读取 Chrome 的界面语言，不发起网络请求。配置未额外加密。请勿在名称或规则中输入密码。主动导出的 JSON 文件包含正式配置，请妥善保管。
- activeTab 用于点击扩展时取得当前页面域名、展示匹配结果和提供快捷添加。正式快捷添加使用内置公共后缀列表在本机提取主域名，默认包含其子域名。保存前会请求确认，可改回原主机。此过程不发起外部查询。确认后会尝试刷新当前页面。切换模式或更换全局代理时，扩展也会尝试重新加载仍在加载的当前页面。扩展在本机短暂比对页面地址，以免刷新其他页面，不会将完整地址写入配置或日志。临时代理直接对所选域名和子域名生效并刷新。临时添加可选 5、30 或 60 分钟，可提前取消，不写入正式规则；选择转正式后，原主机、范围和目标写入本机正式配置。撤销记录和临时规则保存在会话存储中。临时域名还会进入 Chrome 的代理脚本。

## 可选请求监控

默认关闭。开启时申请 webRequest 和 HTTP、HTTPS、WS、WSS 网站及握手访问权限，覆盖页面及其跨域资源。用户授权后，浏览器可向扩展提供普通标签页的请求信息。扩展用请求编号与标签页关联请求，不保留成功请求的访问历史，不读取正文、Cookie、授权头或响应内容。

从 2.2.0 起，网络监控也会记录失败资源类型和 HTTP 状态。另有默认关闭的「补充检测元素错误」。用户主动授权 scripting 后，扩展才在普通 HTTP(S) 顶层页面的隔离环境中注册随包提供的监听器，捕获图片、脚本、样式表和音视频的加载错误。监听器将元素类型及去除凭据、查询参数和片段的资源地址交给本机扩展后台，按同样的脱敏和会话清理策略处理。它不读取网页正文、表单值或请求正文，不在网页中显示提示，不修改代理。每个文档最多上报 64 个不同的类型与地址组合。关闭该选项或监控会停止监听并清理补充记录。

从 2.4.0 起，监控还覆盖 WebSocket 握手和默认 `/socket.io/` 路径的 polling 请求。扩展按同样的会话保留和脱敏策略处理协议类型、错误类别、Chrome 提供时的 HTTP 状态及处理过的握手地址。Socket.IO 的 transport 参数仅用于当次识别，查询参数不会保存。Chrome 可能只把握手拒绝报告为通用连接失败。本版不读取或记录连接关闭、消息帧、WebTransport、WebRTC、请求头或普通 API 的 HTTP 错误。

为提前提示等待中的请求，扩展在内存中暂存请求编号、所属标签页、开始时间、域名及处理过的地址。达到用户设定的阈值后，提醒会保存在本机会话内存中，供后台休眠唤醒后继续显示。收到响应头、完成或取消后移除相应等待提醒。设为 0 可关闭提前提醒。扩展不会为测速而额外发起网络请求。

发生指定网络错误时，扩展按标签页在会话内存中暂存失败域名、处理过的 URL、错误类别和次数，用于角标、失败列表与添加建议。扩展去掉账号、密码、查询参数、片段并缩短部分路径，保留的路径仍可能包含个人信息。URL 最长保留 240 字符。用户主动加入规则或忽略的域名会写入本机配置。

页面重新加载或触发主文档请求的导航、标签页关闭、关闭监控或撤销所需权限时清理相应等待提醒和失败记录。浏览器重启时会话存储会清空。关闭监控会请求移除这组可选权限。用户可以在 Chrome 扩展管理页核对权限。

## 网络边界与删除

Chrome 访问网站、刷新页面或解析域名会产生网络通信。用户指定的本机代理可以看到相关连接信息，也可能把流量转发到外部。请仅使用可信代理。Chrome、本机代理、操作系统和网站各自的网络行为不由本扩展控制。

用户可以在设置页编辑、删除或清除配置。「释放控制权」撤销本扩展的代理设置，保留正式配置和监控偏好。「清除配置」还会关闭监控并清除扩展内的配置和会话记录。已导出的文件需自行删除。

数据使用仅限上述用户可见功能，遵守 Chrome 网上应用店用户数据政策中的有限使用要求，不出售数据、不用于广告或用户画像。

## LocalSwitch privacy notice

Applies to versions 2.1.0, 2.1.1, 2.2.0, 2.2.1, 2.3.0 and 2.4.0. Updated December 23, 2026.

LocalSwitch manages Chrome proxy settings in regular windows. Its optional request monitor helps you decide which domains to route through a local proxy. The extension does not upload your data to its developers, analytics providers or other external services. It has no ads, tracking identifiers, cloud sync or remote rule downloads.

### How the extension uses data

- **Proxy settings.** Chrome applies your chosen connection mode. Automatic mode uses a locally generated proxy auto-configuration (PAC) script containing matching rules and loopback endpoints. Chrome may persist this script on your device, including temporary domains.
- **Local storage.** Profiles, rules, ignored hosts, language, preferences and timeout settings remain on your device. The extension adds no separate encryption. Avoid secrets in names and rules. Exported JSON files contain your saved proxy configuration.
- **Active tab.** Opening the popup lets LocalSwitch display the host and matching rule. It uses a bundled Public Suffix List to suggest a domain without contacting a server. It briefly compares page addresses before attempting a reload. Saved rules require confirmation. Temporary rules apply immediately for 5, 30, or 60 minutes and can be promoted to permanent rules stored in local configuration. Undo and temporary state use session memory.
- **Optional monitoring.** Off by default. If you grant webRequest plus HTTP/HTTPS and WS/WSS handshake access, the extension can observe network events across regular tabs, including third-party subresources. It does not read request bodies, response content, cookies or authorization headers. Pending requests are tracked in memory using tab and request IDs, timing, domain and a reduced URL. Set the threshold to zero to disable early alerts. Alerts clear on receipt of response headers, completion or cancellation. Diagnostics never send test traffic.

### Optional element detection in 2.2.0

Network monitoring also reports failed resource types and HTTP status codes. A separate, off-by-default scripting permission allows a bundled isolated listener on regular top-level HTTP(S) pages. It reports image, script, stylesheet and media load errors to the local extension worker. It strips credentials, queries and fragments before sending the resource address and type to the worker for the same session-only processing. It handles up to 64 unique address and type pairs per document. It does not read page text or form values, show anything on the page, or change proxy settings. Turning this feature or monitoring off stops the listener and clears supplemental records.

### WebSocket and Socket.IO in 2.4.0

Monitoring also covers WebSocket handshakes and polling requests at the default `/socket.io/` endpoint. Protocol type, error category, HTTP status when Chrome provides it, and reduced handshake addresses use the same session-only retention and redaction rules. Socket.IO transport parameters are used only for in-memory classification; queries are never stored. Chrome may report a rejected handshake only as a generic connection failure. This release does not read or record connection closure, message frames, WebTransport, WebRTC, request headers, or ordinary API HTTP errors.

### Retention, sharing and control

Selected network errors and slow requests appear in a per-tab list held in session memory. Credentials, URL queries and fragments are removed and some path segments are shortened. Remaining paths can contain personal information. Displayed addresses are limited to 240 characters. Reloading or starting a new main-document request, closing the tab, or turning off monitoring clears the associated records. Browser restart clears session storage. Disabling monitoring also requests removal of the optional permissions.

Only domains you add to rules or ignore lists are retained as configuration. You can edit or delete them in Settings. Releasing control restores Chrome's prior proxy settings. Clearing configuration also disables monitoring and removes extension settings. Delete any exported backup files separately.

Ordinary browsing, DNS and reloads involve network activity. A local proxy you select may observe connection information and forward traffic outside your device. Use only a proxy you trust. Chrome, your operating system, the proxy and the sites you visit operate independently.

LocalSwitch uses data only to provide the features described here. It complies with the Chrome Web Store User Data Policy, including Limited Use requirements. It does not sell data or use it for advertising or profiling.
