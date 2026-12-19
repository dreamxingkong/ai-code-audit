/**
 * AI Code Audit — 智谱 GLM 适配器
 * POST {baseUrl}/chat/completions（OpenAI 兼容格式），Authorization: Bearer <key>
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

export class GlmAuditor implements Auditor {
  readonly provider: ProviderId = 'glm';
  readonly name = '智谱 GLM';

  constructor(private readonly cfg: AuditorConfig) {}

  async audit(code: string, apiKey: string): Promise<AuditResult> {
    const started = Date.now();
    const res = await postJson(`${this.cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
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

    let data: { choices?: Array<{ message?: { content?: string } }> };
    try {
      data = JSON.parse(res.body);
    } catch {
      throw new Error('响应不是合法 JSON');
    }
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('响应缺少 choices[0].message.content');
    }

    const parsed: unknown = JSON.parse(extractJson(content));
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('模型返回的 JSON 结构无效');
    }
    return toAuditResult(this.provider, this.name, this.cfg, parsed, Date.now() - started);
  }
}
