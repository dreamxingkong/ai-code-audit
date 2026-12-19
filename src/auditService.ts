/**
 * AI Code Audit — 并行调度服务
 * Promise.allSettled 并行调用所有已启用且已配置密钥的模型，单个失败不影响整体。
 * 供应商动态解析：内置三家（openai / claude / glm）走各自专用适配器，
 * 其余 id 从设置 aiCodeAudit.customProviders 中查找配置，统一走 GenericAuditor。
 */

import * as vscode from 'vscode';
import type { AuditOutcome, AuditResult, AuditSession } from './types';
import { isAuditError } from './types';
import {
  type Auditor,
  type AuditorConfig,
  type ProviderId,
  PROVIDERS,
  isProviderId,
  providerDisplayName
} from './auditors/auditor';
import { OpenAIAuditor } from './auditors/openai';
import { ClaudeAuditor } from './auditors/claude';
import { GlmAuditor } from './auditors/glm';
import { GenericAuditor, normalizeCustomProviders } from './auditors/generic';
import { SecretManager } from './secrets';

/**
 * 调度层实际消费的审查器形态：provider 放宽为任意字符串 id。
 * 内置适配器（Auditor，provider 为联合类型）与 GenericAuditor 都天然满足该结构。
 */
interface RunnableAuditor {
  readonly provider: string;
  readonly name: string;
  audit(code: string, apiKey: string): Promise<AuditResult>;
}

interface AuditoTask {
  auditor: RunnableAuditor;
  key: string;
  /** 该任务的请求参数（model / baseUrl / timeoutMs），失败结果与日志使用，不含密钥 */
  config: AuditorConfig;
}

export class AuditService {
  constructor(
    private readonly secrets: SecretManager,
    private readonly output: vscode.OutputChannel
  ) {}

  /** 全局请求超时（毫秒） */
  private timeoutMs(): number {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const timeoutSeconds = Math.max(5, Math.min(300, Number(cfg.get('timeoutSeconds', 60)) || 60));
    return timeoutSeconds * 1000;
  }

  /** 从设置读取某内置供应商的适配器参数（model / baseUrl / timeout） */
  private readConfig(provider: ProviderId): AuditorConfig {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    return {
      model: String(cfg.get(`${provider}.model`, '')),
      baseUrl: String(cfg.get(`${provider}.baseUrl`, '')),
      timeoutMs: this.timeoutMs()
    };
  }

  /** 读取已启用供应商 id 列表（任意字符串，去空白、去重） */
  private readEnabled(): string[] {
    const cfg = vscode.workspace.getConfiguration('aiCodeAudit');
    const raw = cfg.get<string[]>('enabledProviders', PROVIDERS.map((p) => p.id));
    return [
      ...new Set(
        raw
          .map((v) => String(v).trim().toLowerCase())
          .filter((v) => v.length > 0)
      )
    ];
  }

  /** 组装本次要执行的审计任务列表：启用 ∧ 已配置密钥 ∧ 配置完整 */
  private async resolveTasks(): Promise<AuditoTask[]> {
    const custom = normalizeCustomProviders(
      vscode.workspace.getConfiguration('aiCodeAudit').get<unknown>('customProviders', [])
    );
    const tasks: AuditoTask[] = [];

    for (const id of this.readEnabled()) {
      const key = await this.secrets.getKey(id);
      if (!key) {
        const name = custom.find((p) => p.id === id)?.displayName ?? providerDisplayName(id);
        this.output.appendLine(`[调度] 跳过 ${name}：未配置 API Key`);
        continue;
      }

      if (isProviderId(id)) {
        // —— 内置供应商：读取独立设置项，走专用适配器 ——
        const c = this.readConfig(id);
        if (!c.model || !c.baseUrl) {
          this.output.appendLine(`[调度] 跳过 ${providerDisplayName(id)}：model 或 baseUrl 为空`);
          continue;
        }
        const auditor: Auditor =
          id === 'openai'
            ? new OpenAIAuditor(c)
            : id === 'claude'
              ? new ClaudeAuditor(c)
              : new GlmAuditor(c);
        tasks.push({ auditor, key, config: c });
        continue;
      }

      // —— 自定义供应商：从 aiCodeAudit.customProviders 解析，走 GenericAuditor ——
      const cp = custom.find((p) => p.id === id);
      if (!cp) {
        this.output.appendLine(
          `[调度] 跳过 ${id}：aiCodeAudit.customProviders 中不存在该 id 的配置`
        );
        continue;
      }
      if (!cp.model || !cp.baseUrl) {
        this.output.appendLine(`[调度] 跳过 ${cp.displayName}：model 或 baseUrl 为空`);
        continue;
      }
      const c: AuditorConfig = { model: cp.model, baseUrl: cp.baseUrl, timeoutMs: this.timeoutMs() };
      tasks.push({
        auditor: new GenericAuditor({
          ...c,
          id: cp.id,
          displayName: cp.displayName,
          endpointPath: cp.endpointPath,
          format: cp.format
        }),
        key,
        config: c
      });
    }
    return tasks;
  }

  /**
   * 执行一次协同审查。
   * 密钥仅在内存中传递给适配器，绝不写入输出通道或返回值。
   */
  async runAudit(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken
  ): Promise<AuditSession> {
    const startedAt = Date.now();
    const filePath = document.uri.fsPath;
    const code = document.getText();

    if (token?.isCancellationRequested) {
      return { filePath, codeLength: code.length, startedAt, finishedAt: startedAt, outcomes: [] };
    }

    const tasks = await this.resolveTasks();
    const outcomes: AuditOutcome[] = [];

    const settled = await Promise.allSettled(
      tasks.map(async ({ auditor, key, config }): Promise<AuditOutcome> => {
        const t0 = Date.now();
        try {
          const result = await auditor.audit(code, key);
          this.output.appendLine(
            `[完成] ${result.name}（${result.model}）：${result.vulnerabilities.length} 个问题，耗时 ${result.durationMs}ms`
          );
          return result;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.output.appendLine(`[失败] ${auditor.name}（${config.model}）：${message}`);
          return {
            provider: auditor.provider,
            name: auditor.name,
            model: config.model,
            baseUrl: config.baseUrl,
            error: message,
            durationMs: Date.now() - t0
          };
        }
      })
    );

    for (const s of settled) {
      if (s.status === 'fulfilled') {
        outcomes.push(s.value);
      } else {
        // 理论上不可达（内部已 try/catch），兜底处理，不携带密钥信息
        const message = s.reason instanceof Error ? s.reason.message : String(s.reason);
        outcomes.push({
          provider: 'unknown',
          name: '未知模型',
          model: '',
          baseUrl: '',
          error: message,
          durationMs: 0
        });
      }
    }

    const finishedAt = Date.now();
    const failed = outcomes.filter(isAuditError).length;
    this.output.appendLine(
      `[会话] ${document.fileName}：${outcomes.length - failed}/${outcomes.length} 个模型成功，总耗时 ${finishedAt - startedAt}ms`
    );

    return {
      filePath,
      codeLength: code.length,
      startedAt,
      finishedAt,
      outcomes
    };
  }

  /** 当前已启用但缺密钥的供应商 id（用于引导用户配置；含自定义供应商） */
  async missingKeys(): Promise<string[]> {
    const missing: string[] = [];
    for (const id of this.readEnabled()) {
      if (!(await this.secrets.hasKey(id))) {
        missing.push(id);
      }
    }
    return missing;
  }
}
