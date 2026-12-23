# 飞书甘特图同步到 Pocket OS

入口为工作台「工具 → 导入与集成 → 飞书甘特图同步」。来源预填为以下两张表。面板可以查看字段名称、字段 ID、字段类型代码和关联目标。

| 来源 | 标识 |
| --- | --- |
| Base「拍摄排期总表」 | `VOvnbsM67aapy0sCScYchuswnyd` |
| 项目总表「数据表」 | `tblzjPoZDSrXZ4Vt` |
| 分段拍摄表「拍摄场次」 | `tblIKXERfXRJ0dhn` |
| 场次上的「所属项目」 | `fldEf45ZBn`，单向关联到项目总表 |

## Docker 配置

在飞书开放平台创建企业自建应用并发布。开通 `base:field:read`、`base:record:retrieve`、`base:record:read` 或覆盖这些读操作的多维表格只读权限。将应用加入该 Base 的权限范围，确保应用能读取两个源表的所有相关行与字段。启用多维表格高级权限时，也为应用设置相应的可读角色。Pocket 调用字段列表、[查询记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/search)和[批量获取记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_get)。

在 Docker Compose 的 `.env` 或容器环境中设置以下变量。

```dotenv
POCKET_OS_FEISHU_APP_ID=
POCKET_OS_FEISHU_APP_SECRET=
POCKET_OS_FEISHU_EVENT_TOKEN=
POCKET_OS_FEISHU_EVENT_ENCRYPT_KEY=
POCKET_OS_FEISHU_POLL_MINUTES=10
```

`POCKET_OS_PASSWORD` 启用工作台。没有飞书凭证时 Pocket 可正常启动，飞书同步面板会提示配置凭证。自动同步默认关闭。补查间隔支持 1–1440 分钟，可在同步面板的「同步设置」里直接修改并保存（保存后重新计时）；`POCKET_OS_FEISHU_POLL_MINUTES` 只作为尚未在面板保存时的默认值。面板会显示下一次断线补查时间。App Secret、Verification Token 和 Encrypt Key 由部署环境持有。

### 接收变更事件

1. 将飞书开放平台应用的回调方式设为「将事件发送至开发者服务器」，配置 Verification Token 和 Encrypt Key，并在容器中填写相同的值。
2. 在开放平台配置 HTTPS 请求地址 `https://<Pocket 外部访问地址>/api/feishu-gantt/events`，添加多维表格记录变更事件 `drive.file.bitable_record_changed_v1`，发布应用。反向代理应允许飞书直接向该路径发送 POST，由 Pocket 验证回调。
3. 由有权限的 Base 所有者或管理人员使用该飞书应用订阅本 Base 的资源事件。调用 `POST /open-apis/drive/v1/files/VOvnbsM67aapy0sCScYchuswnyd/subscribe?file_type=bitable`，并用对应的 `get_subscribe` 接口查询订阅状态。资源订阅是飞书侧的一次性配置，Pocket 只读取飞书业务数据。
4. 凭证与首次绑定就绪后，修改隔离 Base 中的一条测试记录，检查面板的最近结果是否显示事件触发。回调不可用时，启用了自动同步的实例仍会按配置补查。

飞书官方说明：[开发者服务器接收事件](https://open.feishu.cn/document/event-subscription-guide/event-subscriptions/event-subscription-configure-/choose-a-subscription-mode/send-notifications-to-developers-server) · [订阅云文档事件](https://open.feishu.cn/document/server-docs/docs/drive-v1/event/subscribe)。

## 首次启用

1. 打开面板，点「测试连接」，核对项目总表和场次表的字段列表与关联。
2. 点「首次同步预览」，核对发布日、场次、制作节点、拍摄地、人员和老刀出镜。每条尚未绑定的飞书记录可建立新项目、手动绑定一个已有项目，或排除。同名提示需要人工确认。
3. 选择同步范围。仅同步选定项目时，新增飞书记录可通过再次预览加入。同步全部时，已有排除继续生效，飞书后来新增的记录自动建立新项目，排期默认公开。确认绑定时会应用预览，已有项目沿用原有可见范围。
4. 查看同步结果，再启用自动同步。可随时停用自动同步，或用「立即同步」手动刷新已选范围。面板会显示最近一次结果和上次成功时间。

## 同步规则

- 导入节点按流程插入已有工序，顺序为探店清单、大纲、菜谱、脚本、试做、老刀出镜、拍摄、粗剪、文案、ACO、BCO、发布。出镜日期在编辑页为只读行，沿用现有日历标记。升级时会修复既有绑定的节点顺序。
- 飞书记录 ID 维持已有项目绑定。改名更新原项目。「所属项目」支持一个场次关联多个项目。拍摄区间优先读「拍摄场次」表：分段拍摄按场次 ID 单独保存，间隔日保持空白，一个项目可以有多段。项目还没有任何场次记录时，回退读取数据表「拍摄开始」「拍摄结束」（datetime 或 formula 均可）；有场次时忽略这两个字段，避免两个时间源重复生成拍摄节点。同步会清除旧版本生成的「做菜」「探点清单」节点。
- 有场次记录时，场次表是拍摄日期的唯一基线：主拍此前已确认完成或有 ST 改期时，同步后也以飞书场次日期为准。单条通用拍摄与主拍合并，具名场次及多组拍摄继续独立保存。老刀出镜只读「老刀出发到达时间」「老刀离开时间」；去程、回程、结束日期不再成为制作节点。若项目里还有场次表无法覆盖的手工拍摄节点，同步结果会列出名称，请在节点「更多 → 删除节点」核对处理。
- 日期使用 `Asia/Shanghai`。粗剪、文案、ACO、BCO 分别落到各自的节点。老刀出镜起止日期都填时按闭区间标记，仅填一端时标记当天。「后期」保留为飞书人员的独立职能。
- 首次绑定时保留 Pocket 手工填写的发布日期，直到飞书提供发布日期；之后发布日由飞书维护。同步失败时错误信息会带上飞书记录 ID。
- 飞书人员和人工项目班底、ST 通告名单在项目详情中分开显示。项目备注、完成与延期状态、人工班底、ST 通告和其独立拍摄节点继续由 Pocket 保存。
- 完整读到有效快照后才应用。飞书明确删除场次时移除对应节点，仍存在的场次如果被明确清空日期或取消项目关联，也会更新对应项目。飞书读取失败时保留上次成功数据。未读到已绑定的项目总表记录时保留该 Pocket 项目，并在结果中报告。
- 飞书新建项目的排期默认公开：场次使用通用「拍摄」名称，拍摄地和飞书人员仍不公开。每个项目都可在「项目设置 → 只读看板」改为仅工作台可见，改动后同步和保存都沿用新的可见范围。已有项目沿用原有可见范围，继续在匿名看板、公开日历和公开 API 提供排期。工作台备份包含项目的飞书记录绑定和人员资料。界面 JSON 恢复会关闭自动同步，恢复后需重新确认同步范围。迁移时备份整个持久化卷可保留同步范围与启停状态。

## 恢复旧版隐藏的公开排期

1. 备份整个持久化卷，从绑定前的公开项目清单或备份核对项目 ID。
2. 在升级时将确认过的 ID 以英文逗号分隔，设为 `POCKET_OS_FEISHU_RESTORE_PUBLIC_IDS`。启动时只恢复指定的已绑定旧项目，跳过延期和从飞书新建的项目。每个 ID 最多恢复一次。
3. 验证匿名看板后，在同步面板用「立即同步」刷新已选项目，清理旧版导入的重复拍摄和行程节点。

## 隔离验收

```sh
node --test tests/feishu-gantt-source.test.js tests/feishu-gantt-events.test.js tests/feishu-gantt-sync.test.js
```

测试使用临时 Pocket 数据目录和模拟飞书响应，生产配置还需验证应用的有效权限及回调订阅。
