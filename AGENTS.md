# Media Workbench

## 功能与界面设计

- 使用项目中的官方 [semi-design-guide](.agents/skills/semi-design-guide/SKILL.md) 设计新功能、选择组件和调整交互。组件和样式沿用 Semi Design。
- 先确认项目锁定的 Semi Design 版本，再用 `semi-mcp` 查对应版本的组件文档。需要确认行为时查组件源码或本地类型定义。
- 工作台设置使用独立弹窗。常用操作优先使用 Semi 图标按钮和 Tooltip，保留可访问名称、必要的字段标签和危险操作提示。
- 使用项目现有构建和本地浏览器验证修改后的界面，确认关键操作能完成。

## 动漫 OP / ED 转绘

- 在本工作区制作、审阅或修订动漫 OP、ED、NCOP、NCED 转绘时，使用项目版 [anime-op-ed-redraw](.agents/skills/anime-op-ed-redraw/SKILL.md)。分镜、同步审片、剪辑和成片导出以媒体工作台工程为准。

## 分镜素材命名

- 同一个镜头在分镜表、生成请求和剪辑中沿用同一镜号，例如 `S03-K04`。图片与视频共用镜号。
- 分镜图采用 `<镜号>_img_vNNN.<扩展名>`，例如 `S03-K04_img_v001.png`。同一版有多张关键帧时，在版本前加位置，例如 `S03-K04_img_start_v001.png`、`S03-K04_img_f0740_v001.png`。
- 分镜视频采用 `<镜号>_vid_vNNN.<扩展名>`，例如 `S03-K04_vid_v001.mp4`。一段素材覆盖连续镜头时写出首尾镜号，例如 `S03-K04-K05_vid_v001.mp4`。图和视频各自递增版本。
