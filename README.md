# 媒体工作台

在 Windows 桌面会话中使用 Node.js 22.12+ 启动。

```powershell
npm ci
npm run build
npm start
```

打开 [媒体工作台](http://127.0.0.1:4381)。「新建工程」和「打开工程」使用 Windows 原生目录选择器。开发时用 `npm run dev`。

通过 `WORKBENCH_PORT` 指定主端口。需要同时保留其他本机入口时，可用 `WORKBENCH_PORT_ALIASES` 指定以逗号分隔的端口，由同一工作台进程监听。

## 剪辑

- 左侧素材库导入图片、视频、音频。Ctrl+滚轮调整缩略图大小，切换到「设定」可维护工程角色与参考图。
- 在「共享」中选中素材后，可在属性栏预览详情、添加到工程或移出共享区。工程中的共享引用带「共享」角标，可从属性栏移出工程。见 [本机共享素材规范](docs/shared-media.md)。
- 在时间线的分镜轨按播放头位置添加镜头。可自由拖动、裁切、叠放或移入其他分镜轨，并关联人物。轨道的眼睛图标控制该轨显示，工具栏的分镜图标可收起整组分镜轨。
- 将图片或视频拖到分镜或参考子轨，也可在分镜属性中多选并批量加入。素材以独立片段排布，可拖动、裁切、分割及跨轨移动。父轨的箭头可折叠或展开子轨。选中参考片段后可查看中文提示词、生成参数，或按当前裁切范围加入成片。
- 重叠的片段和过渡条显示在同一轨道行。点击过渡条可选择过渡方式或选中被覆盖的片段。拖动过渡条中间可平移，拖动两端可调整时长。新过渡默认占满重叠区，先缩短后即可在重叠区内平移。
- 视频和参考轨支持硬切、叠化和左右擦除，音频轨支持混音和交叉淡化。把素材或现有片段拖到轨道列表下方的空白区域，可松手新建轨道。
- Ctrl+滚轮以鼠标所在时间为中心缩放时间线。用时间尺拖动播放头到左右边缘时，时间线会持续滚动。将视频、分镜或参考轨的轨头拖入预览区，可与固定的成片区域同步对比。
- 拖动或裁切片段时，边缘可吸附到播放头、时间线起点和可见片段的边缘。工具栏可开关吸附，按住 Alt 拖动可临时跳过。
- 按 C 或点击剃刀工具，随后在片段上点击切点。V 或 Esc 返回普通选择。
- 拖动片段边缘可延长。选中片段后，把播放头停在片段外侧并按 E，可将对应边缘延长至播放头。视频越过源素材末尾后定格在最后一帧，原声播放到源素材结束。
- 选中素材、设定、分镜、片段或轨道，在右侧属性栏编辑。点击属性栏右上角可收起或展开。
- 播放控件和左右方向键都可逐帧移动。空格播放或暂停，Ctrl+B 分割，Delete 删除，Ctrl+Z 撤销，Ctrl+Shift+Z 或 Ctrl+Y 重做，Home 和 End 跳到开头和结尾。时间线右侧可打开快捷键列表。
- 导出 H.264 MP4 时可选范围、分辨率、帧率、画质和嵌入字幕。默认使用整条时间线、720p、30 fps、标准画质和嵌入字幕。

## 工程文件

右键点击工程、素材、人设、分镜、片段、轨道、预览或属性栏，可选择「复制上下文」或「复制详细上下文」。前者复制当前控件的名称、值或对象 ID，后者还包含工程路径、关联数据和本机 HTTP 接口。键盘可用 Shift+F10 打开菜单。

项目根目录下的 `projects/` 是本机视频工程目录，「新建工程」和「打开工程」从这里选择，也可以浏览其他位置。一个子目录对应一个工程。`media-workbench.json` 保存工程数据、参数和版本，`media/` 存放本地素材，`exports/` 存放成片。本地素材使用相对路径，共享素材使用本机共享 ID。

`composition.shots` 保存分镜的 `trackId`、`start`、`duration` 和镜头描述。`composition.timeline` 保存所有轨道和剪辑片段，时间值为 30 fps 的整数帧。工程格式 4 用参考片段的 `assetId` 引用素材，可用 `shotId` 关联镜头。参考片段的起点和时长可独立编辑。首次打开旧工程时，旧分镜的图片和视频引用与已有参考片段关联，缺少相应片段时自动建立。版本快照也按相同规则迁移。含旧会话记录的工程会另存一份转换前的 JSON。

`composition.timeline.transitions` 保存两个同轨重叠片段之间的过渡，每项含两个 `clipIds` 和过渡 `kind`。可选的 `range` 使用以重叠起点为基准的 `offset` 和 `duration`，单位为帧。省略 `range` 时使用整个重叠区。缩短重叠时自定义范围会收进重叠区，取消重叠时移除过渡，撤销可恢复。

视频轨和参考子轨中的视频片段可延长到源素材末尾之后，超出的 `duration` 对应末帧定格。纯定格片段的 `sourceStart` 等于素材总帧数。音频轨按源素材范围裁切。

外部 Codex 对话可以直接编辑工程文件，也可以调用下面的 HTTP 接口。保存文件后，打开的工作台自动更新。直接编辑时建议写到同目录临时文件再替换原文件，批量修改前可以通过版本接口建立快照。HTTP 批量编辑会在跨环节或一次变更至少三项时自动保存修改前的版本。

## 本机 HTTP 接口

基地址为 `http://127.0.0.1:4381`。项目路由使用 `POST /api/workspaces` 返回的 `id`。编辑请求提交最近读取的 `fileVersion`，工程文件已变化时返回 HTTP 409，重新读取后即可按新状态编辑。

| 方法和路径 | 用途 |
| --- | --- |
| `GET /api/schemas` | 读取工程文件、批量编辑、工作台设置和导出选项的 JSON Schema |
| `POST /api/workspaces` | 传入绝对路径 `path` 和布尔值 `create`，打开或新建工程 |
| `GET /api/workspaces/:id` | 读取当前工程、素材、版本列表和 `fileVersion` |
| `GET /api/workspaces/:id/document` | 读取完整工程文件，包括版本快照 |
| `POST /api/workspaces/:id/edits` | 提交 `fileVersion` 和 `operations`，可选 `checkpoint` 为修改前的版本命名 |
| `POST /api/workspaces/:id/assets` | 以 multipart 的 `media` 字段导入一个或多个素材 |
| `GET /api/workspaces/:id/assets/:asset` | 读取素材内容，支持 Range |
| `GET /api/workspaces/:id/assets/:asset/preview` | 读取图片、视频缩略图或音频波形。附加 `?waveform=1` 可读取视频的音轨波形 |
| `PATCH /api/workspaces/:id/assets/:asset` | 传入 `fileVersion` 与 `name` 或 `generation`，修改显示名称或记录生成属性 |
| `DELETE /api/workspaces/:id/assets/:asset` | 传入 `fileVersion`，移除当前工程中未被时间线或角色设定使用的共享引用 |
| `GET /api/shared-assets` | 查询本机共享素材 |
| `DELETE /api/shared-assets/:asset` | 从共享区撤下素材，已有工程引用仍可读取原件 |
| `POST /api/workspaces/:id/assets/:asset/share` | 在本机共享库登记工程素材原件 |
| `POST /api/workspaces/:id/shared-assets/:asset` | 添加素材引用，返回 `workspace` 与 `assetId` |
| `POST /api/workspaces/:id/versions` | 传入 `name` 保存版本 |
| `POST /api/workspaces/:id/versions/:version/restore` | 恢复版本并保存恢复前状态 |
| `PUT /api/workspaces/:id/settings` | 保存 ComfyUI 地址和工作流配置 |
| `PATCH /api/workspaces/:id/settings` | 传入 `fileVersion` 和需要保存的 `project` 或 `settings`，一次写入工程与生成设置 |
| `POST /api/workspaces/:id/comfy/test` | 传入 `url` 测试 ComfyUI 连接 |
| `POST /api/workspaces/:id/comfy` | 传入 `kind` 和 `entityId` 提交生成任务。分镜工作流可选填 `referenceAssetId` 指定关联的参考图 |
| `POST /api/workspaces/:id/exports` | 提交 MP4 导出任务。可传 `resolution`、`frameRate`、`quality`、`captions` 与 `range`，区间按工程帧填写 `start` 和 `end`，包含起点，截止于出点 |
| `GET /api/jobs/:id` | 查询生成或导出状态和结果 |
| `GET /api/workspaces/:id/exports/:file` | 下载结果中的成片文件 |

以下 PowerShell 示例打开工程并修改片名。

```powershell
$workbenchUrl = 'http://127.0.0.1:4381'
$project = Invoke-RestMethod "$workbenchUrl/api/workspaces" -Method Post -ContentType 'application/json; charset=utf-8' -Body (@{
  path = 'D:\Video\MyProject'
  create = $false
} | ConvertTo-Json)

Invoke-RestMethod "$workbenchUrl/api/workspaces/$($project.id)/edits" -Method Post -ContentType 'application/json; charset=utf-8' -Body (@{
  fileVersion = $project.fileVersion
  operations = @(@{ type = 'setBrief'; title = '新片名'; brief = $project.composition.brief })
} | ConvertTo-Json -Depth 8)
```

## ComfyUI

点击顶部齿轮打开「工作台设置」，可编辑工程名称、备注和 ComfyUI 设置。人设出图、分镜出图和图生视频初始为空。导入各自的 API 格式 JSON 后，可把提示词、参考图、随机种子、时长或输出前缀映射到节点字段。生成的图片、视频进入素材库，并以独立参考片段加入分镜。工作流绑定参考图且镜头关联多张图片时，可从生成按钮的菜单选择本次输入。
