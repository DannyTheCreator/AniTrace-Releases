# 放課後构建与发布

从仓库根目录执行下列命令。日常运行和备份见 [README.md](README.md)，协作约定见 [AGENTS.md](AGENTS.md)，第三方数据和组件见 [NOTICE.md](NOTICE.md)。

## 项目目录

| 位置 | 用途 |
| --- | --- |
| [启动放課後.cmd](启动放課後.cmd)、`server.py`、`desktop.py` | Windows 源码启动器、本地服务和桌面入口。 |
| [后台运行放課後.pyw](后台运行放課後.pyw) | 可选的 Windows 源码托盘入口，使用本机 Python 的 `pywin32`，不随桌面版打包。 |
| `app_info.py`、`app_paths.py` | 产品名、版本、Windows 文件名和本机数据路径。 |
| `bangumi.py`、`series.py`、`detail_archive.py` | Bangumi 请求、详情缓存与离线资料索引。 |
| `preload.py`、`art_preload.py` | 近十年缩略图与全库高清图的后台预加载、进度记录和重试。 |
| `public/` | 网页、样式和脚本。`public/art/` 单独保存用户自定义的横幅。 |
| `data/` | 随包发布的目录快照与索引。本机的 `user.db`、日历更新、缓存设置和 `cache/` 由 Git 忽略。 |
| `tests/` | Python 与 JavaScript 测试。下面的命令均在仓库根目录运行。 |
| `windows/`、`build_windows.py` | 桌面窗口与 Windows 打包脚本。`build/` 存放构建中间文件，`dist/` 存放本机构建结果。 |
| [prepare_release.py](prepare_release.py) | 按清单导出干净的源码 ZIP，从中构建、自检并整理 Windows 版。全程只写入本机。 |
| `references/` | 可选的本机矢量稿和辅助脚本。应用、正式测试和打包均不依赖它。 |

用户可见的名称统一为「放課後」。保留技术标识 `AniTrace`，以便继续读取桌面资料、互相导入旧版和新版的 JSON 备份、识别已运行的实例。源码版端口和动漫花园解析开关仍使用 `ANITRACE_PORT` 和 `ANITRACE_DMHY_DOH`。

### 本机缓存

源码版以仓库根目录为起点，桌面版以 `%LOCALAPPDATA%\AniTrace\` 为起点。`app_paths.cache_dir()` 按类别选择目录。新目录存在时优先使用新目录，否则沿用已有旧目录。全新安装直接创建新目录。

| 类型 | 新目录 | 兼容的旧目录 |
| --- | --- | --- |
| 缩略图与来源标记 | `data/cache/thumbs/` | `data/thumbs/` |
| 标准封面 | `data/cache/covers/` | `public/bgm/` |
| 原海报和首页官方图 | `data/cache/originals/` | `data/originals/` |
| 条目资料 | `data/cache/bgm/` | `data/bgm/` |
| 详情、角色和关联作品 | `data/cache/series/` | `data/series/` |

详情页通过 `GET /api/series/{id}/local` 一次读取该作品的本机资料。这里的 `id` 是 Bangumi 编号。例如 `/anime/4200` 的页面地址使用 AniList 编号，对应的本机接口是 `/api/series/66393/local`。按栏目优先读取有效缓存，缺少时才读内置快照。读取不会联网，也不延长缓存有效期。

详情缓存 7 天内可直接复用，过期后边显示边更新。`GET /api/series/{id}/{part}?live=1` 在没有有效期内的缓存时请求 Bangumi，失败会返回错误状态，便于前端保留本机内容。相同的并发请求共用一次访问。可见页面对暂时性错误依次等待 3、15、60 秒重试，收到 `Retry-After` 时按更长的等待时间执行。官网图搜集依然需要在线条目的官网字段。离线快照不会写入更新缓存或作为官网查询的成功结果。

高清图收集进度与图片放在同一个原图目录，文件名为 `.art-preload.json`。该文件按作品记录检查状态、下次复查时间和本机图片的文件标识。清理原图或全部图片时会重置进度。删除进度文件后再次启动，程序会核对已有文件。暂停状态和是否允许后台搜集高清图保存在 `data/cache_settings.json`。首次运行桌面版且没有旧收藏库或缓存设置时，先写入暂停预加载的偏好，再初始化后台任务。用户可以在「设置与备份 → 缓存管理」开启预加载。源码版和旧资料的默认行为保持不变。上述运行时文件不随程序分发。

后台最多同时处理八部作品，任务启动时间至少错开 0.45 秒。最多并行查找七部作品的官网图片，同一个官网一次只发一个后台请求。后台同时最多下载两张原海报、查询两部作品的 Bangumi 资料，给用户展开卡片和查看详情保留连接。安装了 Pillow 时，收录前还会检查 PNG、WebP 的透明像素比例。浏览器展开时也会检查透明度，遇到大面积透明的装饰层会退回原海报。

初次搜集期间，每 8 个任务会给已到期的复查留一个位置。单部作品因网络问题失败后，通常先等待 2 分钟，连续失败时逐次加倍，最长等 6 小时。旧资料只登记了 HTTP 官网时，程序仅尝试同地址的 HTTPS 版本。如果这个地址从未成功访问且连接超时，间隔 6 小时再试，原海报下载仍可单独重试。图片源指定更长的等待时间时，后台按来源要求延后。下次可尝试的时间随检查进度保留，重启后会重新计算连续失败次数。

需要手动迁移时先退出应用，再将对应旧目录整体移至空闲的新路径。保留缩略图旁的 `.source` 文件、原海报的 `.jpg` 文件、首页推荐图的 `.hero` 文件和自动搜集的 `.scene` 文件。同一条目可以同时有多种图片。若两处都有文件，先核对内容，避免覆盖。自定义横幅和收藏数据库保持原位。

## 本地检查

Python 和 JavaScript 测试集中在 `tests/`。完整检查使用 Python 3.11 和 Node.js，CI 使用 Node.js 24。运行 [tests/check.py](tests/check.py) 会按顺序执行 Python 测试、所有前端脚本的语法检查和 JavaScript 测试。测试用临时数据库和本机回环地址，无需访问外部接口。

```powershell
python -B tests/check.py
```

也可以分项运行。

```powershell
python -B -m unittest discover -v
Get-ChildItem public/*.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE) { throw $_.Name } }
node --test (Get-ChildItem tests/test_*.js).FullName
```

### Windows 源码托盘

有需要时为源码版的 Python 安装 `pywin32`，再运行 `pythonw -B 后台运行放課後.pyw`。托盘和前台共用 `server.source_server()`，仅监听回环地址。重复启动会先核对已有服务的 `/api/ping`，不接管其他程序的端口。更改 Python 代码后，右键黄猫图标选择「停止服务并退出」，再重新启动。托盘诊断日志按需写入 `data/放課後托盘.log`。

希望首次启动时同时打开首页，可运行 `pythonw -B 后台运行放課後.pyw --open`。已有实例时直接打开其首页。

在终端也可运行 `python -B 后台运行放課後.pyw --stop`，等待当前端口的托盘保存进度并退出。它只通知本机对应的托盘窗口，前台运行的服务仍用 `Ctrl+C` 停止。

## Windows x64

使用 x64 Python 3.11、.NET Framework 4.8 和 WebView2 运行时。构建脚本首次从 NuGet 下载固定版本的 Microsoft WebView2 SDK，每次解压前核对 SHA-256。已有打包环境时可以复用，以下是独立克隆的首次配置。

```powershell
python -m venv .build-env
.\.build-env\Scripts\python.exe -m pip install -r requirements-build.txt
```

推荐运行完整打包命令。需要 Node.js 以运行前端测试，在 Git 工作区内还会检查发布清单与 Git 文件列表。已通过工作区任务完成打包时，可直接查看输出。

```powershell
.\.build-env\Scripts\python.exe -B -X utf8 prepare_release.py
```

脚本在 `build/` 下创建独立临时目录，按清单导出并解压源码，运行 `tests/check.py`、编译窗口并生成单文件程序。随后以临时用户目录运行 EXE 自检，核对 ZIP 内容和校验值，最后再次比对源码。只有通过检查的文件才会复制到 `dist/`。构建期间可以继续使用本地服务。

| `dist/` 中的文件 | 用途 |
| --- | --- |
| `放課後-1.1.0-win-x64.exe` | 可直接发给 Windows 用户。 |
| `放課後-1.1.0-win-x64.zip` | 同一 EXE，附使用说明与第三方许可。 |
| `SHA256SUMS.txt` | 上述两个文件的 SHA-256。发布时将这三个文件一起作为 Release 附件。 |
| `放課後-1.1.0-源码.zip` | 本次实际用于构建的源码快照。包含 GitHub Actions 工作流和测试，无 Git 历史或运行时资料。 |

新增或改名文件后，同步检查 `prepare_release.py` 中的源码与测试清单，以及 `build_windows.py` 中的前端和数据清单。构建会读取工作区中的当前文件，包括清单内尚未提交的内容。发布前请检查 Git 差异，将目标源码提交到对应版本。

只需要重新编译 EXE 和便携包时，可以直接运行底层打包脚本，完成后按下节手动自检。

```powershell
.\.build-env\Scripts\python.exe -B -X utf8 build_windows.py
```

### 核验 Windows 包

文件名由 [app_info.py](app_info.py) 生成，例如 `放課後-1.1.0-win-x64.exe`。在仓库根目录用 PowerShell 自检并核验两个文件。

```powershell
$version = python -B -c "from app_info import VERSION; print(VERSION)"
$package = "放課後-$version-win-x64"
$test = Start-Process -FilePath ".\dist\$package.exe" -ArgumentList '--self-test' -WindowStyle Hidden -PassThru -Wait
if ($test.ExitCode -ne 0) { throw "自检失败，退出码 $($test.ExitCode)" }
$sums = Get-Content -LiteralPath .\dist\SHA256SUMS.txt -Encoding UTF8
foreach ($file in "$package.exe", "$package.zip") {
    $hash = (Get-FileHash -LiteralPath ".\dist\$file" -Algorithm SHA256).Hash
    if ($sums -notcontains "$hash  $file") { throw "校验失败 $file" }
}
```

构建脚本按清单打包静态文件、目录索引和窗口组件，检查归档内容并生成 EXE、ZIP 与 UTF-8 编码的 `SHA256SUMS.txt`。自检在临时目录运行，验证空收藏、首页、写入、刷新与重新打开窗口。不要将 `build/`、`dist/`、本机数据库或缓存提交到 Git。

## GitHub Actions

[工作流](.github/workflows/windows.yml) 会在拉取请求上运行测试。推送到 `main` 或手动运行工作流时，还会构建并自检 Windows 版本，生成可下载的 `放課後-windows-x64` 构建产物。

准备发布时，更新 `app_info.py` 中的 `VERSION`，同步 `windows/version.txt`、`windows/Window.cs`、`windows/使用说明.txt` 以及文档中的下载链接和版本示例。确认发布提交已推送、主分支检查通过且该版本未发布后，再创建并推送对应标签。

```powershell
$tag = python -B -c "from app_info import VERSION; print('v' + VERSION)"
git tag $tag
if ($LASTEXITCODE -eq 0) { git push origin "refs/tags/$tag" }
```

推送版本标签会重新测试和构建。标签须与 EXE 产品版本一致。工作流只给创建草稿的任务授予写入权限。普通开发仓库需检查 Releases 中的草稿和三个附件，补充更新说明后手动发布。

[放課後公开发布仓库](https://github.com/DannyTheCreator/AniTrace-Releases) 只接收已核对的版本快照。这里的工作流会执行测试和构建，跳过自动创建草稿。发布时一并上传同一次构建的 EXE、ZIP 和 `SHA256SUMS.txt`，避免混用不同构建的校验值。

GitHub 会过滤附件名中的汉字。上传时将完整文件名用作页面显示标签，将下载文件名设为 `v1.1.0-win-x64.exe` 和 `v1.1.0-win-x64.zip`，随版本更新。保留 EXE 和 ZIP 的原始内容，只替换发布用 `SHA256SUMS.txt` 每行末尾的文件名。核对远端摘要与本地原件一致后，再用公开下载链接复查。

## 可选数据维护

日常运行和构建使用已提交的快照，无需以下步骤。重建会改写索引，请在提交前审查变更。

| 命令 | 输入与作用 |
| --- | --- |
| `python catalog.py` | 读取放在 `data/source.json` 的 [bangumi-data](https://github.com/bangumi-data/bangumi-data) 和 `data/manami.json` 的 [Anime Offline Database](https://github.com/manami-project/anime-offline-database) 完整 JSON，生成基础目录。 |
| `python -B catalog.py --official-sites data/source.json` | 从 bangumi-data 的 `dist/data.json` 提取与基础目录 ID 对应的独立官网地址，单独重建 `data/official_sites.json`。更新时同步记录 NOTICE 中的来源版本。 |
| `python catalog.py --titles <归档.zip>` | 读取 [Bangumi Archive](https://github.com/bangumi/Archive/releases/tag/archive) 中的 `subject.jsonlines`，按动画 ID 为基础目录、补充条目和放送表生成 `data/bangumi_titles.json`。重建目录后可再运行此命令，并同步更新 NOTICE 中的快照日期。 |
| `python -B detail_archive.py <归档.zip>` | 使用同一份官方 ZIP 的原始文件名，按作品、角色和人物 ID 生成 `data/bangumi_details.jsonl`。首行是快照日期，其余每行一部动画。更新时核对 [官方校验值](https://github.com/bangumi/Archive/blob/master/aux/latest.json)、收录数量和 NOTICE 中的版本。原始 ZIP 不随应用分发。 |
| `python season_index.py --fetch --refresh` | 需要 `data/source.json` 和 `beautifulsoup4`，获取季表并重建季度及备选封面索引。 |
| `python posters.py --index` | 从 bgmd 更新封面地址索引。 |
| `python posters.py --season 2025-07` | 预存指定季度的缩略图，仅更新本机缓存。 |

运行时放送更新写入单独的缓存文件，仓库中的 `data/calendar.json` 为初始快照。源码版可选安装 `requests` 来复用预加载连接。数据更新后请重启服务并重新运行测试。

### 首页推荐图

用 Bangumi 条目 ID 在 [data/hero_art.json](data/hero_art.json) 中登记对应季度的官方原图。核对 `page` 出处页和 `url` 最终 HTTPS 图片地址，记录原始像素宽高 `w`、`h` 及应用下载的原文件 `sha256`。更换图片时同步更新这些字段，浏览器据此更新缓存。网址重定向或文件校验失败会触发备用封面。

给展开预览单独补图时，添加 `"shelfOnly": true`，避免改变原本的季度轮播选片。核对剧集、年份、篇章和人物裁切，确保横图来自当前作品。

新增精选图片应使用该季官网主视觉、横版海报或官方宣传海报。查看原图并核对 16∶9 取景、标题遮挡和主要人物位置，确认适合横卡后才标 `"tile": true`。目录 API 只在核准时传出该标记。单集页面、剧照、预告截图和标题占据大半幅的宣传板均不能直接用于横卡。没有合适横图时保留原海报。

单独更新 `hero_art.json` 无需重启源码版。建议先在临时文件中准备完整索引，再一次性替换。读取目录时和后台运行期间约每 30 秒，程序会检查文件是否有变化。整份索引通过条目、来源、尺寸、裁切和校验值检查后才会生效。新条目和有改动的条目会重新核对本机图片，已匹配的文件直接复用。文件缺失、写入不完整或校验失败时，运行中的服务继续使用上一份有效索引。刷新已打开的页面即可读取新版本。

`x`、`y` 是画面在容器内的百分比对齐位置。可选的 `crop` 按原图百分比指定可用区域，依次为左边距、上边距、宽、高，适合避开海报自带的标题栏。`frame` 按推荐区高度的百分比限制桌面取景宽度。请在窄屏和高像素密度屏幕上检查实际画面。发布包只收录索引，首页原图留在本机的 `data/cache/originals/` 或兼容的旧目录中。

首页展开卡片的自动取图逻辑在 `scene_art.py`。程序核对官网标题，只尝试同站点的候选图片。选图时会根据文件名、图片及外层容器的标记跳过背景、单独的人物图层、标题和日期等装饰元素，再检查格式、尺寸和文件大小。对文件名无法区分的已知误选图层，按文件内容的 SHA-256 排除。读取旧缓存和核对预加载进度时也会检查这些标记，避免把已排除的图层当成完整宣传图。

官网同时宣传剧场版时，电视动画和网络动画会跳过路径中明确标有电影版本的候选图。共用官网时，还可用 `VISUAL_OWNERS` 把确认过的原文件限定在对应的作品条目。补充精选图时请按原名、类型、年份和具体篇章复核。播出平台有时会合并短篇集数，需要核对分集内容。

页面打开后，`GET /api/artwork/{id}` 可以查询单部作品最新的本机图片状态。这个接口只读文件信息和官网图的元数据，不请求外站，也不刷新文件的检查时间。有效作品尚无缓存时返回 `{}`，目录外的编号返回 404。需要联网寻找新图时才使用 `GET /api/scene/{id}`。

部分旧条目的官网字段只记录了 HTTP 地址。查找新图时，放課後会尝试同一主机和路径的 HTTPS 页面，并核对网页标题、剧场版副标题和图片来源。连接失败不会改用明文 HTTP。程序还会在启动时核对已选官方图的版本，新增的官方图优先于往年普通海报搜集。

每个 `.scene` 文件由一行 UTF-8 JSON 和原始图片组成，首行记录出处、图片地址、尺寸、ETag 和 SHA-256。文件修改时间代表最近成功检查时间。自动更新独立于推荐图索引，清理「原图」缓存时一并清理。
