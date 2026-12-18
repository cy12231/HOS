# HOS 智慧医院综合管理系统技术设计文档

| 项目 | 内容 |
| --- | --- |
| 设计版本 | V1.2 · 2026-12-16 |
| 需求基线 | [HOS-PRD.md](./HOS-PRD.md) V1.2 |
| 项目根目录 | `E:\AIQuanZhan\HOS` |
| 适用对象 | 前端、后端、数据库、测试和部署人员 |
| 文档状态 | 患者端与收费员端已进入第四阶段联调。第 14 至 18 节定义身份、数据、接口、事务、升级与验收。 |

### 第四阶段实现对照

以下为当前接口，路径统一加 `/api/v1` 前缀。后文的目标模型仍用于差距核对。

- 患者端使用 `/patient/auth/:mode`、`/patient/state` 与 `/patient/:action`。收费端使用 `/cashier/windows` 和 `/cashier/:action`。写操作以 POST 提交，窗口动作重验任职、窗口和岗位权限。
- 建档、挂号、退号、报到、收款、申请及审核退费、确认日结使用 `Idempotency-Key`。复用 ClinicalReceipt，按主体、医院、窗口或科室、动作、提交标识生成摘要。参数经键排序后计算指纹。回执保存结果引用，原始患者资料与激活凭证不入回执。付款响应丢失时，同请求体和原标识 POST 到所属端的 `paymentResult` 查询已提交回执。没有回执返回 409，不触发补扣款。当前模拟收款为本地事务，尚无独立的外部支付尝试流水。
- 医生 GET `/outpatient/catalog` 获取可用价目，POST `/outpatient/consultations` 按就诊号查询。POST `/outpatient/actions/consultation` 提交 number、item（项目编码与价格版本以冒号分隔）、quantity。撤销用 `cancelConsultation`，提交 number、id、reason。诊疗项目记录在 consultation_charges，billing_orders.consultationId 唯一关联，lines 固化价格和版本。
- 迁移 006 补充诊疗出账、到期索引、billing_orders.verifiedReturn 模拟核验依据及 daily_closings.snapshot 日结快照。已执行项目按核验上限扣除待审核与已退数量。历史日结无快照时沿用原流水展示。迁移 007 扩展检查进度及模拟已取药状态约束。
- 定时任务每分钟扫描最多 100 条到期挂号，按患者开启可串行化事务复核。付款、报到仍即时检查期限。联调命令和模拟回执见 [运行说明](./README.md)。

## 1. 设计目标与边界

HOS 采用 TypeScript 单仓库、前后端分离和 NestJS 模块化单体。本版围绕四条流程组织代码与测试。

1. **人员授权**。超级管理员创建账号并分配角色和科室。科室主任维护本科室人员和排班，查看本科室患者与运营数据。授权变化后，旧页面发出的请求也必须重新通过校验。
2. **诊疗与护理**。医生在授权范围内接诊，维护病历、诊断、医嘱、检查检验申请与处方。护士查看护理所需信息，登记执行结果、护理记录和交接事项。通过就诊编号和医嘱编号可以追溯两端操作。
3. **就医服务**。患者可自助注册建档，也可凭激活凭证关联旧档案。线上与窗口共享门诊出诊、挂号、候诊、就诊、检查、处方和费用结果。
4. **收费与交班**。收费员按窗口办理挂号、收退款、模拟票据与个人日结。患者在线模拟缴费。两端使用同一账单和支付结果。

保留四种原职工角色，增加收费员。患者使用独立外部身份。首版不接入真实资金、正式电子票据、医保或生产短信服务。第 2 至 13 节描述系统总体设计，第 14 至 18 节列出本次增量。权限基线见 [需求文档第 4 节](./HOS-PRD.md)。

## 2. 总体架构

```mermaid
flowchart TD
    Client["浏览器"] --> Entry["HTTPS 同源入口"]
    Entry --> Web["Next.js 页面"]
    Entry --> API["NestJS API"]
    Web -->|服务端取数| API
    API --> DB[("PostgreSQL")]
    API --> Cache[("Redis")]
    API --> Files[("MinIO 私有存储")]
```

| 层次 | 技术选型 | 职责与边界 |
| --- | --- | --- |
| Web | Next.js、React、TypeScript | 路由、工作台、表单、科室切换、页面访问检查和错误反馈 |
| 组件与样式 | Radix UI、Tailwind CSS | 统一对话框、下拉选择、表格、输入校验、焦点与键盘交互 |
| API | NestJS、REST、OpenAPI | 身份认证、授权、业务校验、事务、响应字段裁剪与审计 |
| 关系数据 | PostgreSQL、Prisma ORM | 保存账号、授权、会话、业务数据和审计记录，使用迁移管理数据库结构 |
| 辅助存储 | Redis | 登录限速、短期非敏感字典缓存。授权结果以 PostgreSQL 当前记录为准 |
| 文件 | MinIO | 私有附件存储。附件启用时，先校验关联业务记录的访问权，再由 API 传输文件 |
| 运行环境 | Docker、Docker Compose | 隔离服务，统一开发环境、依赖启动和健康检查 |

浏览器通过同一域名访问页面和 `/api/v1`。Next.js 服务端取数也调用 NestJS，并传递当前会话和科室上下文。前端进程不持有数据库或对象存储凭据。医嘱、执行结果和成功审计在同一数据库事务内提交。

### 2.1 建议代码布局

| 路径 | 内容 |
| --- | --- |
| `apps/web/src/app` | 登录、工作台、管理、科室、诊疗和护理路由 |
| `apps/web/src/features` | 按业务组织表单、查询、动作和中文提示 |
| `apps/api/src/modules` | 各领域的控制器、应用服务、策略和数据访问代码 |
| `apps/api/src/common` | 请求上下文、认证守卫、权限守卫、异常映射和请求标识 |
| `packages/database/prisma` | Prisma 模型、SQL 迁移、固定角色和权限种子 |
| `packages/contracts` | OpenAPI 生成的客户端类型、错误码和权限标识 |
| `packages/ui` | 通用界面组件及中文交互规范 |
| `infra` | Compose 服务、反向代理和部署配置模板 |
| `tests/e2e` | 跨角色、跨科室和并发验收用例 |

## 3. 后端模块划分

控制器验证请求结构，应用服务协调授权、状态变化及事务，数据访问层接收服务端生成的访问范围。跨模块写入使用同一个 Prisma 事务客户端。禁止由浏览器分别提交业务变更和审计记录。

| 模块 | 领域职责 | 关键限制 | 需求 |
| --- | --- | --- | --- |
| `Auth`、`Access` | 登录退出、会话、当前科室、有效权限计算 | 受保护接口默认拒绝未声明权限的访问 | R-04、R-05 |
| `Users`、`Roles` | 账号启停、角色分配、角色授权、分工转交 | 固定角色集合及权限上限，转交前复核责任人、状态和接收人任职 | A-02、A-03、A-07 |
| `Organization`、`Settings` | 医院、科室、人员归属、系统参数 | 主任只维护授权科室内的医生和护士任职 | A-01、A-04、D-01、D-02 |
| `Schedules`、`Reports` | 排班、患者概览、业务进度、科室统计 | 保存排班时检查任职，统计与明细共用范围 | A-06、D-03 至 D-05 |
| `Patients`、`Encounters` | 患者查询、历史就诊、接诊与门诊记录 | 每条就诊记录单独授权 | M-01、M-02 |
| `PatientRegistry`、`PatientAuth` | 建档查重、激活、登录、安全设置 | 同院证件唯一、唯一绑定、独立会话 | C-01 至 C-03、P-01、P-02 |
| `PatientSelf`、`Publications` | 首页、本人就诊、报告、处方、健康和消息 | 发布版本及本人范围 | P-03、P-04、P-07、P-08、P-10、M-08 |
| `Outpatient`、`Queue` | 出诊、挂号、报到、叫号、接诊结束 | 同一时段共享容量和队列 | D-06、M-07、P-05、P-06、C-05 |
| `Cashier`、`Billing`、`Settlement` | 窗口、价格、账单、收退费、凭证、统计及交班 | 来源唯一、逐动作授权、未决保护、账期锁 | A-08、C-04、C-06 至 C-11、P-09 |
| `Records`、`Diagnoses` | 病历版本、诊断记录 | 编辑时验证责任关系及版本 | M-03 |
| `Orders` | 医生开具与变更医嘱，护士登记执行结果 | 分开授权、分表存储，统一处理状态冲突 | M-04、N-04 |
| `ExaminationRequests`、`Prescriptions` | 检查检验申请、处方开具和查询 | 从就诊记录取得患者、科室和责任医生 | M-05、M-06 |
| `Nursing` | 患者状态、护理措施、生命体征、任务与交接班 | 校验护理分工、责任人和交接对象 | N-01 至 N-03、N-05 |
| `Audit`、`Operations` | 操作留痕、授权变更历史、系统运行监控 | 全局日志仅返回必要摘要 | A-05、R-06 |

## 4. 身份、角色与数据授权

### 4.1 固定角色和权限上限

| 角色标识 | 中文名称 | 允许配置的典型权限 | 必须拒绝的操作举例 |
| --- | --- | --- | --- |
| `SUPER_ADMIN` | 超级管理员 | `user.manage`、`role.grant`、`audit.read` | 凭管理身份读取病历正文 |
| `DEPARTMENT_DIRECTOR` | 科室主任 | `staff.manage`、`schedule.write`、`report.read` | 修改其他科室人员或授予全局权限 |
| `DOCTOR` | 医生 | `encounter.start`、`record.write`、`order.issue`、`prescription.issue` | 以护士身份登记执行结果 |
| `NURSE` | 护士 | `nursing.write`、`order.pending.read`、`order.execute` | 修改医嘱原文、录入诊断或开具处方 |
| `CASHIER` | 收费员 | `registry.lookup`、`registry.create`、`registry.issue`、挂号、收费、退费、打印与日结 | 全院财务、临床正文、改价和删除流水 |
| `PATIENT`（外部身份） | 患者 | 本人预约、查询、缴费、健康记录和个人设置 | 查看他人资料、职工接口或修改医疗记录 |

- 数据库 `RoleCode` 和角色表只维护五个固定职工编码。中文名称与编码一一对应，应用账号只读。启动校验五个编码、名称及策略。患者身份仅用于患者会话和前端工作区判别。
- 继续使用单角色、静态权限上限及版本化拒绝策略。收费员叠加窗口动作范围，患者单独按绑定与业务状态授权。
- 菜单、页面、按钮、API 和数据权限分别登记。医嘱菜单、待执行列表页、执行按钮、执行接口和护理范围检查均指向同一业务动作。配置界面提示依赖缺失，后端仍逐项核对接口权限和数据范围。

### 4.2 职工会话与科室切换

登录成功后生成随机会话凭据，浏览器只持有设为 `Secure`、`HttpOnly`、`SameSite=Lax` 的同源 Cookie。服务端保存凭据摘要、用户、当前角色、当前科室、上下文版本、到期与撤销时间。写请求检查来源与绑定会话的 CSRF 令牌。当前沿用 scrypt 加盐哈希，后续迁移至 Argon2id 时单独安排兼容升级。

1. `GET /me` 返回当前用户、可选科室、当前科室、上下文版本及前端展示所需权限。没有可用科室时，禁止开展科室业务。
2. 切换时前端先阻止旧表单提交，并提示处理未保存内容。提交目标科室和旧版本，服务端检查用户任职后以条件更新切换会话，将版本加一。
3. 科室业务请求携带 `X-Context-Version`。服务端从会话取得实际科室，拒绝版本过期的请求。全局管理操作走独立的全局权限检查，不能借空科室访问所有患者。
4. 切换成功后清空旧患者详情、选中项和查询缓存，取消旧请求。每个响应更新界面前再次比较发起时的上下文版本。其他标签页收到变更通知时重新加载身份信息。
5. 每个请求核对账号、会话、当前角色权限，职工按角色核对任职，患者核对本人绑定。停用账号时同步撤销全部会话。撤销权限后，即便浏览器保留旧按钮，后端也拒绝相应操作。

### 4.3 数据范围与角色投影

`AccessGuard` 校验接口权限，业务策略根据当前科室、业务动作和有效分工生成数据库过滤条件。读取详情必须把目标编号与授权条件放入同一条查询。列表、搜索、计数和统计复用相同条件，并在数据库过滤后分页。

| 访问场景 | 服务端过滤条件 | 返回内容 |
| --- | --- | --- |
| 主任查看科室患者 | 授权科室内存在符合查询条件的业务记录 | 监管所需的患者摘要、接诊和护理进度 |
| 医生查询就诊历史 | 当前科室匹配，且该次就诊满足责任医生或有效诊疗授权条件 | 获授权的就诊及对应病历字段 |
| 护士查看待执行事项 | 当前科室匹配、存在有效护理分工、医嘱处于可执行状态 | 核对患者和执行所需的字段 |
| 收费员窗口查询 | 有效窗口所属医院、完整患者号或规范化证件摘要 | 仅脱敏核对信息，不返回就诊及临床记录 |
| 收费员办理与统计 | 同院、授权窗口、动作、本人经办或已核验单笔业务 | 费用摘要、授权任务或本人统计，不含临床正文 |
| 患者查询本人 | 本院有效账号绑定的唯一患者标识及资源状态 | 本人资料、公开出诊、本人业务及有效发布版本 |
| 管理员追溯操作 | 拥有全局日志查询权限，按时间、操作者和目标检索 | 操作摘要及关联编号，不返回病历正文 |

例如，患者 P 在甲科有就诊 E1，在乙科有就诊 E2。甲科医生已获 E1 授权时，患者历史接口只返回 E1，总数为 1。直接访问 E2 或其附件时，接口返回与记录不存在相同的结果，并在内部审计中记录拒绝原因。

## 5. PostgreSQL 数据模型

新增实体默认采用 UUID 主键，业务时间使用 `timestamptz`，按上海时间显示。可变业务记录使用递增的 `version` 做并发校验。业务实体引用人员和组织标识，停用人员或科室时保留历史关联。

### 5.1 权限核心表的逻辑设计

本版复用现有单角色结构，避免同时维护两套授权关系。

| 表 | 职责与约束 |
| --- | --- |
| `users`、`roles` | `users.login` 工号唯一，`users.role` 指向固定职工角色。职工停用保留历史责任关联 |
| `role_policies` | 每角色一行，保存 `denied` 和 `version`，只可在权限上限内配置 |
| `departments`、`user_departments` | 科室归属医院，任职按用户和科室组合唯一，校验 `active` 和版本 |
| `sessions` | 职工上下文及版本，收费员关联窗口。患者会话见第 14.2 节 |

### 5.2 核心业务关系

```mermaid
erDiagram
    OUTPATIENT_SLOTS ||--o{ REGISTRATIONS : "分配号源"
    PATIENTS ||--o| PATIENT_ACCOUNTS : "自愿绑定"
    PATIENTS ||--o| PATIENT_ACTIVATIONS : "当前凭证"
    PATIENTS ||--o{ ENCOUNTERS : "历次就诊"
    PATIENTS ||--o{ REGISTRATIONS : "挂号"
    REGISTRATIONS o|--o| ENCOUNTERS : "报到"
    ENCOUNTERS ||--o{ RECORD_VERSIONS : "病历版本"
    ENCOUNTERS ||--o{ CLINICAL_ENTRIES : "诊疗与护理"
    CLINICAL_ENTRIES ||--o{ PRESCRIPTION_ITEMS : "药品明细"
```

| 数据范围 | 表与关键字段 | 一致性要求 |
| --- | --- | --- |
| 患者和接诊 | `patients`、`encounters` | 院内患者号唯一，旧就诊直接分配，新增挂号报到后关联 |
| 门诊与病历 | `encounters.recordVersion`、`record_versions` | 就诊和版本组合唯一，发布版本与提交版本分离 |
| 医嘱 | `clinical_entries`、`order_executions` | 按医嘱唯一登记，原文和执行结果分开 |
| 申请与处方 | `clinical_entries`、`prescription_items` | 按条目类型校验来源，处方和明细原子写入 |
| 护理 | `care_assignments`、`clinical_entries` | 按分工和条目类型保存任务、记录、状态、体征及交接 |
| 审计与重试 | `audit_logs`、`clinical_receipts` | 临床写入与成功审计同事务，两端新增回执见第 15 节 |

患者与科室归属优先通过就诊外键取得。确需在子表冗余科室编号时，用复合外键约束其与就诊一致。禁止按客户端提交的患者、科室和就诊编号任意拼接关联。

### 5.3 查询与索引

- 就诊列表使用 `(department_id, started_at, id)`，患者历史使用 `(patient_id, department_id, started_at, id)`。时间相同时按主键稳定排序。
- 待处理护理任务使用 `(assignee_id, status, created_at)`，医嘱使用 `(encounter_id, status, created_at)`，索引需结合实际查询计划复核。
- 审计追溯使用 `(target_type, target_id, occurred_at)` 和 `(actor_id, occurred_at)`。医嘱执行事件额外保存原医嘱编号，支持一次查询串联开具与执行。
- 统计与列表要求同一时点一致时，在同一只读快照内查询。严格区分患者去重人数与就诊次数，页面标明统计口径。

## 6. API 契约

### 6.1 通用约定

- 路由统一以 `/api/v1` 开头，使用 JSON。时间携带时区偏移，服务端为每次请求生成或校验 `requestId`。
- 查询参数通过白名单验证。分页使用 `page`、`pageSize`，列表返回 `items`、`total`、`page`、`pageSize`。总数按可见范围计算。
- 请求 DTO 只接收允许该动作写入的字段。操作者、实际角色、科室及审计时间由服务端取得。未知字段返回校验错误。
- 创建就诊、开具医嘱、登记执行等操作要求 `Idempotency-Key`。编辑现有记录提交 `expectedVersion`。上下文版本与业务记录版本独立校验。
- 服务端生成 OpenAPI 描述，前端据此生成请求类型。控制器只返回显式声明的响应字段。

### 6.2 主要接口

下表省略版本前缀。花括号内是路径参数，同一行列出的动作分别执行权限校验。

| 方法与路径 | 用途 | 关键校验 |
| --- | --- | --- |
| `POST /auth/login`、`POST /auth/logout` | 登录、退出 | 登录限速、账号状态、凭据验证、会话撤销 |
| `GET /me`、`PUT /me/department` | 加载权限、切换科室 | 目标任职有效，旧上下文版本匹配 |
| `POST /users`、`PATCH /users/{id}` | 创建、修改或停用账号 | 全局账号管理权限，角色编码有效 |
| `PUT /users/{id}/password` | 用工号定位账号，提交新密码和 `expectedVersion` | 仅限具有用户管理权限的超级管理员。事务内更新密码哈希和账号版本、撤销目标账号全部会话并记录审计。响应与日志均不含密码或哈希 |
| `GET /users/{id}/assignments` | 按工号读取分科室待办、历史数量、今日及以后排班数量和接收人 | 仅授予用户管理权限的超级管理员可用。返回待办标识与就诊时间，不返回患者资料或病历正文 |
| `POST /users/{id}/assignments/{dept}/transfer` | 提交分工类型 `kind`（`visit` 或 `care`）、选中标识 `keys`、接收人工号 `recipient` 和账号版本 `expectedVersion` | 仅用户管理权限可用。事务内校验原归属、状态、同科任职和岗位，整批转交并记录审计。候诊更改负责医生，未完成护理停用原分工并为接收人建立或恢复未完成分工 |
| `GET /roles`、`PUT /roles/{code}/permissions` | 查看角色、调整授权 | 固定角色、权限上限、变更审计 |
| `PUT /users/{id}/departments` | 维护用户科室和业务范围 | 全局管理权限，校验所有科室与授权范围 |
| `PATCH /hospitals/{id}`、`PATCH /departments/{id}`、`PUT /settings/{key}` | 管理医院、科室及系统参数 | 对应管理权限，变更前后摘要 |
| `GET /departments/{id}/staff`、`PUT /departments/{id}/staff/{userId}` | 查看和维护科室人员 | 主任仅能维护本科室医生和护士的任职 |
| `GET /schedules`、`POST /schedules`、`PATCH /schedules/{id}`、`DELETE /schedules/{id}` | 科室主任查看、新增、调整和移除排班 | 仅限当前任职科室，人员在排班时段内属于本科室 |
| `GET`、`POST /departments/{dept}/schedules`，`PATCH`、`DELETE /departments/{dept}/schedules/{id}` | 超级管理员按科室管理排班，查询可用 `range=upcoming` 获取今天及以后的记录 | 按目标科室校验人员、班次和版本并记录审计，不改变会话科室。已停用科室只读 |
| `GET /reports/department`、`GET /patients` | 科室统计、按角色查询患者 | 限定可见范围与返回字段 |
| `POST /patient-registry`、`GET /patient-self/profile` 等 | 院内建档、患者服务与窗口办理 | 见第 14.4 节及第 16 节 |
| `GET /patients/{id}/encounters`、`POST /encounters/{id}/start` | 查询历史、开始接诊 | 每条历史就诊独立授权。接诊复用候诊号，原子更新接诊状态和接诊时间 |
| `GET`、`POST /encounters/{id}/records` | 查询病历版本，保存或提交门诊记录、诊断及修改原因 | 仅责任医生，更新时核对版本，已提交版本不可覆盖 |
| `GET /clinical/{resource}` | 按姓名、就诊号、内容、日期、状态分页查询医疗记录 | 对应菜单、当前科室及本人分工，任务另校验责任人 |
| `POST /encounters/{id}/orders`、`PATCH /orders/{id}` | 开具或停止医嘱 | 仅可停止待执行项，保留原因和原文 |
| `POST /encounters/{id}/exam-requests`、`POST /encounters/{id}/prescriptions` | 检查检验申请、处方开具 | 责任医生与就诊关系有效 |
| `PATCH /exam-requests/{id}`、`PATCH /prescriptions/{id}` | 撤销申请或作废处方 | 开具人、当前状态和版本校验 |
| `GET /orders/pending`、`POST /orders/{id}/executions` | 护士查询待执行项、登记结果 | 护理分工、执行单元、就诊号、医嘱状态和幂等校验 |
| `POST /encounters/{id}/{resource}` | 护理记录、体征、状态和护理异常分别用 `nursing-records`、`vital-signs`、`status-events`、`incidents` | 护理范围、时间和数值格式 |
| `POST /encounters/{id}/nursing-tasks`、`PATCH /nursing-tasks/{id}`、`POST /encounters/{id}/handovers` | 管理护理任务与交接 | 任务归属、责任人、接班人及未完成事项 |
| `GET /audit-logs`、`GET /operations/health` | 查询审计与运行状态 | 管理权限，输出脱敏摘要 |

### 6.3 医嘱执行示例

第四阶段每次医疗写入需带上 `Idempotency-Key`，重试时保持相同的请求方法、路径、正文和提交标识。护士提交 `POST /api/v1/orders/{id}/executions`。以下为模拟数据，单次执行的 `executionUnitId` 取待执行列表中的医嘱 `id`，`expectedVersion` 对应护士最后看到的医嘱版本。

```json
{
  "executionUnitId": "0b49585e-b710-4302-ab52-c6ec6c793341",
  "expectedVersion": 3,
  "performedAt": "2026-12-14T14:20:00+08:00",
  "encounter": "260001",
  "result": "模拟执行结果",
  "exception": ""
}
```

首次成功返回 HTTP 201、医嘱编号、状态和最新版本。若提交前医嘱已失效，返回 HTTP 409，界面提示刷新后重新核对。

```json
{
  "code": "CONFLICT",
  "message": "医嘱状态已变更，请刷新后重新核对",
  "requestId": "req-demo-001"
}
```

| HTTP 状态 | 典型错误码 | 客户端行为 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | 在对应字段显示中文校验原因 |
| 401 | `SESSION_INVALID` | 清空身份及业务缓存，返回登录页 |
| 403 | `ACTION_FORBIDDEN` | 提示权限不足，刷新授权信息 |
| 404 | `RESOURCE_NOT_FOUND` | 对不存在和不可见的具体记录显示相同提示 |
| 409 | `CONFLICT` | 区分上下文变化和记录冲突，重新读取，禁止静默覆盖 |
| 429 | `RATE_LIMITED` | 提示稍后重试 |
| 503 | `SERVICE_UNAVAILABLE` | 保留请求标识，恢复后按原幂等键核实写入结果 |

## 7. 事务、并发与失败处理

### 7.1 接诊与病历修改

院内建档只生成患者主档。当前项目使用已分配的候诊就诊记录，开始接诊时在事务内按就诊编号、当前科室、责任医生和未接诊状态条件更新 `seen` 与 `acceptedAt`。同一候诊记录只能接诊一次。新增挂号报到生成候诊。接诊时同步挂号和队列，结束就诊另记时间，见第 17.2 节。

保存病历时以记录编号和旧版本号进行条件更新。匹配后追加内容版本并写审计。若另一名获授权人员已保存新版，返回版本冲突，提示重新读取后核对修改。版本表保存正文，审计表保存版本编号和变更摘要。

### 7.2 护士执行与医生变更并发

```mermaid
sequenceDiagram
    participant N as 护士工作台
    participant A as NestJS 服务
    participant P as PostgreSQL
    N->>A: 提交医嘱编号、执行单元、版本和幂等键
    A->>P: 开启事务并复核有效授权
    A->>P: 校验幂等键并锁定目标医嘱
    alt 相同请求已成功且仍有权查看结果
        P-->>A: 返回已保存的执行编号
        A-->>N: 返回原结果
    else 医嘱失效或版本不符
        A->>P: 回滚业务事务并另记失败审计
        A-->>N: 提示重新核对
    else 允许执行
        A->>P: 保存执行记录、状态、幂等结果和审计
        P-->>A: 提交成功
        A-->>N: 返回执行编号和新版本
    end
```

- 医生变更和护士执行按相同顺序锁定同一条医嘱，取得锁后重新读取状态。若变更先提交，旧版本执行失败。若执行先提交，后续变更必须保留该执行事实。
- 事务内对会话、账号及相关授权记录取得共享行锁，权限变更走对应记录的写锁。多行按固定顺序获取。撤权先提交时后续写入失败，已先取得授权锁的写操作完成后撤权才能提交。
- 同一幂等键保存动作、目标和规范化请求摘要。相同键携带不同数据时返回 409。并发插入相同键时通过唯一约束协调，等待已有事务完成后读取结果。重放前重新校验当前访问资格。
- 不同幂等键同时提交同一执行单元时，由成功执行唯一约束兜底。暂按单次执行模型生成一个执行单元，异常登记不自动计为成功。多次执行规则见第 12 节。
- 事务内避免网络调用。数据库死锁或可重试的序列化冲突仅对整个幂等事务做有限次重试。状态冲突、授权失败和参数错误直接返回。

### 7.3 审计可靠性

成功写入与成功审计同事务提交，任一失败则全部回滚。医疗数据读取在返回前写入访问审计。被拒请求和回滚后的失败事件使用独立事务落库，避免随业务事务丢失。审计存储不可用时阻止受保护数据输出，触发告警，并向独立运行日志记录最少量的故障信息。

审计字段包括 `request_id`、操作者、当时角色、科室、操作、对象类型与编号、关联医嘱编号、时间、结果、原因码及必要的变更摘要。运行账号对审计表仅获得追加和受控查询所需权限。禁止记录密码、会话凭据、完整请求体或医疗正文。

## 8. 前端技术设计

| 页面组 | 主要页面 | 展示规则 |
| --- | --- | --- |
| 公共 | 登录、工作台、科室切换、无权访问 | 以当前身份与权限生成导航，切换时重置业务状态 |
| 系统管理 | 医院、科室、科室排班、账号、授权、参数、审计、运行监控 | 五个职工角色固定展示。管理员从科室列表或编辑弹窗进入排班时，自动选中对应科室 |
| 科室管理 | 人员、排班、科室患者、业务进度、运营统计 | 当前科室持续可见，统计与明细带相同筛选条件 |
| 医生工作台 | 接诊、历史就诊、病历、诊断、医嘱、申请、处方 | 持续显示当前患者和就诊标识，切换前处理未提交内容 |
| 收费员工作台 | 患者、挂号、收费、记录、退费、票据、日结和设置 | 仅按本人、授权窗口和业务核验展现。全部导航见第 16.5 节 |
| 患者工作台 | 就医、预约、挂号、就诊、报告、处方、缴费、健康和设置 | 仅限本人，不显示职工菜单或科室切换 |
| 护士工作台 | 待执行医嘱、护理任务、体征、患者状态、护理记录、交接班 | 医嘱正文只读，执行登记与护理编辑分别授权 |

- 服务端页面加载时校验页面权限。前端按权限标识生成菜单与按钮。用户直接访问地址时也进行校验，受保护取数统一通过 API。
- 查询缓存键至少包含用户、角色、科室、上下文版本、资源与筛选条件。敏感响应采用 `Cache-Control: private, no-store`，禁止把病历正文写入浏览器持久化存储或共享页面缓存。
- 记录表单区分加载中、无数据、无权访问、提交中、失败和版本冲突。重复点击时复用当前提交的幂等键，用户修改内容后创建新键。
- 前端维护简体中文状态字典及错误码映射。未知错误显示“操作失败，请稍后重试”及请求编号。界面禁止直接显示内部枚举、SQL、堆栈或原始异常文本。

## 9. 部署、监控与恢复

### 9.1 服务与配置

Compose 规划 `gateway`、`web`、`api`、`postgres`、`redis`、`minio` 服务。数据库、缓存与对象存储位于内部网络。对外入口负责 HTTPS 与路由转发。开发、测试和生产使用独立凭据、数据卷与存储桶，测试使用模拟患者。

| 配置类别 | 变量示例 | 管理要求 |
| --- | --- | --- |
| 数据库 | `DATABASE_URL`、`MIGRATION_DATABASE_URL` | 应用与迁移账号分离，只有迁移任务获得结构变更权限 |
| 会话与入口 | `APP_ORIGIN`、`SESSION_TTL_SECONDS` | 启动时校验站点来源和会话期限 |
| 辅助服务 | `REDIS_URL`、`MINIO_ENDPOINT`、`MINIO_BUCKET` | 使用服务端私有配置，访问密钥单独注入 |
| 业务与日志 | `HOSPITAL_TIMEZONE`、`LOG_LEVEL` | 医院时区显式配置，运行日志按字段脱敏 |

### 9.2 发布顺序

1. 锁定依赖和镜像版本，执行类型检查、单元测试、数据库迁移测试及前后端构建。
2. 在独立环境验证空库初始化和旧库升级。正式迁移前建立可恢复备份，优先使用向后兼容的增量结构变更。
3. 单独运行 `prisma migrate deploy`，再执行幂等种子任务，核对五个职工角色与权限上限。重复发布不得覆盖管理员已收紧的授权。
4. 启动 API，检查数据库连接、迁移状态及固定角色。通过就绪检查后启动 Web 和入口，验证登录、切科、跨科室拒绝及审计查询。
5. 发布失败时先停止新版本接收流量。结构兼容时回退应用镜像。涉及数据转换时按已验证的恢复方案处理，核对发布期间的新增记录。

### 9.3 运行与故障处理

- 内部探针分别检查进程存活和服务就绪，只返回必要状态。管理员监控页显示请求耗时、错误率、数据库连接池、授权拒绝量、审计失败和依赖状态。
- PostgreSQL 不可用时停止受保护读写。Redis 故障时字典查询回源，登录限速采用保守降级。MinIO 故障时暂停附件操作并明确提示，禁止标记未完成上传为成功。
- 对数据库、审计和私有文件建立备份清单，在隔离环境演练恢复。核对角色集合、授权关系、医嘱与执行数量、审计关联及附件可读取性。记录实际恢复耗时和可恢复时间点。

## 10. 测试与需求追踪

使用甲科、乙科、六种业务身份账号、双科室医生、单科室医生及跨科室就诊的模拟患者。数据库约束、行锁、事务回滚使用真实 PostgreSQL 测试实例验证。浏览器端使用 Playwright，API 集成测试使用 NestJS 测试模块和 Supertest。

| PRD 编号 | 测试层 | 关键断言 |
| --- | --- | --- |
| AC-01 | 迁移、API、界面 | 初始化仅五种职工角色，患者使用独立账号，非法职工角色写入失败 |
| AC-02 | API、审计 | 管理员能配置账号，读取病历正文被拒绝，日志未泄露正文 |
| AC-03 | API、数据库 | 甲科主任修改乙科任职或排班失败，乙科原数据一致 |
| AC-04 | 查询集成 | 甲科主任的可见明细、分页总数、按定义计算的统计值一致 |
| AC-05 | 浏览器、多标签页 | 切换到乙科后，甲科迟到响应与旧表单无法覆盖乙科页面或提交写入 |
| AC-06 | API | 患者有两科就诊时，甲科医生只获得甲科授权记录，直接请求乙科详情失败 |
| AC-07 | 业务集成 | 从接诊到开具申请和处方，各记录的患者、科室、医生及就诊关系一致 |
| AC-08 | 浏览器、数据库 | 护理状态、体征单位、任务责任人和交接事项可按患者及时间追溯 |
| AC-09 | 授权、事务 | 护士可提交执行结果，修改原医嘱、诊断和处方均被拒绝 |
| AC-10 | 并发集成 | 医嘱先失效时旧提交失败。并发双击及超时重试仅形成一次有效执行 |
| AC-11 | 浏览器、API | 关闭权限后菜单、页面、按钮和直接接口调用均符合限制 |
| AC-12 | 会话、事务 | 撤销科室授权或停用账号后，旧会话后续请求失败。验证撤权与写入的先后顺序 |
| AC-13 | 审计集成 | 原医嘱编号关联开具和执行事件，模拟事务失败后仍可查拒绝原因，运行账号无法改删审计 |
| AC-14 | 浏览器 | 六种业务身份的菜单、状态、表单校验、失败提示与弹窗均为简体中文 |

AC-15 至 AC-44 对应的数据库、接口和页面测试见第 18.3 节。

## 11. 开发交付顺序

下表保留项目总体六阶段划分。新增两端的具体开发顺序见第 18.2 节。

| 阶段 | 实现范围 | 完成条件 |
| --- | --- | --- |
| 一 | 单仓库、开发环境、迁移和角色种子 | 空库可启动，重复初始化通过 AC-01 的数据库检查 |
| 二 | 青绿色前端界面、通用组件与六种身份工作台 | 简体中文页面可通过模拟数据交互 |
| 三 | 会话与权限、组织人员、排班、患者档案、文件与基础审计 | 验证六种身份授权、科室隔离与基础业务联调 |
| 四 | 医生接诊与病历、医嘱、检查检验、处方、护理任务与记录、医嘱执行和交班 | 验证版本、并发、重放、事务、逐次授权及审计 |
| 五 | 缓存、统计、可视化、脱敏、监控、安全和性能优化 | 完成统计一致性、敏感数据保护和性能验证 |
| 六 | 联调、运行监控、备份恢复和发布 | 完成 44 项验收、中文界面核查、升级与恢复演练 |

第四阶段落库采用 `encounters` 保存接诊状态和病历版本号，`record_versions` 追加门诊记录与诊断，`clinical_entries` 按类型保存医嘱、申请、处方、护理任务、体征、状态、护理记录、异常及交接。`prescription_items` 保存药品明细，`order_executions` 以医嘱标识保证单次执行，`clinical_receipts` 保存幂等摘要与最小回执。护理交接和未完成任务转移在同一事务中完成。

## 12. 待确认事项及暂定方案

下表用于开发和测试环境。业务方确认后再将相关规则写入正式配置和验收用例。

| PRD 待确认事项 | 暂定实现 | 确认后影响 |
| --- | --- | --- |
| 窗口建档与患者账号 | 窗口建档由获授权的收费员办理，自助注册独立建档。建档独立于就诊及收费 | 若放开其他岗位、无证建档或代理办理，需先补充授权、证件核验及审计场景 |
| 同一账号兼任职责 | 单账号单角色，允许关联多个科室。各科室分别保存业务范围 | 若支持兼任，改用用户、角色、科室联合授权，切换时显式选择当前身份，禁止跨科室合并权限 |
| 医疗数据可见范围 | 新增就诊通过报到取得责任医生，保留原护理分工。医生依据分配或责任就诊访问，护士依据有效护理分工访问 | 需确定会诊、转科及历史记录授权规则，再补充分配接口与测试 |
| 医疗文书 | 实现版本留痕和并发保护，签署、撤销、更正审批及归档规则待定 | 确认各类文书状态、签署主体与允许操作后完善状态转换 |
| 医嘱执行 | 以单次执行验证事务与幂等，单条医嘱对应一个执行单元。多次、部分执行和复核流程待定 | 确认后扩展执行单元、复核记录及异常处理规则 |
| 审计管理 | 仅追加、受控查询、最少字段展示，暂不启用自动清理 | 确定保存期限、归档方式、脱敏字段以及备份恢复目标 |

## 13. 技术参考

- 授权与会话设计参考 [NestJS 授权机制](https://docs.nestjs.com/security/authorization)、[OWASP 授权指南](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) 和 [OWASP 会话管理指南](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。
- 凭据与日志处理参考 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 和 [OWASP 日志指南](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)。
- 数据完整性与并发控制参考 [PostgreSQL 约束](https://www.postgresql.org/docs/current/ddl-constraints.html)、[PostgreSQL 显式锁](https://www.postgresql.org/docs/current/explicit-locking.html) 和 [Prisma 事务](https://www.prisma.io/docs/orm/prisma-client/queries/transactions)。

## 14. V1.2 身份、窗口与院内建档

本节至第 18 节是 [需求文档](./HOS-PRD.md) 第 3.5 至 3.7 节和第 6.3 至 6.12 节的目标设计。当前代码基线为原四种职工角色及第四阶段诊疗模型。V1.1 的两端方案尚未落库，不假定已有患者登录账号或收费数据。以下名称为拟议契约，不能据此认定接口、迁移、测试已经完成。

### 14.1 当前实现与变更范围

当前 `GET /api/v1/patients` 从 `encounters` 分页，返回行的 `id` 是就诊号，`patientNo` 才是患者号。新建档案可以没有任何就诊。保留该接口及原有统计口径，新增独立的窗口查档和患者本人接口。严禁为使新患者出现在旧列表中插入虚假就诊。

| 现有位置 | 需要调整的内容 |
| --- | --- |
| `packages/database/prisma/schema.prisma`、迁移目录 | 扩展 `RoleCode`、`Patient`，新增绑定、凭证与回执，保留所有旧主外键 |
| `apps/api/src/modules/operations/fixtures.ts`、`scripts/seed.ts` | 空库初始化五种职工角色和策略。已有医院会跳过初始种子，升级须由增量迁移补齐收费员及其策略，不更改既有员工密码 |
| `packages/database/verify.mjs`、`apps/api/src/modules/health/health.ts` | 角色、策略校验同步由四改五，核对编码与名称集合、策略完整性及运行账号只读限制。监控和测试同步更新 |
| `access.ts`、`organization.ts`、`queries.ts`、`controller.ts` | 扩展角色目录、登录和投影。分离职工管理、窗口办理、患者自助。原临床查询仅允许主任、医生、护士进入 |
| `apps/web/src/features/model.ts`、`admin.tsx`、`apps/web/src/app/page.tsx` | 扩展角色联合类型、菜单、图标、页面映射与登录标签。职工角色下拉仅列五种职工身份，角色权限页同样只列五种。新增收费员和患者页面 |
| `scripts/phase3.test.ts`、`scripts/phase4.test.ts`、`scripts/workspace.test.ts` | 更新固定角色断言，复测原授权及断连恢复。新增院内建档、患者激活、隐私隔离及并发集成测试 |

### 14.2 数据模型与约束

沿用现有列名。PostgreSQL 日期使用 `date`，时间用 `timestamptz(3)`。新增外键默认限制删除，避免删除账号时带走历史业务数据。

| 对象 | 新增字段或调整 | 数据约束与兼容策略 |
| --- | --- | --- |
| `RoleCode`、`roles`、`role_policies` | 只增加 `CASHIER`／收费员 | 扩展 `roles_fixed_identity`，新增一条策略，保留四种原职工角色和既有拒绝项 |
| `users`、`user_departments`、`sessions` | 复用工号及有效任职，职工会话新增可空窗口外键 | 沿用 4 至 10 位数字工号，患者禁止进入职工表 |
| `patients` 基础列 | 保留 `id, hospitalId, number, name, sex, age`，新增 `birthDate DateTime? @db.Date`、`version Int @default(1)` | 继续使用 `UNIQUE(hospitalId, number)`。新号用安全随机数生成 P 加 10 位数字，院内碰撞重试，禁止用总行数发号。保留旧 P1001 等号码 |
| `patients` 身份与联系 | 新增可空 `documentType, documentCipher, documentHash, phoneCipher, keyVersion`，密文和摘要为二进制 | `UNIQUE(hospitalId, documentType, documentHash)`，旧档允许空值。姓名、电话不唯一。建立 `(hospitalId, name, sex, birthDate)` 索引用于同名提醒 |
| `patients` 建档来源 | 新增 `source`、可空 `createdById → users.id`、`createdDepartmentId → departments.id`、`createdWindowId → cashier_windows.id`、`createdAt`、`reviewReason` | 旧档标 `LEGACY`，未知来源信息留空。新档标 `COUNTER`，数据库检查出生日期、证件三项、密钥版本、创建人、窗口和时间均非空。写入时核对窗口所属医院 |
| 新表 `patient_accounts` | `id, hospitalId, patientId UNIQUE, mobileHash, mobileCipher, keyVersion, passwordHash, active, boundAt, version` | 院内登录手机号摘要唯一，复合外键保证账号与档案同院。停用保留绑定，无职工外键。联系方式与登录手机分开 |
| 新表 `patient_sessions` | `tokenDigest PK, accountId, version, csrfDigest, expiresAt, revokedAt` | 按账号和到期时间索引。与职工会话分开存储，撤销即时生效 |
| 新表 `patient_challenges` | `id, hospitalId, purpose, mobileHash, accountId?, codeDigest, expiresAt, attempts, usedAt` | 注册、重置、换旧号、换新号分别校验用途。验证码摘要使用独立密钥，次数和消费原子更新 |
| 新表 `cashier_windows` | `id, departmentId, code, name, active, version` | 科室内窗口编码唯一，由科室确定医院。停用前处理未决交易及交班 |
| 新表 `cashier_assignments` | `userId, windowId, departmentId, actions, active, version` | 人员与窗口联合唯一，分别以复合外键约束任职和窗口归属。动作取窗口授权与角色上限、当前策略的交集 |
| 新表 `patient_activations` | `patientId PK → patients.id, tokenDigest UNIQUE, issuedById, departmentId, windowId, issuedAt, expiresAt, usedAt` | 每档仅保留最近一份凭证摘要，补发原子替换。签发人、窗口为对应外键。历次操作写审计，过期或已使用的凭证不可激活 |
| 新表 `patient_registration_receipts` | `actorId, windowId, action, key, fingerprint, patientId, createdAt` | 前四列联合唯一，引用操作者、任职窗口和档案。仅存带密钥的请求指纹及目标编号，不存表单、密码或可重放的激活凭证 |
| `audit_logs` | 保留现有字段，补充 `actorType, requestId, windowId?` 及索引 | 职工保留角色，患者和系统事件的 `role` 为空，`actor` 使用内部标识，禁止存完整证件、电话、凭证及医疗正文 |
| `encounters`、`care_assignments`、`clinical_entries`、`record_versions` | 沿用原关联，报到与发布扩展见第 15 节 | 建档、激活不写临床数据，不改变责任医生或护理分工 |

**历史兼容**　迁移 `202612160005_patient_registration` 将 `patients.age` 改为可空。自助注册时年龄、出生日期和证件留空，使用系统生成的显示名，年龄空值显示为「年龄未填」。补填或窗口建档时按上海日期计算整周岁。读取时有出生日期则按查询日计算年龄，就诊历史按 `startedAt` 计算当时年龄。旧档无生日时原样返回既有年龄并标记为历史值。统一改造 `queries.ts` 与 `clinical.ts` 的年龄投影。不得以旧年龄补出生日期或伪造证件。旧档未核验时可按原号使用，禁止激活，后续核验补录另立流程。

**身份数据**　证件号及电话采用应用层带认证的加密，每次写入独立随机数，密文包保存随机数和认证标签，按密钥版本解密。证件索引用独立密钥计算 `HMAC-SHA-256(医院标识、证件类型、规范化号码)`，按固定字段顺序无歧义编码。密钥由服务端注入，与密码、会话密钥分离。查重密钥轮换前须完成旧值兼容查询、重算及唯一性验证。密钥缺失时拒绝相关写入，禁止降级为明文。既有患者查询只选必需列，禁止将整行序列化。

### 14.3 会话和权限校验

- **职工入口**。沿用 `Access.login`、`Access.run`、职工 Cookie 和 `GET /me`。收费员仅返回本人、有效窗口、必要权限与上下文版本。新增 `sessions.windowId`。选窗时同步确定 `departmentId` 并递增版本，通用切科接口禁止收费员绕过选窗。请求携带 `X-Context-Version`，写入检查来源与 `X-CSRF-Token`。
- **患者入口**。根据可信站点配置确定医院。使用独立 Cookie、会话表和患者守卫。患者请求从当前会话连接有效账号及唯一档案，生成 `{hospitalId, patientId, accountId}`，拒绝客户端指定患者范围。写操作同样检查来源、防伪令牌和版本。两类 Cookie 同时存在时仅解析该路由要求的身份，失效时禁止降级使用另一个身份。公开认证接口使用来源检查、匿名挑战和限速。
- **窗口授权**。收费员须同时满足职工有效、角色正确、任职有效、窗口启用、窗口操作授权和业务对象同院。查档是建档和发凭证的前置条件，`registry.issue` 默认禁用。收款、退费申请、退费确认、打印、日结分别授权。退款复核检查申请人和处理人不同。关闭窗口后原会话不能继续办理。
- **策略**。沿用现有按中文页面名维护的拒绝项，扩充动作键白名单和中文标签。保存 `role_policies.denied` 时携带版本，保留未编辑的禁用项。职工角色权限页不编辑患者能力。管理员按患者号只能查询账号状态、启停和撤销会话，不能代设密码或改绑。
- **隔离**。改造 `queries.scope` 和临床入口，显式允许主任、医生或护士的相应动作。收费员禁止直接访问旧患者、临床、排班维护、人员和科室报表接口。窗口仅使用专门的号源、费用及患者摘要查询。限制查档频率并逐次审计。任何角色不能通过编号、附件、计数和导出绕开范围过滤。

### 14.4 建档与身份接口

统一前缀 `/api/v1`。成功返回 `{data, requestId}`，失败为 `{code, message, reason?, requestId}`。证件、患者号、手机号及身份检索条件只放请求体，不写 URL 和日志。权限编号对应需求文档，所有受保护响应设置 `Cache-Control: private, no-store`。

| 方法与相对路径 | 权限 | 请求 | 成功结果 |
| --- | --- | --- | --- |
| `POST /patient-registry/lookup` | C-01 | `patientNo` 或 `documentType, documentNumber` 二选一 | 200，命中返回脱敏摘要，未命中返回 `NOT_FOUND`。仅支持完整号码，证件查询须现场核验 |
| `POST /patient-registry/check` | C-01 | 姓名、性别、出生日期、证件类型和号码 | 200，返回 `CLEAR`、`EXISTING`、`REVIEW` 或 `CONFLICT`。只有 `EXISTING` 返回匹配档案的脱敏摘要。重名不返回候选名单 |
| `POST /patient-registry` | C-01、C-02 | 查重字段，选填 `phone`，条件必填 `reviewReason`。请求头必带 `Idempotency-Key` | 首次 201，原样重放 200。返回患者号、脱敏摘要、建档时间及 `replayed` |
| `POST /patient-registry/activations` | C-01、C-03 | `patientNo, documentType, documentNumber`，补发另传 `reissue=true` | 201，仅本次返回 `activationCode, expiresAt`。有未过期凭证时须显式确认补发 |
| `POST /patient/auth/code` | P-01、P-02 | `phone` 或 `email`，邮箱另传 `purpose` | 返回发送提示，不返回验证码 |
| `POST /patient/auth/register` | P-01 | 手机号或邮箱二选一，另传 `code, password, confirm`。仅关联旧档时同时传 `number, activation` | 201，建立患者会话，通过 `GET /patient/state` 获取患者号 |
| `POST /patient/identity` | P-02 | `name, sex, birthDate` | 限本人新建、无就诊且尚未补填的自助档案，仅允许填写一次 |
| `POST /patient/auth/login`、`POST /patient/logout` | P-01 | 登录用手机号或邮箱及密码 | 登录签发患者会话，退出撤销当前会话 |
| `POST /patient/auth/reset` | P-01 | 手机号或邮箱及 `code, password, confirm` | 更新密码，撤销全部旧会话并签发新会话 |
| `GET /patient-self/profile` | P-02 | 无 | 返回姓名、患者号、性别、生日、掩码证件、掩码联系方式与登录手机、头像和偏好 |
| `PUT /patient-self/password`、`PUT /patient-self/mobile` | P-02 | 原密码，另传新密码或新手机号与新旧两组挑战编号及验证码 | 校验后更新并撤销全部会话，拒绝身份字段写入 |
| `PUT /patient-self/avatar`、`PATCH /patient-self/preferences` | P-02 | 限定类型、大小的图片文件，或通知类别开关及版本 | 私有头像引用或偏好版本，禁止使用任意对象路径 |
| `POST /patient-accounts/lookup`、`PATCH /patient-accounts/{id}` | A-02 | 本院患者号精确查询，变更体为 `action, expectedVersion` | 仅返回内部账号键、状态及版本，动作限启用、停用、撤会话 |
| `POST /auth/login`、`GET /me`、`POST /auth/logout` | 职工 | 沿用工号和密码 | 原职工入口扩展收费员。个人资料、密码修改沿用职工本人接口 |

**字段映射**　各字段对应需求第 6.4 节。

- 必填 `name` 修剪后 1 至 80 个字符，`sex` 限「男」「女」「未知」，`birthDate` 为 `YYYY-MM-DD`，须为有效日期且不晚于上海当天。
- `documentType` 取 `CN_ID` 或 `PASSPORT`。`documentNumber` 修剪并大写后，身份证须匹配 `^[0-9]{17}[0-9X]$`、通过日期与校验位检查且与生日一致，护照须匹配 `^[A-Z0-9]{5,20}$`。
- 可选 `phone` 去空格和短横线，空值转空，非空须匹配 `^\+?[0-9]{7,15}$`。
- 重名复核值 `DIFFERENT_DOCUMENT`、`SOURCE_VERIFIED` 分别对应两项中文选项。
- 创建档案时禁止传入 `id, patientNo, age, hospitalId, departmentId, createdById, role, accountId` 等建档派生字段。

**建档示例**　以下为虚构测试数据，适用于查重结果为 `CLEAR` 的情况。示例省略会话头，实际请求须附当前上下文、防伪令牌及本次提交的随机幂等键。

```json
{
  "name": "测试甲",
  "sex": "女",
  "birthDate": "1995-03-18",
  "documentType": "PASSPORT",
  "documentNumber": "TEST00001"
}
```

```json
{
  "data": {
    "patientNo": "P0000001025",
    "maskedName": "测**",
    "sex": "女",
    "birthYear": 1995,
    "documentType": "PASSPORT",
    "maskedDocument": "*****0001",
    "maskedPhone": null,
    "createdAt": "2026-12-16T02:00:00Z",
    "replayed": false
  },
  "requestId": "req-example-01"
}
```

### 14.5 写入事务、查重与异常

1. **确定范围**。在 `Access.run` 的可串行化事务内取当前用户、窗口、科室、医院和权限，验证字段与幂等键。禁止在请求中指定医院。查重仅提供交互提示，创建接口必须独立执行同样的校验。
2. **识别重放**。客户端首次确认时生成随机 UUID。以操作者、当前窗口、动作及键查回执，指纹覆盖规范化字段、复核选项和医院。相同指纹按原患者标识返回原号，不再发号。指纹不同返回 409。禁止在授权校验之前读取旧回执。
3. **核验身份**。先查同院、同证件类型和摘要。命中且姓名、性别、生日一致则查重返回 `EXISTING`，创建返回 409 并引导复用。任一不一致返回 `CONFLICT`，不披露原档。未命中时检查同院同名、同性别且生日相同或旧生日为空的档案。命中则返回 `REVIEW`，创建必须附有效复核原因。无候选时为 `CLEAR`，不接收复核原因。旧档缺少证件时只能提供重名提醒，不能保证自动识别所有历史重复档案。
4. **原子提交**。按医院生成患者号，写入 `patients`、建档回执与成功审计后统一提交。查档、签发、患者自助查询及失败操作均留痕。不对证件、姓名或联系方式做日志拼接。失败审计使用独立事务，审计服务不可用时拒绝返回受保护数据。
5. **并发冲突**。捕获唯一约束失败或序列化冲突后先回滚，在新事务中重新鉴权和读取回执。相同提交已成功则重放，证件已存在则提示查档。仅发号碰撞或可重试事务冲突时自动重试，最多两次。数据库检查优先于页面查重，禁止覆盖已有档案。
6. **注册与绑定**。先校验联系方式、密码和 5 分钟有效的一次性验证码。手机号与邮箱分别用唯一摘要查重。禁止客户端指定院区或档案主键。未提供关联字段时生成独立档案和患者号，不按姓名或联系方式检索医疗记录。传入任一关联字段时必须核验两个字段及 10 分钟凭证时效，失败不得回退到直接注册。
7. **事务与冲突**。患者档案创建或原档凭证消费、账号创建、会话和审计写入同一可串行化事务。重复注册或并发冲突回滚数据库写入。验证码校验成功后即从内存移除，失败重试可能需重新获取。密码沿用加盐散列及 6 至 18 位统一校验。旧账号的登录、重置和换绑不依赖新档案流程。

| HTTP 状态 | 业务原因码示例 | 处理 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST`、`ACTIVATION_FAILED` | 字段错误显示中文提示，公开激活失败统一返回相同提示 |
| 401 / 403 | `SESSION_INVALID`、`ACTION_FORBIDDEN` | 停止提交并清空敏感内容，重新登录或刷新权限 |
| 404 | `RESOURCE_NOT_FOUND` | 指定资源不存在或不在允许范围，二者使用相同响应 |
| 409 | `PATIENT_EXISTS`、`IDENTITY_CONFLICT`、`REVIEW_REQUIRED` | 转入原档核验、人工复核或重名确认，禁止直接覆盖 |
| 409 | `KEY_REUSED`、`CONTEXT_CHANGED`、`ACTIVATION_EXISTS` | 重新确认提交、重新加载工作区或确认补发，不自动切换患者 |
| 429 / 503 | `RATE_LIMITED`、`SERVICE_UNAVAILABLE` | 遵守限速。结果不明时复用原建档键或重新查档，禁止自动重发激活凭证 |

现有 `HttpErrorFilter` 按状态码输出通用 `code`。本次扩展 `Problem` 与前端 `ApiError`，增加可选 `reason` 和 `requestId` 透传。上表细分原因置于 `reason`，保留原有 `code` 与简体中文 `message`。按原因码处理交互，禁止通过中文字符串判断冲突类型。

## 15. 共用业务模型与状态

新增表使用 Prisma 模型映射到下列表名。除明确标出的复合键外使用 UUID 主键。下表列关键字段，写入另带时间、责任主体、版本及必要的医院外键。金额均为人民币整数分，数据库用 `bigint`，JSON 以十进制整数字符串传输，展示层格式化到两位小数。首版按计价单位的正整数份数结算，金额不得为负。业务时间存带时区时间戳，营业日按 `Asia/Shanghai` 计算。

### 15.1 门诊出诊、挂号与候诊

| 对象 | 字段或变更 | 数据规则 |
| --- | --- | --- |
| `departments`、`user_departments` | 增加可空公开科室简介、医生出诊简介和职称 | 单独投影公开字段，不透出职工电话、工号列表或任职管理信息 |
| `schedules`、`shift_periods` | 保留原 `day, period`，新建科室班次起止时间映射 | 有明确时间边界的有效医生班次才可关联出诊。普通排班不会自动生成号源 |
| `outpatient_slots` | `scheduleId, departmentId, doctorId, startsAt, endsAt, room, capacity, occupied, nextQueueNo, priceId, status, version` | 复合关联同一任职和排班，校验起止、同日及班次范围。容量大于零，已占量介于零与容量之间。按科室、医生、状态、开始时间索引 |
| `registrations` | `number, patientId, slotId, source, cashierId?, windowId?, status, expiresAt?, reason?, checkedInAt?, version` | 挂号编号唯一。对未取消且未过期的有效记录建患者与时段的部分唯一索引，含已完成。按患者、创建时间及按状态、到期时间索引 |
| `encounters` | 增加 `registrationId? UNIQUE, finishedAt?, cancelledAt?`，保留原接诊字段 | 历史行可无挂号。报到从挂号和时段派生患者、科室、医生，`startedAt` 记报到时间。退号保留行但排除出待接诊、诊疗统计和可转交待办 |
| `queue_tickets` | `slotId, encounterId UNIQUE, queueNo, status, calledAt, version` | 时段内号码唯一，按时段、状态、顺序索引，退号不复用原号码。每时段至多一条正在叫号的记录 |

**状态约束**

- 出诊从草稿 `DRAFT` 发布为 `OPEN`，可停止放号 `SUSPENDED`，终止为 `CANCELLED` 或到期 `ENDED`。余号等于容量减已占，约满由余号派生。发布与调整时锁医生行，检查所有科室已开放和仍有挂号的时段是否重叠。取左闭右开区间。同一时段有有效挂号时限制删班、调岗和停科。
- 挂号从 `HELD` 待缴费到 `CONFIRMED` 待就诊，零元跳过待缴。报到后 `WAITING`，叫号只更新队列，接诊后 `IN_VISIT`，结束后 `COMPLETED`。取消、超时及爽约归 `CANCELLED` 并保存原因。退款状态独立。患者「待就诊」标签只含已确认未报到，首页待就诊卡片带已确认及候诊联合筛选。
- 队列依次为等待、叫号、接诊、结束，退号标为退出。前方人数按同一时段排在本人前面且等待或叫号的有效票计。预计分钟数用本时段已完成接诊的平均用时乘前方人数，取整并标「预计」。无样本不提供估值。只返回本人号码、当前号码、人数、预计时间、诊室与更新时间。
- 报到后如需转交责任医生，须通过原授权转交事务，同步候诊工作台和通知，保留原预约医生及历史时段。同一队列按原时段排序，叫号按当前就诊责任人校验，接诊后禁止转交。

### 15.2 患者可见内容与医疗来源

| 对象 | 核心字段或关系 | 投影与约束 |
| --- | --- | --- |
| `record_publications` | `encounterId, recordVersion, publishedBy, publishedAt, withdrawnAt, publicContent` | 引用已提交的 `record_versions` 复合键。每次就诊最多一个有效发布版，白名单快照仅含主诉、诊断、病历可见正文和建议 |
| `exam_progress`、`exam_reports` | 申请 `entryId`、检查或检验类别、执行进度、版本、报告摘要、私有文件键、发布人与时间、撤回时间 | 仅接收 `EXAM` 来源，申请与报告版本唯一。进度按待检查、检查中、报告待出推进，有有效发布版才显示已出报告，撤回回到报告待出 |
| `report_reads` | `accountId, reportId, readAt` | 账号和报告版本唯一，只在成功查看正文或下载后标记。撤回版不计未读 |
| `prescription_items`、`dispense_events` | 保留原药名、数量、用法，增补规格、剂量、频次、计价引用。发药和退回事件关联明细、数量、地点、时间和来源事件号 | 仅关联 `PRESCRIPTION`。按有效、已缴、可领、已领和已退数量计算状态。有效已缴处方仍有可领取药品时归待取药，部分领取显示明细数量。已退回业务方的药品在退款核验结束前冻结。旧记录缺字段显示未登记。原处方正文和发药事实不由支付接口写入 |
| `health_profiles`、`health_measurements` | 本人自述资料按患者唯一。测量含患者、指标、值、单位、时间、来源、临床条目或填报账号 | 本人填写与护士 `VITAL` 投影二选一，临床条目与指标组合唯一。记录收缩压、舒张压、血糖、心率、体温、体重，血压成对。按患者、指标、采集时间索引 |
| `patient_preferences`、`patient_notifications`、`hospital_notices` | 头像对象键、通知开关、目标患者、类别、事件号、业务引用、已读时间、院内公告有效区间 | 偏好按账号唯一，消息按患者、事件与类别去重，仅返回本院生效公告。未注册时不推送，注册后仍可查询本人既往授权记录 |

记录、报告、处方和生命体征读取均须沿就诊外键回查患者。禁止直接返回 `clinical_entries.details`、未裁剪的病历版本或整份护理记录。附件从私有存储经 API 验权转发，不返回永久公开地址。发布新版本时同事务下线旧投影并生成新通知。撤回后重新请求详情、预览、下载和打印均拒绝，已下载到设备的副本无法远程收回。

### 15.3 计费、退款、凭证与日结

```mermaid
erDiagram
    BILLING_ORDERS ||--|{ BILLING_LINES : "费用明细"
    BILLING_ORDERS ||--o{ PAYMENTS : "支付尝试"
    PAYMENTS ||--o{ REFUNDS : "原路退款"
    REFUNDS ||--|{ REFUND_LINES : "退费明细"
    BILLING_LINES ||--o{ REFUND_LINES : "原收费行"
```

| 表 | 关键字段 | 约束及用途 |
| --- | --- | --- |
| `charge_items`、`charge_prices` | 项目编码、类别、名称、单位、规格、医院归属、版本、单价分、生效区间 | 本院编码唯一，同一项目生效区间不重叠。挂号、诊疗、检查、检验、药品、护理共六类，已引用价格禁止覆盖 |
| `billing_orders` | `number, patientId, registrationId?, encounterId?, entryId?, sourceType, sourceKey, totalFen, state, windowId?, claimedBy?, claimUntil?, version` | 单号唯一。院内来源类型与来源键唯一。挂号关联挂号记录，其他关联就诊与对应业务来源。按患者、状态、时间及按窗口、经办人、状态索引 |
| `billing_lines` | `orderId, lineNo, priceId, sourceItemId?, name, spec, unit, quantity, unitFen, amountFen, frozenQty, refundedQty` | 单内行号唯一，金额为单价乘数量。原价目、名称、规格、数量和金额快照不可改。冻结与已退数量之和不得超过原量 |
| `payments` | `number, orderId, origin, channel, amountFen, status, cashierId?, windowId?, providerRef, succeededAt` | 流水号和模拟渠道回执唯一。每单至多一条处理中或成功的支付。来源分自助与窗口，现金仅窗口。成功后不覆盖原金额 |
| `refunds`、`refund_lines` | 退款号、原成功支付、申请人、确认人、办理窗口、原因、状态、金额、时间，行关联原收费行及数量 | 每申请每原行唯一。行金额按原价重算。确认人与申请人分离。保留原渠道，按原支付和状态索引 |
| `refund_reviews`、`refund_attempts` | 原业务、退费行、核验来源、允许数量、参考号、结果、核验时间，退款尝试号、状态、回执 | 每次业务核验留痕。每申请最多一个未决或成功尝试，失败保留历史，重复回执不重复入账 |
| `receipts`、`receipt_prints` | 票号、支付或退款外键、原票、状态、快照。打印事件含操作者、票号、打印类型、次数、时间及请求号 | 支付和退款外键恰有一个非空且分别唯一，退费票关联原票。补打只追加打印记录。记录发起打印，无法断言物理打印成功 |
| `daily_closings`、`closing_entries` | `cashierId, windowId, businessDate, state, version, totals, countedCashFen, confirmedAt`，明细关联支付或退款 | 经办人、窗口、营业日唯一。成功流水仅能进入一个已确认日结，保留渠道快照和关联明细。按窗口、经办人、成功时间分别索引支付和退款 |
| `operation_receipts`、`outbox_events` | 身份域、主体、业务上下文、动作、幂等键、指纹、目标引用。事件键、类型、引用、处理状态与重试次数 | 非空上下文键参与联合唯一约束，患者用账号与院标识，窗口用窗口标识。事件键唯一，事务提交后分发，消费者按事件号去重 |

**业务来源**　挂号按挂号 ID，检查、检验、处方和计费护理医嘱按临床条目 ID 出账。诊疗项目由责任医生在就诊中提交，新增 `consultation_charges` 保存就诊、项目、数量及确认人，按该记录 ID 出账。费用行引用对应药品或项目，同一来源不得因重放产生第二张单。已生效时段锁定挂号价格，停用或过期时停止新售并要求复核。无价目时拒绝新增计费操作，存量病历不追补费用。

**归属与审计**　窗口认领仅限制其他窗口同时经办，不阻止患者自助付款。患者自助收款及其退款不计窗口日结。窗口退款归实际办理人及其当前窗口，保留原收费窗口引用。待收清单和首页只统计本人当前窗口认领未过期且仍可支付的单。支付方式占比按成功金额分组，分母为零显示「暂无收款」。七日趋势按上海日期补齐零交易日。不可删除支付、退款和日结流水。服务端验证患者、来源、就诊、价格均属同院，通过复合外键或事务校验阻断跨院拼接。

## 16. 业务接口与页面交互

以下均省略 `/api/v1`。身份与查档接口见第 14.4 节。表中编号标识需求，服务端按路由分别映射动作，禁止按菜单统一放行。列表采用第 6.1 节分页，每页最多 100 条。创建返回 201，查询、状态变更和安全重放返回 200，异步处理中返回 202 与操作编号。写入遵循第 17 节。

### 16.1 配置与出诊

| 需求与入口 | 方法与路径 | 输入、结果和访问边界 |
| --- | --- | --- |
| A-08 窗口配置 | `GET/POST /cashier-windows`、`PATCH /cashier-windows/{id}`、`PUT /cashier-windows/{id}/assignments` | 科室、窗口编码与名称、人员、操作集合和版本。仅管理员，核对有效收费员任职 |
| A-08 价格与公告 | `GET/POST /charge-items`、`POST /charge-items/{id}/prices`、`POST /hospital-notices` | 仅管理员。项目类别、单位、单价分和生效区间，或公告标题、正文和有效期。追加价格版本 |
| D-06、A-08 出诊 | `GET/POST /departments/{dept}/outpatient-slots`、`PATCH /outpatient-slots/{id}`、`POST /outpatient-slots/{id}/publish`、`POST /outpatient-slots/{id}/suspend` | 仅本科主任或管理员。排班、起止、诊室、容量、价格版本。暂停需原因，返回受影响数量和处理进度。停诊逐单处理后关闭 |
| D-06 公开信息 | `PUT /departments/{dept}/clinic-profile`、`PUT /departments/{dept}/shift-periods` | 科室简介、授权医生简介或班次区间。不得覆盖有有效出诊的班次边界 |
| P-05、C-05 出诊目录 | `GET /outpatient/departments`、`GET /outpatient/doctors`、`GET /outpatient/slots` | 患者或授权窗口按关键词、科室、医生和日期级联查询。返回公开简介、时段、诊室、余号、费用分及版本，医生本人在工作台查自己时段 |

### 16.2 患者自助

下表以 `/patient-self` 为前缀。所有查询先应用本人和本院范围，再核对发布状态、业务状态及字段可见性。

| 需求 | 方法与相对路径 | 输入与输出 |
| --- | --- | --- |
| P-04 首页 | `GET /home`、`GET /notifications`、`POST /notifications/{id}/read` | 四卡数值、近期安排、最近就诊、公告和提醒。按类别分页，重复标已读不重复扣数 |
| P-05 预约 | `POST /registrations` | `slotId, expectedVersion, priceId`，不接收患者或金额。返回挂号编号、状态、到期时间、订单引用及应付分 |
| P-06 我的挂号 | `GET /registrations`、`GET /registrations/{id}`、`POST /registrations/{id}/cancel`、`POST /registrations/{id}/check-in`、`GET /registrations/{id}/queue` | 按状态和日期筛选。取消提交原因及版本，报到返回就诊号与排队号，排队只返回第 15.1 节公开字段 |
| P-03 就诊记录 | `GET /encounters`、`GET /encounters/{id}` | 按起止日期、科室分页倒序返回就诊摘要，详情按有效发布版返回，并提供有权访问的报告和处方引用 |
| P-07 检查报告 | `GET /reports`、`GET /reports/{id}`、`GET /reports/{id}/download`、`POST /reports/{id}/print`、`POST /reports/{id}/read` | 按类别、进度、未读筛选。列表按申请返回，已发布才给报告版本引用。查看后回传已读，下载成功时服务端去重登记，打印返回授权版式 |
| P-08 我的处方 | `GET /prescriptions`、`GET /prescriptions/{id}` | 按状态筛选，返回医生、开方时间、药品明细、单价、用药说明、领取地点和结算进度 |
| P-09 门诊缴费 | `GET /bills`、`GET /bills/{id}`、`POST /bills/{id}/payments`、`GET /payments`、`GET /payments/{id}` | 提交渠道、订单版本，返回支付流水、状态和凭证引用。列表或详情展示本人两端支付及退款记录 |
| P-09 票据 | `GET /receipts`、`GET /receipts/{id}`、`POST /receipts/{id}/print` | 仅本人模拟票据、退费引用和授权打印内容 |
| P-10 健康档案 | `GET /health`、`PATCH /health`、`GET/POST /measurements` | 资料仅更新自述字段与联系人。测量提交指标、值、单位、采集时间，服务端标本人来源。查询支持时间、指标与来源 |

### 16.3 收费窗口

以 `/cashier` 为前缀。除选窗外均要求有效窗口上下文。线下按单办理先通过本院精确查档或原单核验取得短时 `verificationId`，绑定会话、窗口版本、医院和患者。首次查档仅提供摘要，核对成功后才可使用办理接口。旧窗口核验不可复用。核验引用由服务端随机生成，仅存摘要及绑定范围，可在 `cashier_verifications` 中按会话与到期时间索引，换窗、退出或换人办理时立即失效。

| 需求 | 方法与相对路径 | 输入与输出 |
| --- | --- | --- |
| C-11、C-04 | `PUT /context`、`GET /dashboard` | 选窗提交窗口键及旧版本，响应新上下文。首页返回本人当前窗四卡、七日序列、渠道占比、待收摘要 |
| C-01、C-05、C-06 | `POST /verify` | 完整患者号、挂号编号、就诊号或收费单号择一，核对证件类型及号码。返回脱敏摘要、短时核验引用和期限，无证件旧档转人工 |
| C-05 挂号 | `POST /registrations/search`、`POST /registrations`、`POST /registrations/{id}/check-in`、`POST /registrations/{id}/cancel` | 核验引用，新增时传时段和价格版本，取消传原因。核对医生退号确认，复用患者端同一服务和状态机 |
| C-06 门诊收费 | `POST /bills/search`、`POST /bills/{id}/claim`、`POST /bills/{id}/release`、`POST /bills/{id}/payments` | 查询本人待收或凭核验查对应患者订单，认领或释放订单。收款提交渠道、核验引用和订单版本。只返回计费必要字段 |
| C-07 收费记录 | `POST /payments/search`、`GET /payments/{id}` | 日期、单号、患者号、渠道及状态筛选本人窗口记录。其他经办人或线上记录仅凭核验通过按单办理接口返回最小摘要 |
| C-08 退费 | `POST /refunds`、`GET /refunds`、`GET /refunds/{id}`、`POST /refunds/{id}/confirm`、`POST /refunds/{id}/reject`、`POST /refunds/{id}/retry` | 申请传原支付、核验引用、原行和数量、原因，审批传版本与意见。按本人经办或本窗口授权待审任务查询。拒绝释放冻结，重试先查原尝试 |
| C-09 票据 | `POST /receipts/search`、`GET /receipts/{id}`、`POST /receipts/{id}/print`、`GET /receipts/{id}/prints` | 本人经办或有核验的按单办理。补打必填原因，返回原票号、模拟标志、打印序号和授权版式 |
| C-10 日结 | `POST /closings/preview`、`POST /closings/{id}/confirm`、`GET /closings`、`GET /closings/{id}/print` | 营业日、实点现金分、预览版本，返回收款、退款、净额、渠道明细、未决数及差额。历史及打印限本人当前窗口 |

### 16.4 医护联动与测试事件

| 入口 | 接口约定 | 检查与副作用 |
| --- | --- | --- |
| M-07 医生候诊 | `POST /encounters/{id}/call`、原 `POST /encounters/{id}/start`、`POST /encounters/{id}/finish`、`POST /encounters/{id}/release-queue` | 本人当前责任就诊。退号确认使队票退出并阻止接诊，窗口完成退号。完成写入结束时间并同步挂号 |
| M-08 发布 | `POST /encounters/{id}/publications`、`POST /exam-requests/{id}/reports`、`POST /reports/{id}/publish`、`POST /publications/{kind}/{id}/withdraw` | 授权责任医生提交版本号、允许公开的字段或已核验报告文件引用。撤回传原因并审计，禁止患者写入 |
| M-04 至 M-08 计费 | `POST /encounters/{id}/charges`、第 6.2 节医嘱、检查和处方接口 | 明细只接收项目、数量、医疗信息与版本，新增计费来源和账单同事务。作废时检查履约、支付及退款 |
| N-02、N-04 | 原体征与执行接口 | 体征按结构化字段投影。执行与退费核验共享来源状态，禁止以现金操作覆写护理事实 |
| 业务核验 | `POST /refund-lines/{id}/review` | 授权责任医生仅可确认职责内能核实的项目，提交结论、数量、依据和版本。需药房或检查系统确认的行必须另有对应来源事实 |
| 模拟上游 | 内部适配器事件 `exam.started`、`exam.finished`、`dispense.confirmed`、`return.verified` | 通过隔离测试驱动写入事件号、来源、数量、时间及结果，校验来源、支付及冻结状态。禁止向浏览器开放伪造事件入口。未接通的正式来源保持待核验 |

### 16.5 前后端交互

在 `apps/web/src/app/page.tsx` 的现有页面映射及 `apps/web/src/features/model.ts` 的导航配置中使用身份域区分工作区。职工角色类型只扩展收费员。患者工作区独立声明页面集合。复用 `features/ui.tsx`、`workspace.css`、`api.ts`，扩充 `Screen`、哈希导航、快捷跳转和权限拦截。URL 只保存页面标识，查询缓存按身份域、账号、医院、窗口和上下文版本隔离。

| 导航顺序 | 患者页面与 Lucide 图标 | 收费员页面与 Lucide 图标 |
| --- | --- | --- |
| 1 | 就医首页 · `House` | 收费工作台 · `LayoutDashboard` |
| 2 | 预约挂号 · `CalendarPlus` | 患者管理 · `UserRoundPlus` |
| 3 | 我的挂号 · `ClipboardList` | 挂号管理 · `CalendarPlus` |
| 4 | 就诊记录 · `Stethoscope` | 门诊收费 · `CreditCard` |
| 5 | 检查报告 · `FileText` | 收费记录 · `ReceiptText` |
| 6 | 我的处方 · `Pill` | 退费管理 · `Undo2` |
| 7 | 门诊缴费 · `CreditCard` | 票据管理 · `FileText` |
| 8 | 健康档案 · `HeartPulse` | 日结对账 · `ChartColumn` |
| 底部 | 个人设置 · `Settings` | 个人设置 · `Settings` |

1. 登录页切换「医护人员登录」「患者登录」时清空原密码、错误与挑战信息。按入口加载对应会话，失效时返回对应标签。收费员如有多个窗口须选窗后取数。
2. 查档或新增时按第 14 节校验。身份字段变化清空查重结果。成功回执可转入核验、继续挂号或清空办理下一人。关闭页面清理证件与一次性凭证。
3. 预约逐级加载科室、医生、日期与时段。上游选项变化清空下游，忽略过期响应。提交后刷新余号、我的挂号、费用及首页。候诊页仅在前台轮询，离开、退出、接诊后停止。
4. 支付前展示服务端金额和模拟提示。确认后按钮锁定，超时查原单，成功后刷新挂号、待收、票据、退费、处方和首页。切窗或退出销毁轮询及旧表单。日结预览版本过期时要求重新核对。
5. 模拟票据使用独立打印样式，隐藏侧栏、顶部栏和操作按钮。报告和票据打印前重新验权，失败不得用缓存打印。详情、空态、校验、错误和打印标题均为简体中文。

## 17. 跨端事务、重试和对账

### 17.1 统一写入规则

1. 受保护业务写入以随机 `Idempotency-Key` 标识一次确认操作，版本变更另传 `expectedVersion`。按身份、范围、动作与键去重。指纹包含目标、版本和规范化业务参数。重放先重验权限，再返回原结果引用和当前状态。改内容复用原键返回 409。激活明文、密码、验证码不得保存到回执。
2. 同一事务依次校验并锁定授权、幂等回执、对应窗口账期、出诊时段、挂号、就诊及临床来源、账单与明细、支付、退款。跳过无关对象，同类多行按主键排序。约束失败后回滚并重新鉴权查询现状。成功写入连同审计、回执和必要事件原子提交。
3. 异步模拟服务在事务外执行。事务内先保存处理中流水和待处理事件，提交后按流水号发送。事件消费者使用唯一外部参考号和条件更新，重复回执返回相同结果。结果未知先按原流水查询，禁止生成新的扣款或退款尝试。超过重试上限进入人工核对清单。

### 17.2 号源与候诊

- 预约前核对有效任职、时段状态、价格版本与重复挂号。在时段锁内按 `occupied < capacity` 条件递增并插入挂号与账单。新订单到期时间取当前时刻加 15 分钟及出诊结束时间中的较早者。价格与时段版本变化返回冲突。零元订单直接结清，不生成支付流水。
- 定时任务扫描超时占号，预约读取余号前也可触发过期清理。超时、取消、收款成功共用挂号锁。只允许由有效占用状态释放一次。若支付仍处理中则先查原流水并阻止再付，不能直接释放后重新售卖。迟到成功且已失效时记录收款并生成原路退费申请，不恢复挂号。
- 报到窗口为开诊前 30 分钟至结束前。校验已确认、未取消、当前时间和支付条件，锁时段递增队号，同事务生成就诊、队票和候诊状态。窗口现场订单在有效时间内结清时复用报到函数。未来预约等待到院报到。重复请求查唯一关联返回原号。
- 接诊和退号确认竞争同一就诊及队票。退出队列后旧接诊请求被拒。旧临床查询、接诊、统计和转交均排除退出及取消项。停诊先禁止新售，再按挂号编号逐单幂等处理并通知。未报到挂号取消，已报到尚未接诊的由医生确认退出后退号，已支付的生成退费申请。时段结束时已确认却未报到的按爽约关闭并进入退费核验。已接诊记录保留。

### 17.3 订单与支付

```mermaid
flowchart TD
    A[窗口或本人确认付款] --> B{账单有效且未付}
    B -->|否| C[返回原交易或失效原因]
    B -->|是| D[登记处理中支付]
    D --> E{模拟渠道结果}
    E -->|未知| F[按原流水核对]
    F --> E
    E -->|失败| G[保留失败记录并复核有效期]
    E -->|成功| H[更新账单并出具收费凭证]
    H --> I{业务来源仍有效}
    I -->|是| J[同步缴费标记和通知]
    I -->|否| K[登记原路退费申请]
```

订单从 `UNPAID` 转为 `PAYING`。失败且仍有效回到 `UNPAID`，失效转 `CLOSED`，成功转 `PAID`。部分和全额退款为 `PARTIALLY_REFUNDED`、`REFUNDED`。成功支付、支付金额和原渠道不可修改。收款前重算各行并核对总额、币种、来源、订单版本与账期。认领可超时释放，存在未决流水时保留原经办归属直至处理完成。付款成功仅改变缴费条件，检查完成、发药和医嘱执行须各自的事实事件。

### 17.4 退费与日结

- **申请**。按原支付锁定所有选中行，核对明细归属及正整数数量。可申请数量为原数量减成功退款数量再减已冻结数量。行金额按锁定单价计算，所有行及成功与处理中累计金额不能超过原实收。申请即冻结对应份数，临床执行与发药在同一来源锁下检查冻结。
- **核验**。状态从待核验转待确认。已履约行必须有对应业务方允许退回的依据和数量。自动退号申请以系统为申请主体，按原窗口或医院指定线上退费受理窗口分派。仅授予该笔任务的最小视图。审批人不能是申请人。被拒或终止时释放冻结，禁止恢复已作废业务。
- **退款**。确认后进入处理中。按原支付渠道及流水号提交模拟退款，未知时冻结不变。明确失败可在原申请内重新核验后重试。成功时扣减冻结、累计已退、更新原票展示状态、生成唯一退费票、写退款流水及通知。部分退费后的可履约数量须扣除已退部分。
- **日结**。窗口交易发起与完成、日结预览与确认共享经办人、窗口、营业日账期锁。预览根据成功时间聚合各渠道收款与退款并生成版本。确认时重新聚合，检查预览版本、流水集合、实点现金与现金净额、各渠道小计、未决流水和未交接认领。任一不符拒绝确认。确认后拒绝在同一账期发起新交易，重复确认返回原单。跨日成功按实际成功日入账，未决交易跨日仍需核清后才能关闭相关账期。

**核算示例**　单价 2,000 分的三份项目已收 6,000 分。申请退一份后剩余两份可申请。首笔成功退 2,000 分，再退剩余两份后累计 6,000 分，原票变为已全退。原支付仍为 6,000 分。如第二笔次日办理，首日净额为 4,000 分，次日记退款 4,000 分。日结展示收款合计减退款合计，各渠道净额之和必须与总净额相等。

### 17.5 错误与恢复

| HTTP 与原因 | 页面行为 |
| --- | --- |
| 400 · `INVALID_FIELD`、`INVALID_QUANTITY` | 就地显示字段错误，金额及可退数量以服务端为准 |
| 403 / 404 · `WINDOW_FORBIDDEN`、`RESOURCE_NOT_FOUND` | 撤权清空工作区，越权对象与不存在对象使用相同响应 |
| 409 · `SLOT_FULL`、`SLOT_CHANGED`、`DUPLICATE_REGISTRATION` | 重新选时段或查看原挂号，不自动加号 |
| 409 · `BILL_CLOSED`、`ALREADY_PAID`、`VERSION_CONFLICT` | 刷新账单及凭证，禁止按旧金额收取 |
| 409 · `REVIEW_REQUIRED`、`REFUND_EXCEEDED`、`SELF_APPROVAL` | 显示核验、剩余可退量或复核人要求 |
| 409 · `CLOSING_STALE`、`UNSETTLED`、`CASH_MISMATCH` | 显示待核对项，重新预览 |
| 202 / 503 · 处理中或服务不可用 | 展示请求编号，凭原订单、退款号或相同幂等键核实，不将超时视为已失败 |

## 18. 增量升级、回退与验收追踪

### 18.1 迁移计划

1. **盘点与备份**。区分 PostgreSQL 主库及本地 SQLite 演示数据。核对当前四种职工角色、策略版本、患者号、就诊、护理和审计数量，验证恢复。若发现试验版患者已写入职工表或存在未识别绑定，停止自动迁移并逐档核对，禁止按电话直接合并。
2. **身份升级**。第一份 PostgreSQL 迁移只给 `RoleCode` 增加 `CASHIER` 并提交。下一份迁移更新 `roles_fixed_identity`、补收费员和保守初始策略，增加窗口、患者身份及建档字段。保留原策略拒绝项和密码。运行账号仍只读固定角色。同步更新种子、Prisma 客户端、健康检查和权限测试，避免四角色和五角色就绪逻辑混跑。
3. **按依赖建表**。先目录与价格、班次、出诊，再挂号、候诊与就诊可空关联，随后订单、明细、支付、凭证、事件及幂等约束。在开放有价预约前完成最小模拟付款和取消退款处理。逐步增加病历发布、检查、药品、健康、完整退费复核、日结和消息。部分唯一索引和检查约束用增量 SQL 明确创建。
4. **兼容验证**。旧档保留原患者号及历史年龄，不造挂号、不推测付款、不自动发布旧文书。演示库单独升级建表及种子，不能用演示库代替行锁与竞争测试。验证 `npm run db:verify`、就绪接口、原职工登录和两端权限后分批开启。
5. **回退**。按能力关闭前端入口和后端新建操作，保留原交易查询、未决结果核对及审计。停用新增身份会话，清点占号和未决资金记录。已有新数据时使用兼容扩展结构的版本修复，禁止直接删除枚举、账号、患者或流水。仅在完成增量核对并验证恢复方案后恢复备份。

### 18.2 两端开发批次

与需求第 8 节对应。每批使用独立功能开关，未接通的写操作不可用。表中为将来需执行的测试，未代表已通过。

| 批次 | 技术交付与依赖 | 验收重点 |
| --- | --- | --- |
| 1 · P0 | 角色和会话隔离、窗口、档案、查重、凭证、身份验证、界面框架 | 原角色回归、无就诊建档、越权和隐私 |
| 2 · P0 | 号源、两端挂号、最小计费及支付、退号、报到、首页基础数据 | 抢号、超时、付款、队列唯一 |
| 3 · P0 | 叫号、接诊、结束、发布和就诊查询 | 版本隔离、接诊冲突、撤回 |
| 4 · P1 | 检查、检验、报告与处方投影、药品事件及关联费用 | 执行和缴费状态独立 |
| 5 · P1 | 六类费用、完整退款、凭证、个人日结及统计 | 退款冻结、冲突、账期一致 |
| 6 · P1 | 体征趋势、健康自填、通知公告、两端全流程回归 | 来源隔离、消息去重与端到端验收 |

### 18.3 验收对应测试

AC-01 至 AC-14 见第 10 节。下列场景使用虚构资料、独立测试库、可控业务时钟和模拟渠道，验证数据库最终记录、接口响应与界面一致。并发场景须至少使用两个独立数据库连接。

| 编号 | 测试方法与核心断言 |
| --- | --- |
| AC-15、AC-16 | 按身份、任职、窗口和动作组合调用建档。仅成功一次，断言登录账号、就诊、护理、账单无新增 |
| AC-17、AC-18 | 字段边界、证件规范化、同名、同证冲突、跨院和无生日旧档，验证脱敏与无自动合并 |
| AC-19、AC-20 | 同键改参、双窗口并发、撤权和审计失败注入，核对回执唯一及事务回滚 |
| AC-21、AC-22 | 时钟推进、补发、并发激活，伪造患者范围与关联资源，核对会话、列表、附件、总数 |
| AC-23、AC-24 | 旧库迁移后重复初始化，比较旧关联及权限，检查日志无明文及收费员无法绕过授权 |
| AC-25、AC-26 | 浏览器双身份、宽窄屏、退出、验证码用途混用、密码重置、换号和旧会话撤销 |
| AC-27、AC-28 | 构造重叠班次、无效任职及最后一号并发，校验两端可见余号和唯一有效挂号 |
| AC-29、AC-30 | 覆盖到期边界、停诊、迟到成功、重复报到、叫号、退出和结束，核对队票和就诊关联 |
| AC-31、AC-32 | 对草稿、有效版本、撤回及他人附件分别请求详情、下载和打印，断言未读计数去重 |
| AC-33、AC-34 | 模拟处方开具、发药和作废，混合护士与本人测量，核对数量、来源和单位 |
| AC-35、AC-36 | 六类费用重放与改价，线上及窗口同时支付、回执丢失后重查，成功流水及凭证各一 |
| AC-37 | 交叉窗口、多收费员、线上交易和跨日数据，对比首页、七日图、分页与授权交易集合 |
| AC-38、AC-39 | 并发部分退、超退、自批、重复回调及履约竞争，核对冻结、核验依据与可退上限 |
| AC-40、AC-41 | 首打补打、两次退款、现金差异、预览后插入流水、跨日确认，核对票号、日结及净额 |
| AC-42 | 未读通知、公告生效、偏好开关、切账号和首页钻取，逐项对比卡片与目标列表 |
| AC-43 | 窗口建档至两次收款后再绑定，沿同一患者号核对就诊、已发布内容、缴费和审计 |
| AC-44 | 自助预约至窗口收款、报告发布和领取，贯通两端、医生和护士，逐身份核对可见字段 |
