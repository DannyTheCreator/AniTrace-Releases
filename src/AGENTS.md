# 放課後开发约定

项目统一称「放課後」。在回复、界面、文档、启动器和发布附件中沿用黄猫字标的写法。`AniTrace` 用于仓库地址、桌面数据目录、旧备份格式和程序间识别，修改显示名称时保留这些兼容标识。

## 默认工作范围

- 日常迭代在本地工作树完成。用户未指定其他平台时，只优化 PC 端，包括 Windows 启动器、托盘和电脑浏览器。调整共享样式或逻辑时，尽量保持手机、平板的现有体验。
- **禁止 AI 重绘。** 图片优先沿用原图，可按需要调整清晰度来源、裁切和展示位置。工作区提供的常用提示词供参考，结合本次需求选用。
- GitHub 版沿用上次发布的快照。收到明确上传或发布要求后，再按指定范围准备新快照或推送。分享时直接使用相应版本的发布附件。日常测试、本地打包、咨询发布步骤都按本机操作处理。

## 本地开发

- 从仓库的 `src/` 目录运行 `python -B server.py --open`，Windows 也可双击 [启动放課後.cmd](启动放課後.cmd)。前端在 `public/`，服务入口在 `server.py`。改前端后刷新，改 Python 后重启。
- 修改前后检查 `git status --short` 和差异，保留用户已有改动。运行 `python -B -m unittest discover -v`。前端有改动时用 `node --check` 检查脚本并运行 `tests/test_*.js`。一并执行这些检查的命令是 `python -B tests/check.py`。
- 使用方式见[用户指南](../docs/README.md)，源码入口见 [README.md](README.md)，目录、测试、构建与发布见 [BUILD.md](BUILD.md)，数据及许可见 [NOTICE.md](NOTICE.md)。改动入口、路径、版本或数据来源时，同步更新相关说明和测试。

## 本机文件

只分发打包清单中的数据快照与前端资源。保留 `data/user.db`、备份、`public/art/` 和现有缓存。临时测试使用独立数据目录。`build/`、`dist/` 和 `references/` 是本地目录，日常检索和发布时跳过。

完整打包使用 [prepare_release.py](prepare_release.py)，从源码 ZIP 测试、构建并自检 Windows 启动器和 Chrome 页面。独立运行默认输出到 `dist/`，配套工作区的 `--workspace` 仅更新本地试用 EXE。首页、指南和截图也须列入源码清单，勿将演示图片打入桌面版。增加、改名或删除发布文件后，核对其中的源码清单和 [build_windows.py](build_windows.py) 的资源清单。
