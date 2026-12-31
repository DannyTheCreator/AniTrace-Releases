# 放課後 · 数据与第三方组件

## 离线目录

「放課後」将多个来源的元数据按作品 ID 匹配，筛选字段、转换日期、翻译部分标签并合并关联作品。源码目录内的 [data/catalog.json](data/catalog.json) 是随程序分发的基础目录，生成过程见 [catalog.py](catalog.py)。个人收藏、评分和随手记保存在独立的本机数据库中。

- [bangumi-data](https://github.com/bangumi-data/bangumi-data) 提供标题、译名、网站 ID、播出日期与类型，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。
- [Anime Offline Database](https://github.com/manami-project/anime-offline-database) 提供季度、集数、标签、制作公司和关联信息。使用了 2026-07-04 的[数据版本与许可](https://github.com/manami-project/anime-offline-database/blob/2026-27/LICENSE)。
- [详细标签索引](data/detail_tags.json) 使用 [bangumi-data 0.3.242](https://unpkg.com/bangumi-data@0.3.242/dist/data.json) 中的网站 ID，按基础目录的匹配顺序关联 [Anime Offline Database 2026-27](https://github.com/manami-project/anime-offline-database/releases/tag/2026-27)。[生成脚本](catalog.py) 还按动画条目 ID 读取 [Bangumi 官方归档](https://github.com/bangumi/Archive) `dump-2026-12-22.210341Z.zip` 中的公共标签和标记次数至少为 5 的常用标签，仅保留选定词表内的标签。来源、受众优先采用公共分类。索引包含分组、同义词、基础目录内的作品 ID 和标签展示顺序。界面数字按本地匹配的作品数计算。许可沿用基础数据库及各来源声明。
- 合并后的基础数据库按 [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供，来自 Anime Offline Database 的内容适用 [Database Contents License 1.0](https://opendatacommons.org/licenses/dbcl/1-0/)。各来源的署名和内容许可继续保留。桌面用户可以在对应版本的 GitHub Release 中下载源码获取相同的 JSON 文件。

## 放送、索引和在线内容

- [Bangumi](https://github.com/bangumi/api) 提供番名、放送表、评分、条目、人物和图片。离线番名索引和[详情快照](data/bangumi_details.jsonl)取自 [Bangumi 官方归档](https://github.com/bangumi/Archive/releases/tag/archive) 的 `dump-2026-12-22.210341Z.zip`，仅收录目录、补充条目和放送表中同 ID 的动画。番名索引保留中文名与原名。详情快照保留评分、评分人数、简介节选、主要制作人员、角色、配音和目录内关联作品。配音按作品与角色共同匹配，制作职位参考 [Bangumi 的动画职位表](https://github.com/bangumi/common/blob/master/subject_staffs.yml)。快照不含图片和个人记录。随附的放送快照只保留展示与匹配所需的字段。
- [蜜柑计划](https://mikanani.me/) 和 [Yuc](https://yuc.wiki/) 用于核对季度收录、星期与封面地址。封面路径索引提取自 [bgmd / bgmx](https://github.com/yjl9903/bgmx) 的公开条目。
- 备用图片地址涉及 TMDB、MyAnimeList、LiveChart、MBS、朝日放送、Argflix、FirstShowing 等站点。软件包不含这些图片、动画视频或下载资源。图片和在线资料的权利归各自权利人所有。
- 部分首页短简介根据作品公开资料撰写，参考了[异国日记](https://ikoku-anime.com/story/)、[学生会也有洞！](https://nama-anaru.com/character/)、[某暗部的少女共栖](https://toaru-project.com/item/story/)、[FX战士久留美](https://fxkurumi-info.com/)、[冰之城墙](https://korinojoheki-pr.com/)的官方网站和[愚者之夜的 Bangumi 条目](https://bgm.tv/subject/661692)。
- 另有部分短简介根据 Bangumi 条目中的剧情介绍整理，涉及[金牌得主](https://bgm.tv/subject/430699)、[超超超超超喜欢你的100个女朋友 第二季](https://bgm.tv/subject/471793)、[石纪元 科学与未来](https://bgm.tv/subject/471578)、[药屋少女的呢喃 第二季](https://bgm.tv/subject/486347)、[BanG Dream! Ave Mujica](https://bgm.tv/subject/454684)、[中年男的异世界网购生活](https://bgm.tv/subject/508588)和[飙马野郎 JOJO的奇妙冒险 第二&第三赛段](https://bgm.tv/subject/639938)。
- 首页推荐、横卡和展开预览使用作品官网及制作发行方公开的海报与宣传图。部分图片来自 d 动画商店、Apple TV、Prime Video、U-NEXT、Netflix、万代频道等平台的作品页，或 [TMDB](https://www.themoviedb.org/) 收录的宣传素材。[逐部来源](data/hero_art.json)中的 `page` 为出处，`url` 为图像地址，`sha256` 用于核对原文件。首页与详情页也可以读取本机的可选横幅，原版横幅来自 TMDB 和 AniList。上述图片原文件在本机缓存，不随仓库和发布包分发。
- [海报取景表](public/crops.js)只记录显示位置和宽度。部分位置在整理时使用 [Anime Face Detection](https://huggingface.co/deepghs/anime_face_detection) 辅助定位。应用运行时无需该模型，发布包不含模型或原始检测结果。
- 放課後可以在后台为全库作品查找官网主视觉图和原海报。[官网索引](data/official_sites.json)从 [bangumi-data 0.3.242](https://unpkg.com/bangumi-data@0.3.242/dist/data.json)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）按目录 ID 提取 HTTPS 网址，排除多个条目共用的页面。缺少或变更的官网地址可从对应的 Bangumi 条目获取。部分没有 Bangumi ID 的作品还会使用[备用封面索引](data/cover_sources.json)中的图片来源。图片和检查进度只在本机缓存，图片版权归原权利人所有。
- 资源搜索由 [动漫花园](https://share.dmhy.org/)、[蜜柑计划](https://mikanani.me/)、[Nyaa](https://nyaa.si/) 和 [AnimeGarden](https://animes.garden/) 提供。请遵守来源站点的使用条款，仅获取有权使用的内容。

## 文档截图

[首页](../README.md)和[使用指南](../docs/README.md)中的详细标签截图来自放課後 1.3.0，其余界面截图来自 1.2.0。收藏和进度为演示记录。截图中的动画画面、海报和作品标志归各自权利人所有。首页展示《异国日记》，进度示例展示《葬送的芙莉莲》，宣传图出处见[精选图索引](data/hero_art.json)。桌面程序不内置这些截图。

## 程序组件

「放課後」字标和黄猫图标为本项目的原创矢量图形。界面操作图标来自 [Lucide](https://lucide.dev/)，见 [Lucide 许可](public/lucide-LICENSE)。

Windows 构建使用 Python、PyInstaller 与 pywin32。桌面版可在「设置与备份 → 资料与备份 → 第三方许可」查看相应声明。便携 ZIP 中的 `licenses.txt` 也收录了这些声明。

Windows 源码版的可选托盘入口使用本机安装的 [pywin32](https://github.com/mhammond/pywin32)。常规终端启动不依赖此组件。

上述许可仅适用于对应的数据和组件。项目自身代码暂未指定开源许可证。
