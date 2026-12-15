# MarkStack

自托管的书签库和笔记。浏览器扩展和网页双向同步原生书签，全局搜索同时覆盖书签、附注、存档正文和笔记，并容忍不完整输入、词序变化和轻微错字。界面默认是 macOS 风格，也可以换肤。

这是单用户服务：只有一个登录账号，没有注册，也没有多用户数据隔离。

## 安全与初次密码

第一次启动时，服务会生成一个随机密码，并且**只在日志里打印一次**。同时把它写到数据目录的 `initial-password.txt`（权限 600）。数据目录跟着安装位置走，不固定在某个用户的主目录：Compose 用的是 `docker-compose.yml` 旁边的 `./markstack-data`，一条命令安装用的是执行命令时所在目录下的 `./markstack-data`。目录权限是 700。默认用户名是 `admin`，可以用环境变量 `MARKSTACK_USERNAME` 改掉。不要把密码写进仓库或 Compose 文件。

登录之后必须先修改密码，否则不能读写书签和笔记。修改成功后，`initial-password.txt` 会被删除，其他会话也会退出。

密码使用 scrypt 和单独的盐保存。会话令牌和扩展令牌在数据库里只存 SHA-256。网页登录使用 `HttpOnly`、`SameSite=Strict` 的 Cookie，不把令牌放进 `localStorage`，因此页面脚本读不到会话。扩展令牌放在扩展自己的 `chrome.storage` 里，可以在「设置」里单独作废。会话默认 30 天后过期。连续登录失败 8 次后会锁定约 10 分钟。

Markdown 会先转义再渲染，不执行原始 HTML。响应带有限制性的 Content-Security-Policy。检查链接和抓取页面存档时，会拒绝本机、内网、链路本地和云元数据地址，并在每次重定向前重新检查。网站来源不能通过 CORS 读取接口；只有 `chrome-extension://` 来源会收到 CORS 头，而且仍然必须带登录令牌。

如果自行设置 `MARKSTACK_PASSWORD`，那是你提供的启动密码，服务不会把它写进日志，但第一次登录仍然要求修改。

## 用已发布镜像安装

不需要克隆仓库，也不需要在本机构建。镜像发布在 GitHub Container Registry：

`ghcr.io/wm1634208243/markstack`

标签：`latest`、`v1`，以及每次发布的 `sha-` 短提交号。安装使用 `latest`。镜像包含网页构建结果，linux/amd64 和 linux/arm64 都可以拉取。

一条命令（拉取镜像、把数据目录挂到主机、启动应用和升级助手，并说明怎么看初次密码）：

```bash
curl -fsSL https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/install-docker.sh | bash
```

打开 http://127.0.0.1:8787 。数据在当前目录的 `./markstack-data`，对应容器内的 `/data`。

```bash
docker logs markstack
cat ./markstack-data/initial-password.txt
```

如果还没有改过密码，上面这条 `cat` 就能读到初次密码。登录并修改密码之后，这个文件会被删除。

已经用命名卷 `markstack-data`，或者上一版的 `~/.markstack-data` 装过的实例，再运行这一条安装命令时，如果 `./markstack-data` 还是空的，会先复制 `~/.markstack-data`，没有的话再复制命名卷。原来的目录和卷都保留，不会删除。停止：`docker stop markstack`。

### Docker Compose

把仓库里的 `docker-compose.yml` 放到一个目录后：

```bash
docker compose pull
docker compose up -d
```

Compose 默认拉取 `ghcr.io/wm1634208243/markstack:latest`，不会在本机构建，并且会同时启动升级助手。数据目录是 Compose 文件旁边的 `./markstack-data`，换一个目录放 Compose 文件，数据就跟到那个目录。以前的命名卷仍写在 Compose 文件里（`docker volume ls` 里通常是 `目录名_markstack-data`）。`docker compose up -d` 时，如果 `./markstack-data` 还是空的，会先复制 `~/.markstack-data` 里的文件；那里没有的话，再复制命名卷。原来的目录和卷都不会删除。

已经在跑的实例，在放着 `docker-compose.yml` 的目录执行：

```bash
docker compose stop markstack
docker compose up -d
cat ./markstack-data/initial-password.txt
```

`stop` 只停应用容器，好让复制时数据库已经写完。不要加 `-v`。升级助手可以继续跑。

```bash
docker compose logs markstack
```

如果已经克隆了仓库，也可以：

```bash
chmod +x scripts/install.sh
./scripts/install.sh
```

这个脚本同样是拉取已发布镜像，不是本地构建。

## 网页升级

登录并修改初始密码之后，打开「设置 → 升级」。默认的一条命令安装和默认的 Docker Compose 都会连上升级助手，页面上有「开始升级」。它显示当前镜像版本和 GitHub 上 `latest` 的版本。

开始升级会拉取 `ghcr.io/wm1634208243/markstack:latest`，按当前容器的端口、环境变量和挂载重建。旁边的 `./markstack-data` 会保留。应用容器里的进程换不了自己的镜像，所以助手是旁边单独的容器：Docker 套接字只挂在助手上，不挂进应用容器。助手只接受本机套接字里的这一条升级请求，不会删除数据目录、上一版主目录里的数据，或原来的数据卷，也不会换成别的镜像。

令牌由助手生成，写在 `~/.markstack/upgrade.token`，权限 600，不会进仓库。没有登录的请求和扩展登录令牌都不能调用升级接口。

一条命令：

```bash
curl -fsSL https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/install-docker.sh | bash
```

Compose：

```bash
docker compose pull
docker compose up -d
```

不需要额外开关。已经装好的实例，重新运行上面的安装命令或 Compose 就会接上助手，数据卷还在。如果 Docker 套接字不在 `/var/run/docker.sock`（例如 rootless），先设置 `MARKSTACK_DOCKER_SOCK` 再启动 Compose。一条命令安装会先找 `DOCKER_HOST`，再找 `/var/run/docker.sock` 和 `/run/docker.sock`。

不想从网页升级时，一条命令安装可以关掉助手：

```bash
MARKSTACK_UPGRADE_HELPER=0 curl -fsSL https://raw.githubusercontent.com/wm1634208243/MarkStack/main/scripts/install-docker.sh | bash
```

助手没连上时，设置页仍会给出这两条命令，需要在服务器上执行。

只有在需要改源码后自己构建时，才加上本地构建文件。本地构建也会启动升级助手，同样不会把 Docker 套接字挂进应用容器：

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

## 开发

需要 Node.js 22 或更新版本。

```bash
npm install
npm run dev
```

网页在 http://127.0.0.1:5173 ，接口在 http://127.0.0.1:8787 ，开发服务器会把 `/api` 代理过去。`npm test` 会先做 TypeScript 检查，再跑测试。`npm run build` 会检查类型并构建网页。

## 浏览器扩展

扩展是 Manifest V3 的普通 JavaScript，不用构建就能加载。

登录网页后，如果这个浏览器还没装扩展，页面顶部会提示安装。点「下载扩展」会从 MarkStack 服务器下载 `markstack-extension.zip`，不需要登录 GitHub。这个下载只包含扩展文件，不含数据库、密码或笔记。关掉提示后，这个浏览器不会再弹出，除非清掉本机站点数据。

Chrome、Edge 和其他 Chromium 浏览器不允许普通网页直接安装扩展，也不能安装来源不明的 CRX。所以下载不是安装本身。剩下的步骤是：

1. 解压下载的压缩包。
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`）。
3. 打开「开发者模式」。
4. 选择「加载已解压的扩展程序」，指向解压后的文件夹。

已经装好的扩展会在页面上留下标记，提示不会出现。这个标记来自扩展里的 `presence.js`：它只在带有 `markstack-app` 标记的页面上设置一个属性，不读取页面内容，也不把数据发出去。

从源码加载时也可以不下载压缩包：

1. 打开 `chrome://extensions`（Chromium 系浏览器同样适用）。
2. 打开「开发者模式」。
3. 选择「加载已解压的扩展程序」，指向仓库里的 `extension` 目录。
4. 在弹窗里填写服务器地址。开发时网页是 5173，扩展应填写 `http://127.0.0.1:8787`。
5. 用启动用户名和当前密码登录。扩展会请求访问该地址的权限。

弹窗可以立刻同步，也可以保存当前页面：选择文件夹、填写标签和短注，并可选抓取页面文字。

保存有两种方式：

- **仅保存到 MarkStack**：写入网页库，不在浏览器书签里新建。之后的双向同步不会因为它不在浏览器里就把它删掉，也不会补进浏览器书签。如果这个网址本来就在浏览器书签里，那一条原有书签保持不动。
- **保存并同步到浏览器**：写入 MarkStack，并在对应文件夹里创建浏览器书签。

网页卡片上会标出「仅网页」。在卡片菜单里可以选择「同步到浏览器」，下一次同步就会把它放进浏览器；「仅保留在网页」则会在下一次同步时从浏览器去掉由这条记录创建的书签，网页里的记录仍在。

### 同步行为

- 双向同步新增、改标题或链接、移动、调整顺序和删除。
- 浏览器的书签栏、其他书签、移动书签对应三个根文件夹，不能删除。
- 第一次连接时，按文件夹名称和链接配对，避免同一条链接复制两份。
- 两边都改过标题、链接或位置时，以浏览器这一侧为准。
- 描述、标签、附注、置顶、已读状态和页面存档只存在服务器上，同步不会把它们清掉。
- 删除书签或笔记会进入回收站，数据库里仍保留记录。从浏览器同步来的删除也是标记删除，不会立刻物理删除，所以可以恢复。
- 在网页里恢复书签会清掉删除标记。如果浏览器里已经没有它，下次同步会按服务器记录重新创建，并尽量恢复原来的文件夹。
- 回收站里的「彻底删除」只是让网页不再显示。同步快照仍保留删除标记，避免浏览器把已经删掉的项目又推回来。如果浏览器里其实还留着这本书签，下一次同步可能把它当成新书签。
- 顺序按浏览器里同一父级下的位置保存。网页为了卡片布局，把子文件夹显示在书签上方。

## 搜索

顶部搜索框和 Ctrl+K / Cmd+K 打开同一个搜索层。结果会标明是书签还是笔记。搜索范围包括标题、链接、描述、标签、文件夹、附注、页面存档和笔记正文。中文可以不按顺序匹配，也允许少量错字。在结果里按 Enter 打开当前项，按 Alt+1 到 Alt+9 直接打开对应结果。

## 笔记和 Markdown

笔记是独立内容，不只是书签下面的一句附注。编辑器带实时预览，也有工具栏。支持标题、粗体、斜体、删除线、行内代码、围栏代码块、链接、图片（只允许 http/https）、有序和无序列表、嵌套列表、任务列表、表格、引用和分隔线。原始 HTML 会被转义，`javascript:` 和 `data:` 链接不会变成可点击地址。

每次保存会留下一个版本。可以查看和当前内容的差异，并恢复某一版。快捷键：Ctrl/Cmd+S 保存，Ctrl/Cmd+Shift+N 新建笔记，Ctrl/Cmd+Shift+B 新建书签。

## 换肤

默认外观接近 macOS：系统字体栈、半透明侧边栏、圆角和轻阴影。没有手动选择时，跟随系统的浅色或深色。另外内置宣纸、石墨、松绿和暮色。也可以自己调强调色、背景、侧边栏、文字、圆角和字号，保存、复制或删除。Ctrl/Cmd+Shift+Y 轮换皮肤。手机宽度下，导航会变成底部栏。

## 整理

- 重复网址可以合并，多余的进入回收站。
- 链接检查会标出打不开的页面。内网地址不会被请求。
- 页面存档保存公开网页的正文，之后即使原页面消失，搜索和阅读仍然可用。
- 可以导出 Netscape 书签 HTML、笔记 Markdown，或下载整库 JSON 备份。

## 备份与恢复

网页「整理」里的「下载整库备份」需要登录。备份是 JSON，包含文件夹、书签（含存档正文）、标签、清单、笔记本、笔记、版本和皮肤。不包含密码哈希和会话令牌。恢复可以选择：

- 合并：按标识写入，已有记录会被备份里的同标识记录更新，备份里没有的记录会保留。
- 替换：必须输入 `REPLACE` 并确认。当前库会被清空，再用备份重建。登录账号不变。

页面存档存在 SQLite 的书签字段里，不另存文件，所以 JSON 备份已经包含它们。

整目录备份（包含数据库文件和尚未删除的初始密码文件）。数据在 Compose 文件旁边的 `./markstack-data`：

```bash
docker compose stop markstack
tar czf markstack-data.tgz -C markstack-data .
docker compose start markstack
```

一条命令安装时，在当时执行安装命令的目录里，把 `docker compose` 换成 `docker stop markstack` 和 `docker start markstack`。恢复：

```bash
docker compose stop markstack
rm -rf markstack-data/*
tar xzf markstack-data.tgz -C markstack-data
docker compose start markstack
```

上一版的 `~/.markstack-data` 和命名卷如果还在，只是迁移前留下的副本。默认安装不再把它们挂进应用容器，也不会删除它们。

## 许可

Apache-2.0，见 `LICENSE`。
