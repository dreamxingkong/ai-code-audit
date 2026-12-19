# AI Code Audit

调用多个 AI 模型协同审查当前文件的代码安全性，汇总综合风险评分，在 Webview 面板按模型分组展示，并把漏洞高亮到编辑器里。除内置 OpenAI、Claude、GLM 外，还可添加任意 OpenAI / Claude 兼容 API 路由。

## 功能特性

- **多模型协同**：并行调用已启用的模型独立审查，单个失败不影响整体
- **灵活路由**：可添加不限数量的兼容供应商，自定义 Base URL、请求路径、模型名与密钥，并通过开关切换参与审查的路由
- **统一提示词**：各模型收到同一段 system prompt，输出统一 JSON（`vulnerabilities[]: type / line / severity / suggestion` + `summary`）
- **综合风险评分**：跨模型聚类合并（类型 + 行号±2），交叉确认标记，按 high -25 / medium -10 / low -4 扣分，0–100 分
- **编辑器高亮**：诊断集合（Error/Warning/Information 波浪线，悬停看详情）+ 三色半透明行背景（红/橙/黄），重审/关文件自动清理
- **现代化配置界面**：卡片式 Webview，全量 `--vscode-*` 主题变量，自动适配亮/暗主题
- **密钥安全**：仅存 `vscode.SecretStorage`（Windows 凭据管理器 / macOS Keychain），绝不硬编码、不落盘、不进日志

## 目录结构

```
ai-code-audit/
├── package.json            # 命令、菜单、配置声明
├── tsconfig.json
├── src/
│   ├── extension.ts        # 主入口：注册命令与事件
│   ├── types.ts            # 公共类型
│   ├── prompts.ts          # 统一 system prompt + JSON 提取
│   ├── http.ts             # 零依赖 HTTPS JSON POST（node:https）
│   ├── secrets.ts          # SecretStorage 密钥管理
│   ├── auditService.ts     # Promise.allSettled 并行调度
│   ├── report.ts           # 聚类合并 + 综合评分
│   ├── highlight.ts        # 诊断 + 装饰器高亮 + 清理
│   ├── configPanel.ts      # 现代化配置界面（Webview）
│   ├── reportPanel.ts      # 审查报告面板（Webview）
│   └── auditors/
│       ├── auditor.ts      # interface Auditor + 归一化
│       ├── openai.ts       # POST /chat/completions（Bearer）
│       ├── claude.ts       # POST /v1/messages（x-api-key）
│       └── glm.ts          # 智谱开放平台（OpenAI 兼容）
└── README.md
```

## 安装依赖

```bash
cd ai-code-audit
npm install
```

## 编译

```bash
npm run compile        # 一次性编译到 out/
npm run watch          # 开发时监听
```

调试：VS Code 打开本文件夹按 **F5**，会启动一个加载了本插件的「扩展开发宿主」窗口。

## 打包（vsce package）

```bash
npm install -g @vscode/vsce
```

先在 `package.json` 中把 `publisher` 改成你自己的发布者 ID（以及 `repository`），然后：

```bash
vsce package
```

得到 `ai-code-audit-0.2.0.vsix`。

## 安装到 VS Code

**方式一（GUI）**：扩展面板右上角 `…` → **从 VSIX 安装…** → 选择生成的 `.vsix`。

**方式二（命令行）**：

```bash
code --install-extension ai-code-audit-0.2.0.vsix
```

## 使用方法

1. **配置路由与密钥**：命令面板（Ctrl+Shift+P）→ `AI Code Audit: 打开配置界面`。点击「添加供应商」，设置唯一 ID、显示名、Base URL、模型名、协议格式和请求路径；然后在对应卡片中保存 API Key。常见兼容服务（如 DeepSeek、Kimi、通义千问、OpenRouter 及自建网关）可使用 OpenAI 格式；兼容 Anthropic Messages API 的服务可选 Claude 格式。密钥只保存在 SecretStorage。
2. **切换参与路由**：配置界面顶部的开关控制每个模型是否参与下一次审查，可同时启用多个路由，也可只启用一个。
3. **发起审查**：打开代码文件 → 右键菜单「AI 协同安全审查当前文件」，或命令面板执行同名命令。
4. **查看结果**：右侧自动弹出报告面板（评分环 + 聚合问题 + 各模型明细）；编辑器内漏洞行被标色，悬停显示 `【模型名】漏洞类型：修复建议`，问题面板（Ctrl+Shift+M）可见诊断。
5. **再次审查/关闭文件**：自动清除上一次的诊断与高亮，不堆叠。

## 配置项

| 配置 | 默认值 | 说明 |
|---|---|---|
| `aiCodeAudit.enabledProviders` | 全部三个 | 参与审查的模型 |
| `aiCodeAudit.customProviders` | `[]` | 自定义路由列表；每项可配置 `id`、`displayName`、`baseUrl`、`endpointPath`、`model`、`format` |
| `aiCodeAudit.openai.model` | `gpt-4o-mini` | OpenAI 模型名 |
| `aiCodeAudit.openai.baseUrl` | `https://api.openai.com/v1` | 可换兼容端点/代理 |
| `aiCodeAudit.claude.model` | `claude-3-5-sonnet-latest` | Claude 模型名 |
| `aiCodeAudit.claude.baseUrl` | `https://api.anthropic.com` | 可换代理 |
| `aiCodeAudit.glm.model` | `glm-4-flash` | 智谱模型名 |
| `aiCodeAudit.glm.baseUrl` | `https://open.bigmodel.cn/api/paas/v4` | 智谱 API 地址 |
| `aiCodeAudit.timeoutSeconds` | `60` | 单模型请求超时 |

## 密钥安全说明

- API Key 只通过 `context.secrets`（SecretStorage）读写，由操作系统加密存储
- 录入使用 `password: true` 输入框；配置界面只显示「已配置/未配置」状态点，密钥永不回显
- 密钥不写入任何 `.ts`/`.js`/`package.json`，不进 OutputChannel、报告或错误消息
- 网络请求仅走 HTTPS（`node:https`），无任何第三方运行时依赖、无遥测

## 常见问题

- **提示鉴权失败（HTTP 401/403）**：API Key 不对或已过期，到配置界面重新保存
- **请求超时**：调大 `aiCodeAudit.timeoutSeconds`，或检查网络/代理
- **想用代理或中转**：直接修改对应模型的 `baseUrl`
- **接入其他供应商**：使用配置界面的「添加供应商」，选择其兼容协议并配置 Base URL 与请求路径；仅支持 HTTPS，协议需兼容 OpenAI Chat Completions 或 Anthropic Messages API
- **看不到高亮**：确认审查完成弹出过报告面板；重新触发一次审查会刷新
