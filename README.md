# 雪假公益托管服务台

本服务帮助区级值班人员、场馆和家庭办理雪假校内托管及公益冰雪体验。家庭能查排期、预约结果、候补原因和点数流水。场馆按已确认的名单登记到场与接走。区级人员维护适用政策、处理名额变化、结算并对账。

## 启动

运行环境为 Node.js 22.16 或更新的 22.x 版本。SQLite 由 Node 提供。使用已有依赖运行 `npm run build` 编译，`npm test` 执行集成测试，`npm run acceptance` 执行一段从报名到结算且中途重启的合成业务演练。

启动前设置 `CARE_DATABASE` 为本地 SQLite 文件路径，设置 `CARE_ACCOUNTS` 为仓库外的账号 JSON 文件路径。账号文件为数组，每项含 `token` 和 `principal`。令牌用随机 32 位以上字母、数字、下划线或连字符，调用时通过 `Authorization: Bearer <令牌>` 传递。身份对象含 `id`、`role`、`scope`。只在受控环境中分发令牌并限制账号文件的读取权限。

执行 `npm start`，默认监听 `127.0.0.1:8080`。可通过 `CARE_HOST` 和 `CARE_PORT` 改变监听位置。通过部署环境的 HTTPS 入口访问远程服务。

| 角色 | 范围 | 权限 |
| --- | --- | --- |
| `director` | `all` | 制订政策、办理各地区事项、读取审计和对账 |
| `desk` | 地区编号 | 办理本地区的档案、排期、结算和家庭事务 |
| `provider` | 服务点编号 | 起草本站场次，查名单并处理签到、离场 |
| `guardian` | 家庭编号 | 查看家庭材料，办理本人所监护家庭的预约 |

监护账号需与家庭档案的监护人编号匹配，场馆账号需与服务点档案的运营账号匹配。

## 业务规则

服务日以北京时间计算。排期的 `start` 和 `end` 是服务日内从午夜起的分钟。报名窗口和其余发生时间使用 Unix 纪元分钟。场次日期须落入所在地区的政策有效期。同站场次可以首尾相接，时间不得交叠。

报名半开区间为开始时刻至截止时刻。开放场次按提交顺序处理候补，当前因时间冲突、家庭当日上限、点数或席位暂不合格的来件保留原顺序。普通家庭在保护席释放时间之前使用普通席。受助家庭可以使用剩余的普通席与保护席。到释放时间后，剩余席位对符合条件的家庭开放。值班人员可主动刷新候补，确认或取消涉及既有承诺的操作会按相应规则触发递补。

托管不扣点，冰雪体验的点数在确认时冻结。候补不占席也不冻结点数。改约在同一次办理中核减旧承诺并尝试确认新场次，候补优先顺序仍然适用。目标无法确认时请保留原预约回执。撤场结束本场未完结的预约并释放已冻结点数，重新检查本区其他开放场次。

报名结束后，场馆在约定窗口登记签到并在接走时登记离场。区级人员可以在结算前依据现场记录补登。仍有学生未办离场时应先复核并完成现场记录。结算将已到场的冻结点数转为消费，未到场的预约释放点数。结算单保留完成时的统计口径。

## 办理接口

向 `POST /v1/commands` 发送 JSON 对象，包含唯一的办理单号 `id`、操作名称 `kind` 和参数对象 `data`。服务从账号取得经办身份并使用服务器当前分钟。成功的首次办理和同单重试均返回原办理回执。单号必须全局唯一，重试保留同一账号、操作和内容。发生参数或业务冲突时返回包含 `error` 与 `message` 的错误对象。并发争用后可用原单号重试。

| 操作 | 参数 |
| --- | --- |
| `register-policy` | `policyId, district, fromDay, toDay, familyLimit, creditLimit, releaseAhead, grace` |
| `register-site` | `siteId, district, name, provider, accessible` |
| `register-family` | `familyId, district, guardian, priority` |
| `register-child` | `childId, familyId, grade, support` |
| `intake-roster` | `district, families`。每户含 `profile`（`familyId, guardian, priority`）和 `children`（`childId, grade, support`）。整份办理成功才生效 |
| `suspend-child`、`release-roster-entry` | 停用传 `childId, reason`，恢复传 `childId` |
| `make-session` | `sessionId, siteId, policyId, mode, day, start, end, capacity, protectedSeats, minGrade, maxGrade, creditCost, bookingOpen, bookingClose` |
| `publish-session`、`close-session`、`settle` | `sessionId, revision` |
| `resize-session` | `sessionId, revision, capacity, protectedSeats` |
| `cancel-session` | `sessionId, revision, reason` |
| `request-booking` | `bookingId, sessionId, childId` |
| `cancel-booking` | `currentId, revision, reason` |
| `move-booking` | `currentId, revision, bookingId, sessionId`，后两项为新预约与目标场次 |
| `refresh-district` | `district` |
| `acknowledge` | `familyId, through`，标记截至该家庭指定通知序号的未读通知 |
| `arrive`、`depart` | `bookingId, revision` |
| `correct-visit` | `bookingId, revision, arrival, departure, reason`，仍未离场时传 `departure: null` |

地区和实体编号使用小写字母开头，可加数字、下划线与连字符。家庭类别为 `standard` 或 `assisted`，支持需求为 `general` 或 `assisted`，场次类型为 `care` 或 `ice`。并发办理时使用查询返回的最新 `revision`。报名、撤销、到离场和结算状态与对应的收据、点数和通知在同一笔 SQLite 事务提交。

## 查询

| 入口 | 内容 |
| --- | --- |
| `GET /health` | 服务探活 |
| `GET /v1/districts/{district}/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD` | 排期和当前余量 |
| `GET /v1/districts/{district}/dispatch?from=YYYY-MM-DD&to=YYYY-MM-DD` | 值班事项和候补阻塞原因，可传 `lookahead` 分钟 |
| `GET /v1/districts/{district}/report?from=YYYY-MM-DD&to=YYYY-MM-DD` | 按日汇总服务量和公益体验支出 |
| `GET /v1/families/{family}/profile` | 家庭和学生档案 |
| `GET /v1/families/{family}/statement` | 预约和账单，可查看点数冻结、释放及消费 |
| `GET /v1/families/{family}/notices?unread=true` | 家庭收件箱，可省略未读筛选 |
| `GET /v1/sessions/{session}/roster` | 工作人员现场名册 |
| `GET /v1/sessions/{session}/waitlist` | 区级候补办理台 |
| `GET /v1/sessions/{session}/settlement` | 结算单与明细 |
| `GET /v1/sites/{site}/workload?day=YYYY-MM-DD` | 场馆当日名额和接送工作量 |
| `GET /v1/sites/{site}/traffic?day=YYYY-MM-DD&hours=1` | 客流区间汇总，包括前日未离场的结转 |
| `GET /v1/journal?after=0&limit=50` | 主管查询审计回执，可按 `kind` 和 `scope` 筛选 |
| `GET /v1/reconciliation` | 主管复核席位、签到、点数、通知和结算之间的一致性 |

需要比较时间边界的查询以最近成功办理的业务时间为准。值班人员可通过刷新地区候补把空闲时段推进到当前业务时间。

`src/admissions` 管理申请条件、候补和点数，`src/attendance` 管理现场与结算，`src/operations` 提供档案、排期及值班数据，`src/transport` 负责 HTTP 边界，`src/foundation` 定义持久状态与事务合同。
