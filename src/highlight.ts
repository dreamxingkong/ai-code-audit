/**
 * AI Code Audit — 编辑器高亮管理器
 * 1. DiagnosticCollection：漏洞转 Diagnostic（悬停即显示详情）
 * 2. TextEditorDecorationType：按严重级别给整行加半透明背景色
 * 3. 清理：重新审查即覆盖、文档关闭即清除、编辑器切换即重放缓存
 */

import * as vscode from 'vscode';
import type { AggregatedIssue, AuditReport, AuditSession, Severity } from './types';
import { isAuditError } from './types';

const SEVERITIES: readonly Severity[] = ['high', 'medium', 'low'];

export class HighlightManager implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('AI Code Audit');

  private readonly decor: Record<Severity, vscode.TextEditorDecorationType> = {
    high: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: 'rgba(255,0,0,0.15)',
      overviewRulerColor: 'rgba(255,0,0,0.7)',
      overviewRulerLane: vscode.OverviewRulerLane.Right
    }),
    medium: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: 'rgba(255,165,0,0.15)',
      overviewRulerColor: 'rgba(255,165,0,0.7)',
      overviewRulerLane: vscode.OverviewRulerLane.Right
    }),
    low: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: 'rgba(255,255,0,0.15)',
      overviewRulerColor: 'rgba(255,255,0,0.7)',
      overviewRulerLane: vscode.OverviewRulerLane.Right
    })
  };

  /** 每个文件最后一次审查的聚合问题，用于编辑器切换时重放 */
  private readonly cache = new Map<string, AggregatedIssue[]>();

  private readonly disposables: vscode.Disposable[];

  constructor() {
    this.disposables = [
      this.diagnostics,
      this.decor.high,
      this.decor.medium,
      this.decor.low,
      vscode.workspace.onDidCloseTextDocument((doc) => {
        // 文件关闭：清除该文档的诊断与缓存，避免堆叠
        this.cache.delete(doc.uri.fsPath);
        this.diagnostics.delete(doc.uri);
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.reapply())
    ];
  }

  private vsSeverity(s: Severity): vscode.DiagnosticSeverity {
    if (s === 'high') {
      return vscode.DiagnosticSeverity.Error;
    }
    if (s === 'medium') {
      return vscode.DiagnosticSeverity.Warning;
    }
    return vscode.DiagnosticSeverity.Information;
  }

  private clampLine(doc: vscode.TextDocument, line: number): vscode.TextLine {
    return doc.lineAt(Math.max(0, Math.min(doc.lineCount - 1, line - 1)));
  }

  /** 审查完成后应用诊断与装饰（覆盖上一次结果） */
  async apply(session: AuditSession, report: AuditReport): Promise<void> {
    const uri = vscode.Uri.file(session.filePath);
    let doc: vscode.TextDocument;
    try {
      doc = await vscode.workspace.openTextDocument(uri);
    } catch {
      return;
    }

    // —— 诊断：每个模型每条漏洞一条，悬停显示 message 详情 ——
    const diags: vscode.Diagnostic[] = [];
    for (const outcome of session.outcomes) {
      if (isAuditError(outcome)) {
        continue;
      }
      for (const v of outcome.vulnerabilities) {
        const d = new vscode.Diagnostic(
          this.clampLine(doc, v.line).range,
          `【${outcome.name}】${v.type}：${v.suggestion}`,
          this.vsSeverity(v.severity)
        );
        d.source = 'AI Code Audit';
        diags.push(d);
      }
    }
    this.diagnostics.set(uri, diags);

    // —— 装饰：用聚合后的独立问题，按严重级别分三组上色 ——
    this.cache.set(uri.fsPath, report.issues);
    const grouped = this.buildDecorations(doc, report.issues);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.fsPath === uri.fsPath) {
        for (const s of SEVERITIES) {
          editor.setDecorations(this.decor[s], grouped[s]);
        }
      }
    }
  }

  private buildDecorations(
    doc: vscode.TextDocument,
    issues: AggregatedIssue[]
  ): Record<Severity, vscode.DecorationOptions[]> {
    const grouped: Record<Severity, vscode.DecorationOptions[]> = {
      high: [],
      medium: [],
      low: []
    };
    for (const issue of issues) {
      const models = issue.reportedBy.map((n) => `【${n}】`).join('');
      grouped[issue.severity].push({
        range: this.clampLine(doc, issue.line).range,
        hoverMessage: `${models}${issue.type}：${issue.suggestion}`
      });
    }
    return grouped;
  }

  /** 编辑器切换/新开时，重放缓存中的高亮（没有缓存的文件清空我们的装饰） */
  private reapply(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const issues = this.cache.get(editor.document.uri.fsPath);
      const grouped = this.buildDecorations(editor.document, issues ?? []);
      for (const s of SEVERITIES) {
        editor.setDecorations(this.decor[s], grouped[s]);
      }
    }
  }

  /** 全量清理：诊断、缓存与所有可见编辑器上的装饰 */
  clearAll(): void {
    this.diagnostics.clear();
    this.cache.clear();
    for (const editor of vscode.window.visibleTextEditors) {
      for (const s of SEVERITIES) {
        editor.setDecorations(this.decor[s], []);
      }
    }
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
