[← 放課後](../README.md)　/　使用指南

# 开始使用放課後

[下载](#下载与启动)　·　[文件校验](#校验下载文件)　·　[追番与评分](tracking.md)　·　[备份与迁移](#收藏与备份)　·　[图片与缓存](artwork.md)　·　[联网与隐私](privacy.md)

## 下载与启动

放課後 1.3.0 支持 **Windows 10 / 11 x64**。两个文件包含同一个未签名的启动器，任选一个即可。无需安装 Python，也无需注册。

| 下载 | 打开方式 |
| --- | --- |
| **[Windows 版 EXE](https://github.com/DannyTheCreator/AniTrace-Releases/releases/download/v1.3.0/v1.3.0-win-x64.exe)** | [核对文件](#校验下载文件)后，双击 `v1.3.0-win-x64.exe`。 |
| [便携 ZIP](https://github.com/DannyTheCreator/AniTrace-Releases/releases/download/v1.3.0/v1.3.0-win-x64.zip) | 右键选择「全部解压」，双击 `放課後-1.3.0-win-x64.exe`。附使用说明和第三方许可。 |

GitHub 的绿色「Code」按钮和发布页里的「Source code」提供[源码](../src/README.md)。想直接使用，请选上面的 EXE 或 ZIP。其他版本见[发布记录](https://github.com/DannyTheCreator/AniTrace-Releases/releases)。

- **打开**　启动器优先打开 Chrome 普通标签页，Chrome 不可用时会尝试默认浏览器。服务只在这台电脑运行，不会设置开机自启。
- **回来**　关闭标签页后，服务仍会运行。双击任务栏通知区域里的黄猫，或再次运行 EXE。找不到黄猫时，展开任务栏的隐藏图标。
- **退出**　右键黄猫，选择「停止服务并退出」。替换 EXE 前请先退出。

### 校验下载文件

在下载目录打开 PowerShell，根据下载的文件运行其中一条命令。将结果中的 `Hash` 与 [SHA256SUMS.txt](https://github.com/DannyTheCreator/AniTrace-Releases/releases/download/v1.3.0/SHA256SUMS.txt) 里同名文件的值逐字对照，字母大小写不影响结果。如果不同，请勿运行，回到 [1.3.0 发布页](https://github.com/DannyTheCreator/AniTrace-Releases/releases/tag/v1.3.0)重新下载。

```powershell
Get-FileHash -LiteralPath '.\v1.3.0-win-x64.exe' -Algorithm SHA256
Get-FileHash -LiteralPath '.\v1.3.0-win-x64.zip' -Algorithm SHA256
```

## 把第一部番加入收藏

按 <kbd>/</kbd> 输入番名，选中作品并点「追番」。下次打开「我的收藏 → 在看」，封面左上角就是你的观看进度。点 `+1` 记一集，点错了可以「撤销」。

![我的收藏，封面上显示已看集数和总集数，右下角的加一按钮可以更新进度](assets/library.jpg)

- 想按题材挑一部新番，试试[详细标签](tracking.md#详细标签)。按播出日找番、补记多集、评分和做年度总结，见[追番与记录](tracking.md)。
- 图片首次浏览时按需加载。可以在「设置与备份 → 缓存管理」启用预加载，全库可能占用数 GB 流量和磁盘空间。详见[画质与缓存](artwork.md)。
- 没有网络时，仍可搜索内置的 8,930 条基础动画记录、查看已有资料并编辑收藏。详见[联网与隐私](privacy.md)。

## 收藏与备份

**升级**　先导出记录并退出旧版，再替换 EXE。同一 Windows 账户下，发布版会沿用原来的收藏、笔记和图片缓存。从旧版独立窗口升级后，请在 Chrome 里重新选择主题和画质。仅删除 EXE 会保留资料。

**换电脑或切换运行方式**　收藏跟随电脑上的资料目录。便携 ZIP 只带程序和说明，复制启动器不会带走收藏。

1. 在原应用右上角打开「设置与备份 → 资料与备份」，点「导出记录」。把 `放課後-YYYY-MM-DD.json` 复制到新电脑，文件包含个人评分和随手记，请妥善保存。
2. 在新应用的同一位置点「导入记录」，选择刚才的 JSON。旧版导出的备份也可以使用。
3. 在「我的收藏」核对数量和进度。导入只补充本机缺少的作品，跳过已有、目录外或无效的记录。「撤销」只移除本次新增的记录。

导出时应用会重新读取本机收藏。若本地服务中断，请重新启动再导出。启动时读取失败，可点「重新读取」。

<details>
<summary><strong>收藏保存在哪里？</strong></summary>

| 运行方式 | 收藏数据库 | 默认端口 |
| --- | --- | --- |
| Windows 发布版（EXE 或 ZIP） | `%LOCALAPPDATA%\AniTrace\data\user.db` | 18756，被占用时自动选择空闲端口 |
| 1.3.0 标签及当前主分支源码版 | `src/data/user.db` | 8756 |
| 1.2.0 及以前的标签源码版 | `data/user.db` | 8756 |

从旧源码目录升级时，先在原版本导出，再在新版导入。原数据库和自定义横幅不会自动搬迁。开发工作区内的本地试用版另有独立目录，见[本机缓存](../src/BUILD.md#本机缓存)。

</details>

[返回首页](../README.md)　·　[追番与记录 →](tracking.md)
