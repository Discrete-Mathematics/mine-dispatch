# 井下违规隐患智能派单系统

## 答辩与报告

- [答辩 PPT（含备注）](docs/defense.pptx) · [PDF 预览](docs/defense.pdf) · [逐页讲稿](docs/talk.md)
- [46 秒字幕演示视频（下载播放）](docs/demo.mp4)
- [个人技术报告 Word](docs/report.docx) · [报告 PDF](docs/report.pdf)
- [24 个离线派单用例](docs/cases.json)，在项目根目录运行 `python check_cases.py` 复现。仅检验规则，不计作在线模型成绩。

## DsLMF+ 原始数据核验

启动后选择“查看 DsLMF+ 原始标注”。仓库收录 [Yang 等的 Figshare 数据](https://doi.org/10.6084/m9.figshare.22654945.v1)（CC0）中煤矿人员 COCO 训练子集 train2017 的第 1 至 9 张原图及 [14 个人员框](web/samples/labels.json)。从原始 instances_train2017.json 按 image_id 筛选，保留原始编号。图片位于 web/samples，可直接选作在线输入。

[原始论文](https://doi.org/10.1038/s41597-023-02322-9) 的六类任务及表 4 的八种行为不提供课程编号映射。人员框不能充当违规标签。当前未找到公开的课程正式风险对照表。默认服务联调返回 HTTP 503，在线解析成功率和派单准确率待独立评测。

专业综合设计 · 进阶题三。Flask 提供 JSON 接口和静态文件，web 目录为独立 HTML / JS 前端。仅供本地课程实验，真实隐患须由专业人员复核。

## 运行

使用 Python 3.12，Windows 双击 start.bat，或在项目目录执行

```shell
python -m pip install -r requirements.txt
python app.py
```

访问 http://127.0.0.1:5080 。点“试跑模拟样例”无需密钥。默认全选时，模拟 R01 分给林立，R06 的消防员休息，转周安应急值班，第三张无命中。模拟仅按内置文件名触发，不写入数据库。

## 在线分析

后端默认读取 NVIDIA_NIM_API_KEY，使用 NVIDIA 托管的多模态模型。也可以在 PowerShell 当前进程中配置兼容 Chat Completions、支持 image_url 数据 URI 的服务，再运行 python app.py。

```powershell
$env:MINE_URL = 'https://你的服务域名/v1/chat/completions'
$env:MINE_MODEL = '服务商的多模态模型编号'
$env:MINE_API_KEY = Read-Host 'API key' -MaskInput
python app.py
```

以上密钥输入命令需要 PowerShell 7。更换服务时同时设置三个变量。仅使用获授权的数据，图片和候选员工编号、岗位、部门将传给模型。前端不接触密钥。

1. 按课程风险清单修改 risks.json 的名称、等级及职责关键词（用 | 分隔），重启服务。仓库内为示例映射，仅附 DsLMF+ 样本。
2. 下载模板，按所选日期填写 CSV，支持 UTF-8 或 GB18030，日期 YYYY-MM-DD，值班填是或否。应急岗位职责或部门需包含“应急”。同日员工编号唯一。
3. 选图片文件夹、CSV 和风险项，开始在线分析。单次图片与表格合计小于 20 MiB，图片最多 2500 万像素。每张图片独立请求，重复运行会生成新工单。
4. 展开 JSON 检查模型输出和最终分配。导出本批次结果。历史工单读取本机 orders.sqlite，仅保存已分配的在线工单，不向外部人员发送通知。

## 处理逻辑与验证

POST /scan 接收 image、csv、day、重复的 code 和 mode，要求 X-Mine 请求头为 1。Agent 1 输出 risks、uncertain，非法结构重试一次，失败标记复核。同图同编码合并。命中才调用 Agent 2，优先限制在职责关键词匹配的当班人员中，否则让模型从全体当班人员语义匹配。无有效人选时按专责、应急次序兜底，均无人则留待人工。语义匹配需复核。GET /config 返回清单，GET /orders 返回本地工单。

运行 python -m unittest -v 检查离线逻辑。在线接口出现 HTTPError 503 时请稍后重试或换用可用服务。建议按独立标注逐条核对导出结果，分别统计两个 Agent 有效结构化响应数占调用数的比例（计入重试），以及正确派单数占应派风险数的比例，漏派计错，单列应急场景。题设目标分别为 85% 和 80%，模拟测试不能证明达标。
