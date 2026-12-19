/**
 * AI Code Audit — 现代化配置界面（Webview）
 * 卡片式布局，全量使用 --vscode-* 主题变量，自动适配亮/暗主题。
 * 内置供应商固定展示（可禁用、不可删除）；自定义供应商来自设置 aiCodeAudit.customProviders，
 * 支持面板内「添加供应商」向导与卡片「删除」按钮。
 * 密钥仅在输入框 → postMessage → SecretStorage 之间流转：
 * 状态回传只含「已配置/未配置」布尔值，密钥永不回显。
 */

import * as vscode from 'vscode';
import { SecretManager } from './secrets';
import { PROVIDERS, isProviderId } from './auditors/auditor';
import {
  isValidCustomId,
  isValidEndpointPath,
  normalizeCustomProviders,
  type CustomProviderConfig,
  type ProviderFormat
} from './auditors/generic';

const BUILTIN_IDS: readonly string[] = PROVIDERS.map((p) => p.id);

interface ProviderState {
  id: string;
  name: string;
  hasKey: boolean;
  model: string;
  baseUrl: string;
  enabled: boolean;
  /** 内置供应商 true；自定义供应商 false */
  builtin: boolean;
  /** 自定义供应商的接口格式（openai | claude），仅展示用 */
  format?: string;
  endpointPath?: string;
}

interface ConfigSnapshot {
  providers: ProviderState[];
  timeoutSeconds: number;
}

interface InboundMessage {
  command: string;
  provider?: string;
  key?: string;
  configKey?: string;
  value?: unknown;
}

export class ConfigPanel implements vscode.Disposable {
  private static current: ConfigPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  /** 上次推送的供应商 id 签名：仅当 id 列表变化时让前端整体重建（避免输入框失焦） */
  private lastIdSignature: string | undefined;

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly secrets: SecretManager
  ) {
    this.panel = panel;
    this.panel.webview.options = { enableScripts: true };
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m) => void this.onMessage(m), undefined, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    void this.pushState();
  }

  static show(secrets: SecretManager): void {
    if (ConfigPanel.current) {
      ConfigPanel.current.panel.reveal(vscode.ViewColumn.Active);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'aiCodeAuditConfig',
      'AI Code Audit 配置',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    ConfigPanel.current = new ConfigPanel(panel, secrets);
  }

  private async readEnabled(): Promise<string[]> {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const raw = cfg.get<string[]>('enabledProviders', []);
    return raw.map((v) => String(v).trim().toLowerCase());
  }

  private async readCustom(): Promise<CustomProviderConfig[]> {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    return normalizeCustomProviders(cfg.get<unknown>('customProviders', []));
  }

  private async snapshot(): Promise<ConfigSnapshot> {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const enabled = await this.readEnabled();
    const custom = await this.readCustom();
    const status = await this.secrets.statusMap([...BUILTIN_IDS, ...custom.map((c) => c.id)]);

    const builtinProviders: ProviderState[] = PROVIDERS.map((p) => ({
      id: p.id,
      name: p.displayName,
      hasKey: status[p.id] === true,
      model: String(cfg.get(`${p.id}.model`, '')),
      baseUrl: String(cfg.get(`${p.id}.baseUrl`, '')),
      enabled: enabled.includes(p.id),
      builtin: true
    }));

    const customProviders: ProviderState[] = custom.map((c) => ({
      id: c.id,
      name: c.displayName,
      hasKey: status[c.id] === true,
      model: c.model,
      baseUrl: c.baseUrl,
      endpointPath: c.endpointPath,
      enabled: enabled.includes(c.id),
      builtin: false,
      format: c.format
    }));

    return {
      timeoutSeconds: Number(cfg.get('timeoutSeconds', 60)) || 60,
      providers: [...builtinProviders, ...customProviders]
    };
  }

  private async pushState(): Promise<void> {
    const data = await this.snapshot();
    const signature = data.providers.map((p) => p.id).join('|');
    const rebuild = signature !== this.lastIdSignature;
    this.lastIdSignature = signature;
    await this.panel.webview.postMessage({ command: 'state', data, rebuild });
  }

  private async onMessage(m: InboundMessage): Promise<void> {
    switch (m.command) {
      case 'saveKey': {
        if (m.provider && typeof m.key === 'string' && m.key.trim()) {
          await this.secrets.setKey(m.provider, m.key.trim());
        }
        break;
      }
      case 'clearKey': {
        if (m.provider) {
          await this.secrets.clearKey(m.provider);
        }
        break;
      }
      case 'setConfig': {
        await this.setConfig(m);
        break;
      }
      case 'addProvider': {
        await this.addProviderFlow();
        break;
      }
      case 'deleteProvider': {
        if (m.provider) {
          await this.deleteProviderFlow(m.provider);
        }
        break;
      }
      default:
        break;
    }
    await this.pushState();
  }

  private async setConfig(m: InboundMessage): Promise<void> {
    if (!m.configKey) {
      return;
    }
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const key = m.configKey;
    if (key === 'timeoutSeconds') {
      const n = Math.max(5, Math.min(300, Number(m.value) || 60));
      await cfg.update(key, n, vscode.ConfigurationTarget.Global);
    } else if (key === 'enabledProviders') {
      const arr = Array.isArray(m.value) ? m.value.map(String) : [];
      await cfg.update(key, arr, vscode.ConfigurationTarget.Global);
    } else if (isProviderId(key.split('.')[0]) && /\.(model|baseUrl)$/.test(key)) {
      // 仅内置供应商的 model / baseUrl 走独立设置项，其他键一律忽略
      await cfg.update(key, String(m.value ?? ''), vscode.ConfigurationTarget.Global);
    }
  }

  /** 「添加供应商」：收集路由参数与 API 兼容格式，写入 customProviders */
  private async addProviderFlow(): Promise<void> {
    const existing = await this.readCustom();

    const id = (
      await vscode.window.showInputBox({
        prompt: '供应商 ID（小写字母开头，仅小写字母与数字，如 deepseek）',
        placeHolder: 'deepseek',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const s = v.trim();
          if (!isValidCustomId(s)) {
            return 'ID 必须以小写字母开头，且只含小写字母与数字';
          }
          if (isProviderId(s)) {
            return '该 ID 与内置供应商冲突，请换一个';
          }
          if (existing.some((p) => p.id === s)) {
            return '该 ID 已存在';
          }
          return undefined;
        }
      })
    )?.trim();
    if (!id) {
      return;
    }

    const displayName = (
      await vscode.window.showInputBox({
        prompt: '显示名称（如 DeepSeek）',
        placeHolder: 'DeepSeek',
        ignoreFocusOut: true,
        validateInput: (v) => (v.trim() ? undefined : '显示名称不能为空')
      })
    )?.trim();
    if (!displayName) {
      return;
    }

    const baseUrl = (
      await vscode.window.showInputBox({
        prompt: 'API 地址（Base URL，需 HTTPS，如 https://api.deepseek.com/v1）',
        placeHolder: 'https://api.deepseek.com/v1',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const s = v.trim();
          if (!s) {
            return 'API 地址不能为空';
          }
          if (!/^https:\/\//i.test(s)) {
            return '仅支持 HTTPS 端点，请以 https:// 开头';
          }
          return undefined;
        }
      })
    )?.trim();
    if (!baseUrl) {
      return;
    }

    const model = (
      await vscode.window.showInputBox({
        prompt: '模型名（如 deepseek-chat）',
        placeHolder: 'deepseek-chat',
        ignoreFocusOut: true,
        validateInput: (v) => (v.trim() ? undefined : '模型名不能为空')
      })
    )?.trim();
    if (!model) {
      return;
    }

    const formatPick = await vscode.window.showQuickPick(
      [
        { label: 'openai', description: 'OpenAI 兼容：POST {baseUrl}/chat/completions（Bearer 鉴权）' },
        { label: 'claude', description: 'Claude 兼容：POST {baseUrl}/v1/messages（x-api-key 鉴权）' }
      ],
      { placeHolder: '接口格式（format）', ignoreFocusOut: true }
    );
    if (!formatPick) {
      return;
    }
    const format: ProviderFormat = formatPick.label === 'claude' ? 'claude' : 'openai';
    const defaultEndpointPath = format === 'claude' ? '/v1/messages' : '/chat/completions';
    const endpointPath = (
      await vscode.window.showInputBox({
        prompt: 'API 请求路径（相对于 Base URL；支持自定义兼容端点）',
        placeHolder: defaultEndpointPath,
        value: defaultEndpointPath,
        ignoreFocusOut: true,
        validateInput: (v) =>
          isValidEndpointPath(v.trim()) ? undefined : '路径必须以 / 开头，且不能包含查询参数或 ..'
      })
    )?.trim();
    if (!endpointPath) {
      return;
    }

    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const currentVal = cfg.get<unknown>('customProviders', []);
    const current = Array.isArray(currentVal) ? currentVal : [];
    const entry: CustomProviderConfig = { id, displayName, baseUrl, endpointPath, model, format };
    await cfg.update('customProviders', [...current, entry], vscode.ConfigurationTarget.Global);
    void vscode.window.showInformationMessage(
      `已添加自定义供应商「${displayName}」，在卡片中录入 API Key 并打开顶部开关即可参与审查`
    );
  }

  /** 「删除供应商」：从 customProviders 与 enabledProviders 移除该 id，并清除其密钥 */
  private async deleteProviderFlow(id: string): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const target = (await this.readCustom()).find((c) => c.id === id);
    if (!target) {
      return;
    }
    const answer = await vscode.window.showWarningMessage(
      `删除自定义供应商「${target.displayName}」？将同时清除其已保存的 API Key。`,
      { modal: true },
      '删除'
    );
    if (answer !== '删除') {
      return;
    }

    // 1) 从 aiCodeAudit.customProviders 移除（其余条目保持原样）
    const rawVal: unknown = cfg.get<unknown>('customProviders', []);
    if (Array.isArray(rawVal)) {
      const kept = rawVal.filter(
        (item) =>
          !(typeof item === 'object' && item !== null && (item as { id?: unknown }).id === id)
      );
      await cfg.update('customProviders', kept, vscode.ConfigurationTarget.Global);
    }

    // 2) 从 aiCodeAudit.enabledProviders 移除该 id
    const enabled = cfg.get<string[]>('enabledProviders', []);
    const keptEnabled = enabled.filter((v) => String(v).trim().toLowerCase() !== id);
    if (keptEnabled.length !== enabled.length) {
      await cfg.update('enabledProviders', keptEnabled, vscode.ConfigurationTarget.Global);
    }

    // 3) 清除 SecretStorage 中的密钥（SecretManager → aiCodeAudit.custom.<id>）
    await this.secrets.clearKey(id);

    void vscode.window.showInformationMessage(`已删除自定义供应商「${target.displayName}」`);
  }

  dispose(): void {
    if (ConfigPanel.current === this) {
      ConfigPanel.current = undefined;
    }
    this.panel.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  // ———— HTML ————

  private html(): string {
    const nonce = Array.from({ length: 16 }, () =>
      Math.floor(Math.random() * 256).toString(16).padStart(2, '0')
    ).join('');
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 16px 20px 40px;
    font-size: var(--vscode-font-size, 13px);
  }
  h1 { font-size: 17px; font-weight: 600; margin: 0 0 4px; }
  .sub { color: var(--vscode-descriptionForeground); margin-bottom: 20px; }
  h2 { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em;
       color: var(--vscode-descriptionForeground); margin: 24px 0 8px; }
  .section-head { display: flex; align-items: center; justify-content: space-between;
       gap: 8px; margin: 24px 0 8px; }
  .section-head h2 { margin: 0; }
  .card {
    border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35));
    border-radius: 8px; padding: 14px 16px; margin-bottom: 12px;
    background: var(--vscode-editorWidget-background, transparent);
  }
  .card-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
  .card-title { font-weight: 600; font-size: 14px; flex: 1; }
  .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
  .dot.ok { background: var(--vscode-charts-green, #4fbf7a); }
  .dot.no { background: var(--vscode-charts-red, #e05a5a); }
  .status { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
  label.field { display: flex; flex-direction: column; gap: 4px; flex: 1; font-size: 12px;
       color: var(--vscode-descriptionForeground); }
  input[type=password], input[type=text], input[type=number] {
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 4px;
    padding: 5px 8px; outline: none; width: 100%; box-sizing: border-box;
    font-family: var(--vscode-editor-font-family); }
  input:focus { border-color: var(--vscode-focusBorder); }
  button {
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    border: none; border-radius: 3px; padding: 5px 12px; cursor: pointer; white-space: nowrap; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground); }
  button.secondary:hover { filter: brightness(1.15); }
  button.danger { background: transparent; color: var(--vscode-errorForeground, #e05a5a);
    border: 1px solid var(--vscode-errorForeground, #e05a5a); padding: 2px 10px; font-size: 12px; }
  button.danger:hover { filter: brightness(1.15); background: rgba(224,90,90,.12); }
  .switch { position: relative; width: 34px; height: 18px; flex: none; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider { position: absolute; inset: 0; border-radius: 9px; cursor: pointer;
    background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); transition: .15s; }
  .slider:before { content: ""; position: absolute; width: 12px; height: 12px; left: 2px; top: 2px;
    border-radius: 50%; background: var(--vscode-descriptionForeground); transition: .15s; }
  .switch input:checked + .slider { background: var(--vscode-button-background); }
  .switch input:checked + .slider:before { transform: translateX(16px); background: var(--vscode-button-foreground); }
  .global { display: flex; flex-wrap: wrap; gap: 20px; align-items: center; }
  .global .row { margin: 0; gap: 10px; }
  .hint { color: var(--vscode-descriptionForeground); font-size: 12px; margin-top: 6px; }
  .meta-line { color: var(--vscode-descriptionForeground); font-size: 12px; }
</style>
</head>
<body>
  <h1>AI Code Audit 配置</h1>
  <div class="sub">管理各模型的 API Key、模型名与 API 地址。密钥存储在操作系统凭据管理器中（SecretStorage），绝不写入文件或日志。内置供应商固定提供、不可删除；自定义供应商可添加、禁用与删除。</div>

  <h2>参与审查的模型</h2>
  <div class="card global" id="global"></div>

  <h2>模型与密钥</h2>
  <div id="builtin-cards"></div>

  <div class="section-head">
    <h2>自定义供应商</h2>
    <button class="secondary" id="add-provider">＋ 添加供应商</button>
  </div>
  <div id="custom-cards"></div>
  <div class="hint">自定义供应商以 JSON 数组形式保存在设置 aiCodeAudit.customProviders 中，密钥存储键为 aiCodeAudit.custom.&lt;id&gt;。可设置兼容协议、Base URL 与具体请求路径；通过顶部开关选择参与审查的路由。</div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.command !== 'state') { return; }
    if (msg.rebuild) { renderGlobal(msg.data); renderCards(msg.data); }
    else { updateStatus(msg.data); }
  });

  function renderGlobal(data) {
    const g = document.getElementById('global');
    const checks = data.providers.map((p) =>
      '<label class="row"><span class="switch"><input type="checkbox" data-provider="' + p.id + '"' +
      (p.enabled ? ' checked' : '') + '><span class="slider"></span></span><span>' + esc(p.name) + '</span></label>'
    ).join('');
    g.innerHTML = checks +
      '<label class="row">超时(秒) <input type="number" id="timeout" min="5" max="300" value="' +
      data.timeoutSeconds + '" style="width:90px"></label>';
    g.querySelectorAll('input[type=checkbox]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const ids = Array.from(g.querySelectorAll('input[type=checkbox]:checked')).map((x) => x.dataset.provider);
        vscode.postMessage({ command: 'setConfig', configKey: 'enabledProviders', value: ids });
      });
    });
    g.querySelector('#timeout').addEventListener('change', (ev) => {
      vscode.postMessage({ command: 'setConfig', configKey: 'timeoutSeconds', value: ev.target.value });
    });
  }

  function builtinCard(p) {
    return '<div class="card" data-card="' + p.id + '">' +
      '<div class="card-head"><span class="dot ' + (p.hasKey ? 'ok' : 'no') + '" data-dot="' + p.id + '"></span>' +
        '<span class="card-title">' + esc(p.name) + '</span>' +
        '<span class="status" data-status="' + p.id + '">' + (p.hasKey ? '已配置' : '未配置') + '</span></div>' +
      '<div class="row"><label class="field">API Key（密码输入，不回显）' +
        '<input type="password" id="key-' + p.id + '" placeholder="sk-..." autocomplete="off"></label>' +
        '<button data-save="' + p.id + '">保存</button>' +
        '<button class="secondary" data-clear="' + p.id + '">清除</button></div>' +
      '<div class="row"><label class="field">模型名' +
        '<input type="text" data-cfg="' + p.id + '.model" value="' + esc(p.model) + '"></label>' +
        '<label class="field">API 地址（Base URL）' +
        '<input type="text" data-cfg="' + p.id + '.baseUrl" value="' + esc(p.baseUrl) + '"></label></div>' +
      '</div>';
  }

  function customCard(p) {
    return '<div class="card" data-card="' + p.id + '">' +
      '<div class="card-head"><span class="dot ' + (p.hasKey ? 'ok' : 'no') + '" data-dot="' + p.id + '"></span>' +
        '<span class="card-title">' + esc(p.name) + '</span>' +
        '<span class="status" data-status="' + p.id + '">' + (p.hasKey ? '已配置' : '未配置') + '</span>' +
        '<button class="danger" data-del="' + p.id + '">删除</button></div>' +
      '<div class="row"><label class="field">API Key（密码输入，不回显）' +
        '<input type="password" id="key-' + p.id + '" placeholder="API Key" autocomplete="off"></label>' +
        '<button data-save="' + p.id + '">保存</button>' +
        '<button class="secondary" data-clear="' + p.id + '">清除</button></div>' +
      '<div class="meta-line">模型 ' + esc(p.model || '—') + ' · ' + esc(p.baseUrl || '—') +
        esc(p.endpointPath || '') +
        ' · ' + esc(p.format || 'openai') + ' 格式 · id: ' + esc(p.id) + '</div>' +
      '</div>';
  }

  function wireCardHandlers(root) {
    root.querySelectorAll('button[data-save]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.save;
        const input = document.getElementById('key-' + id);
        if (input.value.trim()) {
          vscode.postMessage({ command: 'saveKey', provider: id, key: input.value });
          input.value = '';
        }
      });
    });
    root.querySelectorAll('button[data-clear]').forEach((btn) => {
      btn.addEventListener('click', () =>
        vscode.postMessage({ command: 'clearKey', provider: btn.dataset.clear }));
    });
    root.querySelectorAll('button[data-del]').forEach((btn) => {
      btn.addEventListener('click', () =>
        vscode.postMessage({ command: 'deleteProvider', provider: btn.dataset.del }));
    });
    const cfgChange = debounce((el) =>
      vscode.postMessage({ command: 'setConfig', configKey: el.dataset.cfg, value: el.value }), 600);
    root.querySelectorAll('input[data-cfg]').forEach((el) =>
      el.addEventListener('change', () => cfgChange(el)));
  }

  function renderCards(data) {
    const builtinRoot = document.getElementById('builtin-cards');
    const customRoot = document.getElementById('custom-cards');
    const builtin = data.providers.filter((p) => p.builtin);
    const custom = data.providers.filter((p) => !p.builtin);
    builtinRoot.innerHTML = builtin.map(builtinCard).join('');
    customRoot.innerHTML = custom.map(customCard).join('') ||
      '<div class="hint">还没有自定义供应商。点击上方「＋ 添加供应商」接入任意 OpenAI / Claude 兼容端点（如 DeepSeek、Kimi、通义千问、OpenRouter 或自建网关等）。</div>';
    wireCardHandlers(builtinRoot);
    wireCardHandlers(customRoot);
  }

  function updateStatus(data) {
    for (const p of data.providers) {
      const dot = document.querySelector('[data-dot="' + p.id + '"]');
      const st = document.querySelector('[data-status="' + p.id + '"]');
      if (dot) { dot.className = 'dot ' + (p.hasKey ? 'ok' : 'no'); }
      if (st) { st.textContent = p.hasKey ? '已配置' : '未配置'; }
    }
  }

  document.getElementById('add-provider').addEventListener('click', () => {
    vscode.postMessage({ command: 'addProvider' });
  });
</script>
</body>
</html>`;
  }
}
