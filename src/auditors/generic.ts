/**
 * AI Code Audit — 通用供应商适配器（自定义供应商专用）
 * 用户在设置 aiCodeAudit.customProviders 中添加的供应商统一走本适配器：
 * - format === 'openai'：POST {baseUrl}/chat/completions，头 Authorization: Bearer <key>
 * - format === 'claude'：POST {baseUrl}/v1/messages，头 x-api-key: <key> + anthropic-version: 2023-06-01
 * 提示词 / JSON 提取 / HTTP 与错误归一化复用 prompts.ts 与 http.ts，与内置适配器口径一致。
 * 内置供应商（openai / claude / glm）仍走各自专用适配器，不受本文件影响。
 */

import type { AuditResult } from '../types';
import {
  type AuditorConfig,
  type ProviderId,
  isProviderId,
  toAuditResult,
  SYSTEM_PROMPT,
  buildUserPrompt,
  extractJson
} from './auditor';
import { postJson, describeHttpError } from '../http';

/** 自定义供应商支持的接口格式 */
export type ProviderFormat = 'openai' | 'claude';

/** 自定义供应商配置（存储于设置 aiCodeAudit.customProviders 的 JSON 数组项） */
export interface CustomProviderConfig {
  /** 小写字母开头，只含小写字母与数字，且不与内置供应商冲突 */
  id: string;
  displayName: string;
  baseUrl: string;
  /** 追加到 baseUrl 的请求路径，例如 /chat/completions 或 /v1/messages */
  endpointPath: string;
  model: string;
  format: ProviderFormat;
}

/** id 规则校验：小写字母开头，只含小写字母与数字 */
export function isValidCustomId(id: string): boolean {
  return /^[a-z][a-z0-9]*$/.test(id);
}

export function isValidEndpointPath(path: string): boolean {
  return path.startsWith('/') && !/[?#]/.test(path) && !path.split('/').includes('..');
}

/**
 * 归一化自定义供应商原始配置（settings.json 可能被手工编辑，逐项校验）：
 * 结构不合法、id 不合规或与内置供应商冲突的条目直接丢弃。
 */
export function normalizeCustomProviders(raw: unknown): CustomProviderConfig[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: CustomProviderConfig[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const o = item as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    if (!isValidCustomId(id) || isProviderId(id)) {
      continue;
    }
    const format: ProviderFormat | undefined =
      o.format === 'openai' ? 'openai' : o.format === 'claude' ? 'claude' : undefined;
    if (!format) {
      continue;
    }
    const defaultEndpointPath = format === 'claude' ? '/v1/messages' : '/chat/completions';
    const endpointPath =
      typeof o.endpointPath === 'string' && o.endpointPath.trim()
        ? o.endpointPath.trim()
        : defaultEndpointPath;
    if (!isValidEndpointPath(endpointPath)) {
      continue;
    }
    const displayName =
      typeof o.displayName === 'string' && o.displayName.trim() ? o.displayName.trim() : id;
    const baseUrl = typeof o.baseUrl === 'string' ? o.baseUrl.trim() : '';
    const model = typeof o.model === 'string' ? o.model.trim() : '';
    result.push({ id, displayName, baseUrl, endpointPath, model, format });
  }
  return result;
}

/** GenericAuditor 构造参数：公共请求参数 + 自定义供应商身份信息 */
export interface GenericAuditorConfig extends AuditorConfig {
  id: string;
  displayName: string;
  endpointPath: string;
  format: ProviderFormat;
}

const ANTHROPIC_VERSION = '2023-06-01';

/**
 * 通用适配器：不实现 Auditor 接口（其 provider 字段是内置联合类型），
 * 而是提供结构兼容的更宽形态（provider 为任意字符串），由调度层统一消费。
 */
export class GenericAuditor {
  readonly provider: string;
  readonly name: string;

  constructor(private readonly cfg: GenericAuditorConfig) {
    this.provider = cfg.id;
    this.name = cfg.displayName;
  }

  async audit(code: string, apiKey: string): Promise<AuditResult> {
    const started = Date.now();
    const base = this.cfg.baseUrl.replace(/\/+$/, '');
    const url = `${base}${this.cfg.endpointPath}`;

    const res =
      this.cfg.format === 'claude'
        ? await postJson(url, {
            headers: {
              'x-api-key': apiKey,
              'anthropic-version': ANTHROPIC_VERSION
            },
            body: JSON.stringify({
              model: this.cfg.model,
              max_tokens: 8192,
              temperature: 0,
              system: SYSTEM_PROMPT,
              messages: [{ role: 'user', content: buildUserPrompt(code) }]
            }),
            timeoutMs: this.cfg.timeoutMs
          })
        : await postJson(url, {
            headers: { Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({
              model: this.cfg.model,
              temperature: 0,
              messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                { role: 'user', content: buildUserPrompt(code) }
              ]
            }),
            timeoutMs: this.cfg.timeoutMs
          });

    if (res.status !== 200) {
      throw new Error(describeHttpError(res.status, res.body));
    }

    let content: string;
    if (this.cfg.format === 'claude') {
      let data: { content?: Array<{ type?: string; text?: string }> };
      try {
        data = JSON.parse(res.body);
      } catch {
        throw new Error('响应不是合法 JSON');
      }
      content = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('\n');
      if (!content) {
        throw new Error('响应缺少 content 文本块');
      }
    } else {
      let data: { choices?: Array<{ message?: { content?: string } }> };
      try {
        data = JSON.parse(res.body);
      } catch {
        throw new Error('响应不是合法 JSON');
      }
      const c = data.choices?.[0]?.message?.content;
      if (typeof c !== 'string') {
        throw new Error('响应缺少 choices[0].message.content');
      }
      content = c;
    }

    const parsed: unknown = JSON.parse(extractJson(content));
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('模型返回的 JSON 结构无效');
    }
    // toAuditResult 的入参联合类型暂未覆盖自定义 id（id 添加时已校验合法且不与内置冲突）；
    // AuditResult.provider 本身就是 string，此断言只影响编译期，不影响运行时。
    return toAuditResult(this.provider as ProviderId, this.name, this.cfg, parsed, Date.now() - started);
  }
}
