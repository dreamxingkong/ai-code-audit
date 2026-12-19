/**
 * AI Code Audit — 审查报告面板（Webview）
 * 顶部综合评分环形图 → 聚合问题列表（含交叉确认标记）→ 按模型分组明细。
 * 纯静态 HTML（details/summary 实现折叠，无脚本），CSP 仅允许内联样式。
 * 展示模型名与 Base URL（网址），密钥永不出现。
 */

import * as vscode from 'vscode';
import type { AuditOutcome, AuditReport, AuditSession, Severity } from './types';
import { isAuditError } from './types';

const SEVERITY_LABEL: Record<Severity, string> = { high: '高危', medium: '中危', low: '低危' };
const RING_CIRCUMFERENCE = 2 * Math.PI * 52;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string)
  );
}

function gradeColor(grade: AuditReport['grade']): string {
  switch (grade) {
    case 'danger':
      return 'var(--vscode-charts-red, #e05a5a)';
    case 'warning':
      return 'var(--vscode-charts-orange, #e8a23d)';
    case 'notice':
      return 'var(--vscode-charts-yellow, #d8c34a)';
    default:
      return 'var(--vscode-charts-green, #4fbf7a)';
  }
}

function severityChip(s: Severity): string {
  const colorVar =
    s === 'high'
      ? 'var(--vscode-charts-red, #e05a5a)'
      : s === 'medium'
        ? 'var(--vscode-charts-orange, #e8a23d)'
        : 'var(--vscode-charts-yellow, #d8c34a)';
  return `<span class="chip" style="color:${colorVar};border-color:${colorVar}">${SEVERITY_LABEL[s]}</span>`;
}

function outcomeBlock(o: AuditOutcome): string {
  const head = `<summary>${escapeHtml(o.name)} · ${escapeHtml(o.model)} · ${escapeHtml(o.baseUrl)}</summary>`;
  if (isAuditError(o)) {
    return `<details class="card failed">${head}<div class="err">审查失败：${escapeHtml(o.error)}</div></details>`;
  }
  const vulns = o.vulnerabilities.length
    ? o.vulnerabilities
        .map(
          (v) =>
            `<div class="vuln"><span class="line">L${v.line}</span>${severityChip(v.severity)}` +
            `<b>${escapeHtml(v.type)}</b><div class="sug">${escapeHtml(v.suggestion)}</div></div>`
        )
        .join('')
    : '<div class="ok">未发现明显安全问题</div>';
  const meta = `<div class="meta">耗时 ${(o.durationMs / 1000).toFixed(1)}s · 发现 ${o.vulnerabilities.length} 个问题</div>`;
  return `<details class="card" open>${head}<div class="meta">${escapeHtml(o.summary)}</div>${meta}${vulns}</details>`;
}

export class ReportPanel implements vscode.Disposable {
  private static current: ReportPanel | undefined;
  private static last: { session: AuditSession; report: AuditReport } | undefined;

  private readonly panel: vscode.WebviewPanel;

  private constructor(panel: vscode.WebviewPanel, session: AuditSession, report: AuditReport) {
    this.panel = panel;
    this.panel.webview.html = ReportPanel.render(session, report);
    this.panel.onDidDispose(() => {
      if (ReportPanel.current === this) {
        ReportPanel.current = undefined;
      }
    });
  }

  static show(session: AuditSession, report: AuditReport): void {
    ReportPanel.last = { session, report };
    if (ReportPanel.current) {
      ReportPanel.current.panel.webview.html = ReportPanel.render(session, report);
      ReportPanel.current.panel.reveal(vscode.ViewColumn.Beside);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'aiCodeAuditReport',
      `AI 协同安全审查报告 · ${report.gradeLabel} ${report.score}/100`,
      vscode.ViewColumn.Beside,
      { enableScripts: false }
    );
    ReportPanel.current = new ReportPanel(panel, session, report);
  }

  /** 「查看上次审查报告」命令入口 */
  static showLast(): void {
    if (ReportPanel.last) {
      ReportPanel.show(ReportPanel.last.session, ReportPanel.last.report);
    } else {
      void vscode.window.showInformationMessage('还没有审查报告，请先对某个文件执行 AI 协同安全审查。');
    }
  }

  dispose(): void {
    this.panel.dispose();
  }

  private static render(session: AuditSession, report: AuditReport): string {
    const color = gradeColor(report.grade);
    const dash = (RING_CIRCUMFERENCE * report.score) / 100;
    const issues = report.issues.length
      ? report.issues
          .map(
            (i) =>
              `<div class="vuln"><span class="line">L${i.line}</span>${severityChip(i.severity)}` +
              `<b>${escapeHtml(i.type)}</b>` +
              (i.reportedBy.length > 1
                ? `<span class="confirm">✓ ${i.reportedBy.length} 个模型交叉确认（${escapeHtml(i.reportedBy.join('、'))}）</span>`
                : `<span class="confirm dim">${escapeHtml(i.reportedBy[0] ?? '')}</span>`) +
              `<div class="sug">${escapeHtml(i.suggestion)}</div></div>`
          )
          .join('')
      : '<div class="ok">未发现明显安全问题 🎉</div>';
    const failures = report.session.outcomes.filter(isAuditError).length;
    const time = new Date(session.finishedAt).toLocaleString('zh-CN');
    const fileName = escapeHtml(session.filePath.split(/[\\/]/).pop() ?? session.filePath);

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
    background: var(--vscode-editor-background); padding: 16px 20px 40px; font-size: 13px; }
  .top { display: flex; gap: 20px; align-items: center; margin-bottom: 16px; }
  .score { font-size: 30px; font-weight: 700; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 2px 0; }
  h2 { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em;
    color: var(--vscode-descriptionForeground); margin: 22px 0 8px; }
  .card { border: 1px solid var(--vscode-panel-border, rgba(128,128,128,.35)); border-radius: 8px;
    padding: 10px 14px; margin-bottom: 10px; background: var(--vscode-editorWidget-background, transparent); }
  summary { cursor: pointer; font-weight: 600; color: var(--vscode-foreground); }
  .vuln { padding: 8px 0; border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,.2)); }
  .vuln:first-of-type { border-top: none; }
  .line { display: inline-block; min-width: 42px; color: var(--vscode-descriptionForeground);
    font-family: var(--vscode-editor-font-family); }
  .chip { display: inline-block; border: 1px solid; border-radius: 9px; padding: 0 8px;
    font-size: 11px; margin-right: 8px; }
  .confirm { color: var(--vscode-charts-blue, #4a9de0); font-size: 12px; margin-left: 8px; }
  .confirm.dim { color: var(--vscode-descriptionForeground); }
  .sug { color: var(--vscode-descriptionForeground); margin: 4px 0 0 50px; }
  .ok { color: var(--vscode-charts-green, #4fbf7a); padding: 6px 0; }
  .err { color: var(--vscode-errorForeground, #e05a5a); padding: 6px 0; }
  .failed summary { color: var(--vscode-errorForeground, #e05a5a); }
</style>
</head>
<body>
  <div class="top">
    <svg width="120" height="120" viewBox="0 0 120 120">
      <circle cx="60" cy="60" r="52" fill="none" stroke="var(--vscode-editorWidget-border, rgba(128,128,128,.4))" stroke-width="10"/>
      <circle cx="60" cy="60" r="52" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"
        stroke-dasharray="${dash.toFixed(1)} ${RING_CIRCUMFERENCE.toFixed(1)}" transform="rotate(-90 60 60)"/>
      <text x="60" y="60" text-anchor="middle" dominant-baseline="middle" font-size="30" font-weight="700"
        fill="var(--vscode-foreground)">${report.score}</text>
      <text x="60" y="88" text-anchor="middle" font-size="12" fill="var(--vscode-descriptionForeground)">/ 100</text>
    </svg>
    <div>
      <div class="score" style="color:${color}">${report.gradeLabel}</div>
      <div class="meta">文件：${fileName}</div>
      <div class="meta">时间：${time}</div>
      <div class="meta">模型：${report.succeeded}/${report.total} 个成功${failures ? ` · ${failures} 个失败` : ''}</div>
      <div class="meta">独立问题：${report.issues.length} 个（高危高权重扣分：high -25 / medium -10 / low -4）</div>
    </div>
  </div>

  <h2>综合问题（跨模型聚类合并）</h2>
  ${issues}

  <h2>各模型明细</h2>
  ${report.session.outcomes.map(outcomeBlock).join('')}
</body>
</html>`;
  }
}
