[← 放課後](../README.md)　/　源码

# 从源码运行

只想追番可以直接[下载 Windows 版](../docs/README.md#下载与启动)。以下步骤适用于当前主分支和 [v1.3.0 源码](https://github.com/DannyTheCreator/AniTrace-Releases/tree/v1.3.0)。如果使用 v1.2.0 或更早版本的源码包，`server.py` 在仓库根目录，省略第一行即可。

```sh
cd src
python -B server.py --open
```

使用 Python 3.11，前台运行只需标准库。Windows 也可以双击 [启动放課後.cmd](启动放課後.cmd)。请保持终端打开，按 `Ctrl+C` 结束服务。默认地址为 `http://127.0.0.1:8756/`。若端口被占用，先在 PowerShell 设置 `$env:ANITRACE_PORT = '8757'`。

**已有旧源码收藏时**，请用原版本导出 JSON，再在当前版本中导入。v1.2.0 源码包中的 `data/user.db` 和当前的 `src/data/user.db` 分开保存，详见[备份与迁移](../docs/README.md#收藏与备份)。源码版默认启用图片预加载，可在「设置与备份 → 缓存管理」暂停。

## 代码入口

| 位置 | 用途 |
| --- | --- |
| [server.py](server.py) · [app_paths.py](app_paths.py) | 本机 HTTP 服务、个人收藏与资料目录 |
| [public/](public/) | 页面、交互脚本、样式和黄猫字标 |
| [catalog.py](catalog.py) · [详细标签索引](data/detail_tags.json) | 离线标签、同义词和作品编号的生成方式，见[数据维护](BUILD.md#可选数据维护) |
| [data/](data/) · [NOTICE.md](NOTICE.md) | 随包发布的离线索引、数据来源与许可 |
| [desktop.py](desktop.py) · [windows/](windows/) | Windows 启动器、托盘图标与版本信息 |
| [tests/](tests/) · [构建说明](BUILD.md) | 测试、打包、自检和数据维护 |

在这里运行 `python -B tests/check.py` 可执行 Python 与 JavaScript 检查，需要 Node.js。构建 Windows 版前请阅读[构建与自检](BUILD.md#windows-x64)。

### Windows 后台运行

可选的 [后台运行放課後.pyw](后台运行放課後.pyw) 需要 `pywin32`。双击任务栏里的黄猫打开首页，右键可查看高清图进度、打开缓存目录或选择「停止服务并退出」。托盘版与终端版共用端口、收藏和缓存。重复运行脚本会静默复用已有服务。需要同时打开首页时，在 `src/` 目录运行 `pythonw -B 后台运行放課後.pyw --open`。切换运行方式前请退出原实例。托盘入口不会设置开机自启。

服务仅监听 `127.0.0.1`。前端依赖 Python 接口与本机数据库，直接打开 HTML 或使用静态托管无法运行完整应用。

[使用指南](../docs/README.md)　·　[开发约定](AGENTS.md)　·　[测试与构建工作流](../.github/workflows/windows.yml)
