/**
 * AI Code Audit — 极简 HTTPS JSON 请求封装
 * 基于 Node 内置模块，零第三方依赖，不支持重定向。
 * 安全约定：调用方不得把 apiKey 写入 error/message 之外的任何日志。
 */

import * as https from 'node:https';
import { URL } from 'node:url';

export interface HttpOptions {
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  body: string;
}

export function postJson(url: string, options: HttpOptions): Promise<HttpResponse> {
  return new Promise<HttpResponse>((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      reject(new Error(`无效的 API 地址：${url}`));
      return;
    }
    if (target.protocol !== 'https:') {
      reject(new Error('仅支持 HTTPS 端点，请检查 baseUrl 配置'));
      return;
    }

    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(options.body),
          ...options.headers
        },
        timeout: options.timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`请求超时（${Math.round(options.timeoutMs / 1000)}s）`));
    });
    req.on('error', (err) => reject(err));
    req.write(options.body);
    req.end();
  });
}

/** 归一化错误：状态码 + 截断的响应体（不含密钥） */
export function describeHttpError(status: number, body: string): string {
  const snippet = body.slice(0, 300).replace(/\s+/g, ' ').trim();
  if (status === 401 || status === 403) {
    return `鉴权失败（HTTP ${status}），请检查 API Key 是否正确`;
  }
  if (status === 429) {
    return `请求过于频繁（HTTP 429），请稍后重试`;
  }
  return `HTTP ${status}${snippet ? `：${snippet}` : ''}`;
}
