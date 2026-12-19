/**
 * AI Code Audit — 主入口
 * 注册命令与事件；唯一编排点：审查 → 报告 → 编辑器高亮。
 * 密钥只经 SecretManager ↔ SecretStorage 流转，绝不写入日志/输出面板。
 */

import * as vscode from 'vscode';
import { AuditService } from './auditService';
import { SecretManager } from './secrets';
import { HighlightManager } from './highlight';
import { ConfigPanel } from './configPanel';
import { ReportPanel } from './reportPanel';
import { buildReport } from './report';
import { PROVIDERS, providerDisplayName } from './auditors/auditor';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('AI Code Audit');
  const secrets = new SecretManager(context.secrets);
  const service = new AuditService(secrets, output);
  const highlight = new HighlightManager();
  context.subscriptions.push(output, highlight);

  context.subscriptions.push(
    vscode.commands.registerCommand('aiCodeAudit.auditCurrentFile', () =>
      runAuditFlow(service, highlight, output)
    ),
    vscode.commands.registerCommand('aiCodeAudit.openSettings', () =>
      ConfigPanel.show(secrets)
    ),
    vscode.commands.registerCommand('aiCodeAudit.setApiKey', () => setApiKeyFlow(secrets)),
    vscode.commands.registerCommand('aiCodeAudit.clearApiKey', () => clearApiKeyFlow(secrets)),
    vscode.commands.registerCommand('aiCodeAudit.showLastReport', () => ReportPanel.showLast())
  );

  output.appendLine('AI Code Audit 已激活（密钥仅存于系统密钥管理器）');
}

/** 主流程：审查 → 高亮 → 报告 */
async function runAuditFlow(
  service: AuditService,
  highlight: HighlightManager,
  output: vscode.OutputChannel
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showInformationMessage('请先打开要审查的代码文件');
    return;
  }
  const doc = editor.document;
  if (!doc.getText().trim()) {
    void vscode.window.showInformationMessage('当前文件为空，没有可审查的代码');
    return;
  }

  // 已启用但缺密钥的模型：提示用户，可继续（跳过）或先配置
  const missing = await service.missingKeys();
  if (missing.length > 0) {
    const names = missing.map(providerDisplayName).join('、');
    const action = await vscode.window.showWarningMessage(
      `${names} 尚未配置 API Key，将跳过这些模型。`,
      '打开配置界面',
      '继续审查'
    );
    if (action === '打开配置界面') {
      void vscode.commands.executeCommand('aiCodeAudit.openSettings');
      return;
    }
    if (action === undefined) {
      return;
    }
  }

  const session = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'AI 协同安全审查中…',
      cancellable: true
    },
    (_progress, token) => service.runAudit(doc, token)
  );

  if (!session || session.outcomes.length === 0) {
    void vscode.window.showWarningMessage(
      '没有任何模型参与审查：请先在配置界面录入 API Key（AI Code Audit: 打开配置界面）'
    );
    return;
  }

  const report = buildReport(session);
  await highlight.apply(session, report);
  ReportPanel.show(session, report);
  output.appendLine(
    `[报告] 评分 ${report.score}/100（${report.gradeLabel}），独立问题 ${report.issues.length} 个`
  );
  void vscode.window.showInformationMessage(
    `审查完成：综合风险评分 ${report.score}/100（${report.gradeLabel}），发现 ${report.issues.length} 个独立问题`
  );
}

/** 命令面板录入密钥：password 输入框，仅存入 SecretStorage */
async function setApiKeyFlow(secrets: SecretManager): Promise<void> {
  const status = await secrets.statusMap(PROVIDERS.map((p) => p.id));
  const pick = await vscode.window.showQuickPick(
    PROVIDERS.map((p) => ({
      label: p.displayName,
      id: p.id,
      description: status[p.id] ? '已配置（重新输入将覆盖）' : '未配置'
    })),
    { placeHolder: '选择要设置 API Key 的模型' }
  );
  if (!pick) {
    return;
  }
  const key = await vscode.window.showInputBox({
    prompt: `输入 ${pick.label} 的 API Key（仅存入系统密钥管理器：Windows 凭据管理器 / macOS Keychain）`,
    password: true,
    ignoreFocusOut: true
  });
  if (!key || !key.trim()) {
    return;
  }
  await secrets.setKey(pick.id, key);
  void vscode.window.showInformationMessage(`${pick.label} 的 API Key 已保存（SecretStorage 加密存储）`);
}

/** 清除密钥 */
async function clearApiKeyFlow(secrets: SecretManager): Promise<void> {
  const status = await secrets.statusMap(PROVIDERS.map((p) => p.id));
  const pick = await vscode.window.showQuickPick(
    PROVIDERS.map((p) => ({
      label: p.displayName,
      id: p.id,
      description: status[p.id] ? '已配置' : '未配置'
    })),
    { placeHolder: '选择要清除 API Key 的模型' }
  );
  if (!pick) {
    return;
  }
  if (!status[pick.id]) {
    void vscode.window.showInformationMessage(`${pick.label} 本来就没有配置 API Key`);
    return;
  }
  await secrets.clearKey(pick.id);
  void vscode.window.showInformationMessage(`${pick.label} 的 API Key 已从密钥管理器中清除`);
}

export function deactivate(): void {
  // 所有订阅已通过 context.subscriptions 自动释放
}
