/**
 * AI Code Audit — Anthropic Claude 适配器
 * POST {baseUrl}/v1/messages，头：x-api-key + anthropic-version
 */

import type { AuditResult } from '../types';
import {
  type Auditor,
  type AuditorConfig,
  type ProviderId,
  toAuditResult,
  SYSTEM_PROMPT,
  buildUserPrompt,
  extractJson
} from './auditor';
import { postJson, describeHttpError } from '../http';

const ANTHROPIC_VERSION = '2023-06-01';

export class ClaudeAuditor implements Auditor {
  readonly provider: ProviderId = 'claude';
  readonly name = 'Anthropic Claude';

  constructor(private readonly cfg: AuditorConfig) {}

  async audit(code: string, apiKey: string): Promise<AuditResult> {
    const started = Date.now();
    const base = this.cfg.baseUrl.replace(/\/+$/, '');
    const url = /\/v\d+$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;

    const res = await postJson(url, {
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
    });

    if (res.status !== 200) {
      throw new Error(describeHttpError(res.status, res.body));
    }

    let data: { content?: Array<{ type?: string; text?: string }> };
    try {
      data = JSON.parse(res.body);
    } catch {
      throw new Error('响应不是合法 JSON');
    }
    const text = (data.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n');
    if (!text) {
      throw new Error('响应缺少 content 文本块');
    }

    const parsed: unknown = JSON.parse(extractJson(text));
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('模型返回的 JSON 结构无效');
    }
    return toAuditResult(this.provider, this.name, this.cfg, parsed, Date.now() - started);
  }
}
