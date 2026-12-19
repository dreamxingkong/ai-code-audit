/**
 * AI Code Audit — 适配器统一接口
 * 每个模型一个文件实现本接口，调度层对具体模型无感知。
 */

import type { AuditResult, Vulnerability, Severity } from '../types';
import { SYSTEM_PROMPT, buildUserPrompt, extractJson } from '../prompts';

export type ProviderId = 'openai' | 'claude' | 'glm';

export interface ProviderMeta {
  id: ProviderId;
  displayName: string;
}

export const PROVIDERS: readonly ProviderMeta[] = [
  { id: 'openai', displayName: 'OpenAI GPT' },
  { id: 'claude', displayName: 'Anthropic Claude' },
  { id: 'glm', displayName: '智谱 GLM' }
];

export function isProviderId(v: string): v is ProviderId {
  return v === 'openai' || v === 'claude' || v === 'glm';
}

export function providerDisplayName(id: string): string {
  return PROVIDERS.find((p) => p.id === id)?.displayName ?? id;
}

/** 统一适配器接口（审查结果即完整 AuditResult） */
export interface Auditor {
  readonly provider: ProviderId;
  readonly name: string;
  audit(code: string, apiKey: string): Promise<AuditResult>;
}

/** 适配器公共构造参数（来自设置） */
export interface AuditorConfig {
  model: string;
  baseUrl: string;
  timeoutMs: number;
}

/** 行内导出统一 system prompt，保证三个模型口径一致 */
export { SYSTEM_PROMPT, buildUserPrompt, extractJson };

/** 校验并归一化模型返回的漏洞列表 */
export function sanitizeVulnerabilities(raw: unknown): Vulnerability[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: Vulnerability[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const o = item as Record<string, unknown>;
    const type = typeof o.type === 'string' ? o.type.trim() : '';
    if (!type) {
      continue;
    }
    let line = Math.round(Number(o.line));
    if (!Number.isFinite(line) || line < 1) {
      line = 1;
    }
    const severity: Severity =
      o.severity === 'high' || o.severity === 'medium' || o.severity === 'low'
        ? o.severity
        : 'medium';
    const suggestion =
      typeof o.suggestion === 'string' && o.suggestion.trim() ? o.suggestion.trim() : '无建议';
    result.push({ type, line, severity, suggestion });
  }
  return result;
}

/** 组装成功结果 */
export function toAuditResult(
  provider: ProviderId,
  name: string,
  cfg: AuditorConfig,
  parsed: unknown,
  durationMs: number
): AuditResult {
  const p = (parsed ?? {}) as { summary?: unknown; vulnerabilities?: unknown };
  const summary = typeof p.summary === 'string' && p.summary.trim() ? p.summary.trim() : '无总结';
  return {
    provider,
    name,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    summary,
    vulnerabilities: sanitizeVulnerabilities(p.vulnerabilities),
    durationMs
  };
}
