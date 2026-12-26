# 井下违规隐患智能派单系统

2026 年人工智能专业综合设计 · 进阶题三。前后端分离（Flask 后端 + 纯离线原生 HTML / CSS / JS 前端），采用无重型框架的固定 Prompt 双 Agent 架构：本地图像前处理 → Agent 1（两阶段场景路由与视觉审查，输出可选定位框 `bboxes`）→ Agent 2（4 级值班派单与缺岗/满载升级）→ 存疑二元人工仲裁闭环。仅供本地课程实验，真实井下隐患须由现场专业人员复核。

## 资料与记录

- [精简技术与评测记录（TRAINING_LOG.md）](TRAINING_LOG.md)
- [28 个离线派单用例（docs/cases.json）](docs/cases.json) — 运行 `python check_cases.py` 复现（仅检验规则，不计作在线模型成绩）
- [答辩 PPT（含备注）](docs/defense.pptx) · [PDF 预览](docs/defense.pdf) · [逐页讲稿](docs/talk.md)
- [46 秒字幕演示视频](docs/demo.mp4) · [个人技术报告 Word](docs/report.docx) · [报告 PDF](docs/report.pdf)

---

## 快速启动

### Windows 一键启动（推荐）
直接双击项目根目录 **`start.bat`**：脚本会自动创建或校验项目内 `.venv`，安装 `requirements.txt`，启动 Flask 服务并自动打开 `http://127.0.0.1:5080`。

### 命令行手动启动
```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

访问 `http://127.0.0.1:5080` 后，点击 **「试跑模拟样例」** 即可**免 API 密钥**体验 7 张真实矿井样例图（覆盖正常沉底、专责派单、一线缺岗应急兜底、专责满载转应急、全员满载升级与休班召回推荐、高风险摔倒、以及 1 张存疑样例的二元人工仲裁）。模拟模式不会写入数据库。

---

## API 密钥配置与默认模型（重点注意事项）

### 1. API 密钥放在哪里？
- 复制项目根目录的 [`.env.example`](.env.example) 为 **`.env`**，填入你的真实 Key。
- **安全说明**：`.env` 已加入 `.gitignore`，**切勿提交到 GitHub**；前端页面与浏览器端完全不接触任何密钥。
- 后端 `app.py` 启动时会自动加载 `.env`，且不会覆盖终端中已经设置的同名系统环境变量。

### 2. 推荐默认配置（`.env.example` 已预填）

| 环境变量 | 默认推荐值 | 作用说明 |
| --- | --- | --- |
| `MINE_URL` | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | OpenAI Chat Completions 兼容接口地址 |
| `MINE_API_KEY` | `sk-请替换为你的阿里云百炼Key` | API 密钥（同一服务商只需填一个 Key） |
| `MINE_ROUTER_MODEL` | `qwen3.8-max` | Agent 1 · Step 1A 场景路由模型 |
| `MINE_VISION_MODEL` | `qwen3.8-max` | Agent 1 · Step 1B 专科视觉审查与 `bboxes` 定位模型 |
| `MINE_DISPATCH_MODEL` | `qwen-plus` | Agent 2 值班派单与升级通知模型 |
| `MINE_DISABLE_THINKING` | `1` | 透传 `enable_thinking=False`，避免推理型多模态模型长思考超时（实测 `qwen3.8-max` 单次路由提速约 **6×**） |
| `MINE_MAX_EDGE` | `1008` | 本地按 Qwen-VL `28×28` Patch 对齐缩放长边（60 图实测视觉 Token **−73.6%**） |
| `MINE_TIMEOUT` | `90` | 单次模型请求超时时间（秒） |
| `MINE_JSON_MODE` | （可选 `1`） | 若服务商支持强制 JSON 输出模式，可设为 `1` |

### 3. 分角色跨平台配置（可选）
- 若路由、视觉审查与派单希望分别使用不同服务商或不同 Key，可独立覆盖：
  - `MINE_ROUTER_URL` / `MINE_ROUTER_MODEL` / `MINE_ROUTER_API_KEY`
  - `MINE_VISION_URL` / `MINE_VISION_MODEL` / `MINE_VISION_API_KEY`
  - `MINE_DISPATCH_URL` / `MINE_DISPATCH_MODEL` / `MINE_DISPATCH_API_KEY`
- 未设置 `MINE_*` 变量时，后端向后兼容旧版 `NVIDIA_NIM_API_KEY`。

### 4. 修改后的生效方式
- 修改 **`.env`、`risks.json`、`app.py` 或 `preprocess.py`** 后，必须关闭旧终端并**重新启动 `start.bat`**（或重跑 `python app.py`）。
- 修改前端 `web/` 文件后，在浏览器按 **`Ctrl + F5`** 强制刷新。

---

## 使用说明与注意事项

### 1. 官方风险定义（`risks.json`）
- 已按官方 `风险列表.xls` 完整配置 `R01–R08`（大块煤 `R01–R02`、护帮板 `R03–R05`、矿工行为 `R06–R08`），包含正例特征、排除情况与所需职责。

### 2. 监控图像输入与前处理
- 支持 **「选择图片文件」**（单选/多选）与 **「选择文件夹」** 互斥切换；文件夹内若混入非图片文件（如 `.csv`、`.xls`），前端会自动提示并忽略，正常扫描其中全部图片（`jpg / jpeg / png / webp / bmp`）。
- 单次请求上传总大小 `< 20 MiB`，单张图像最多 `2500` 万像素。
- `preprocess.py` 会自动对低照度/矿灯逆光帧执行 LAB `L` 通道 CLAHE 均衡并做 `28×28` Patch 对齐；纯黑/纯白无纹理坏帧（`std_luma < 4.0`）会在本地短路拦截，不消耗 API。

### 3. 值班表 CSV 规范
- 支持 `UTF-8`（含 BOM）与 `GB18030` 编码；日期兼容 `YYYY-MM-DD` 与 `YYYY/MM/DD`。
- 必需列名：`生效日期,员工编号,姓名,工作职责,所属部门,上级部门,是否今日值班`；值班标记支持 `是/否`、`1/0`、`true/false`、`值班/休息`；同日员工编号必须唯一。
- 上传后前端自动调用 `/roster/preview` 识别日期并汇总在班/休班及缺岗角色。
- 职责匹配同时检索 **`工作职责 + 所属部门`**（例如 `班组长` 可匹配 `一班班组长`）；应急值班岗位的职责或部门须包含 **`应急`** 二字。

### 4. 总线仲裁、多职责协同派单与 Todo 排队
- **两阶段批处理**：阶段 1 逐图完成视觉采集（`/scan` `skip_dispatch=1`），阶段 2 由 `POST /batch/arbitrate` 执行**总线仲裁**：同类去重（多张同编码合并为 1 条主工单，拦截重复派单）、近类升级（`R01+R02 → R02`、`R03+R04 → R05`）与全局优先级抢占（`高风险 > 中风险`）。
- **多职责全落位（严格对照 `风险列表.xls`，不改 `值班表.csv`）**：
  1. 空闲专责直派（`专责派单`）；
  2. 职责全员缺岗 → 通知其对应上级部门（如 `生产部`）+ 派给在班应急人员顶岗（`缺岗·应急兜底` / `缺岗·应急排队`）；
  3. 专责满载 → 优先空闲应急分流并通知上级部门（`专责满载·应急分流`）；若应急也满载则按最小负载**排入 Todo 队列排队处理**（`人手满载·排队处理`，高危自动插队）；
  4. 无任何可用人员时转人工处理。
- **双视图看板**：支持一键切换 **`监控事件与复核`**（含合并证据图切换与存疑二元仲裁）与 **`派单总览 · 人员 Todo`**（3 分类：`有单执行中` 支持实时 `标记完成` 顺延队列 / `在班空闲` / `休班与部门通知`）。

### 5. 存疑二元人工仲裁规则
- **AI 判定明确**的结果（正常、高/中风险、应急兜底、满载升级）直接由 Agent 2 自动派单，**不显示仲裁按钮**；
- 仅对 **`uncertain=true`、`confidence="low"` 或分析失败**的样例触发 **`存疑待仲裁`**（且存疑帧在 `/scan` 暂缓提前派单，保留 `bboxes` 供对照）；
- 在主从工作台右侧直接对照 **`AI 标注图` ｜ `原始事件图`**（支持「提亮暗部」与全屏放大，左侧列表支持 `↑ / ↓` 秒切），人工只需二选一：
  - **`有问题 · 自动派单`**（选择 `R01–R08`，附官方正例/排除/职责对照，提交后自动派单）；
  - **`没问题（无隐患）`**（直接归档为无隐患，不派单）。

### 6. 缓存、历史工单与数据合规
- 视觉识别结果按精确 **`SHA-256 + 风险项 + 模型 + Prompt/前处理版本 + 分辨率 + 增强开关`** 缓存在本地 SQLite（`vision_cache`）；若需强制重新调用模型，请勾选界面上的 **「忽略本地缓存，重新调用识别」**。
- 在线工单、值班快照与仲裁审计均保存在本机 `orders.sqlite`（已 `.gitignore`），**不会向外部人员发送真实通知**。
- 在线分析会将监控图像与候选员工编号、岗位、部门等信息发送至所配 API 服务商，请仅使用课程授权数据；若遇 `HTTPError 404/503`，请检查 `.env` 中所选模型名是否在账号下可用或稍后重试。

---

## 接口、测试与基准评测

### 核心后端接口（POST 接口均校验请求头 `X-Mine: 1`）
- `GET /config` — 返回当前模型配置状态、版本号与官方 `R01–R08` 风险定义
- `GET /orders` — 读取本地 `orders.sqlite` 历史工单与仲裁状态
- `POST /roster/preview` — 解析值班表 CSV，返回日期、缺岗摘要与全员快照
- `POST /scan` — 执行前处理、两阶段 Agent 1 识别与可选单图派单（批处理时传 `skip_dispatch=1`）
- `POST /batch/arbitrate` — 执行批次总线仲裁（去重/近类合并/优先级抢占）、多职责全落位派单与 Todo 队列生成，返回 3 分类人员总览与部门通知汇总
- `POST /arbitrate` — 提交存疑人工仲裁审计记录（模拟模式不落库）

### 离线回归验证
```powershell
.\.venv\Scripts\python.exe -m unittest -v test_app.py   # 17/17 单元测试
.\.venv\Scripts\python.exe check_cases.py                # 28 个离线派单用例
node --check web\main.js                                 # 前端脚本语法校验
```

### 在线基准评测（可选）
```powershell
# 可通过参数或环境变量 MINE_DATASET_DIR / MINE_ROSTER_CSV 指定本地数据集与值班表路径
.\.venv\Scripts\python.exe eval_benchmark.py --check-api
.\.venv\Scripts\python.exe eval_benchmark.py --smoke
.\.venv\Scripts\python.exe eval_benchmark.py --dataset <数据集目录> --roster <值班表.csv>
```

---

## DsLMF+ 样例数据来源

仓库保留了 [Yang 等的 Figshare 数据](https://doi.org/10.6084/m9.figshare.22654945.v1)（CC0）中煤矿人员 COCO 子集第 1–9 张原图（`web/samples/`）及 [14 个人员框](web/samples/labels.json)，原始核验静态页保留在 `web/data.html`（已从主界面右上角移除，直接访问 `/data.html` 仍可打开）。注：原始人员框仅作示例与可视化验证，不代表正式违规标签。
