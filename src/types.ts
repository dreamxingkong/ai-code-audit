/**
 * AI Code Audit — 公共类型定义
 * 全工程共享，不引入任何 VS Code API，保持纯净可测试。
 */

/** 漏洞严重级别（模型输出侧） */
export type Severity = 'high' | 'medium' | 'low';

/** 单个漏洞条目：三个模型按同一 schema 输出 */
export interface Vulnerability {
  /** 漏洞类型，如 SQL 注入 / XSS / 硬编码密钥 */
  type: string;
  /** 1 起始行号 */
  line: number;
  severity: Severity;
  /** 修复建议（中文） */
  suggestion: string;
}

/** 模型原始返回的结构化结果 */
export interface AuditFinding {
  summary: string;
  vulnerabilities: Vulnerability[];
}

/** 单模型成功结果（报告/高亮共用） */
export interface AuditResult {
  /** 提供商标识：openai | claude | glm */
  provider: string;
  /** 展示名，如 OpenAI GPT */
  name: string;
  /** 实际使用的模型名（来自设置） */
  model: string;
  /** 实际调用的端点地址（不含密钥） */
  baseUrl: string;
  summary: string;
  vulnerabilities: Vulnerability[];
  /** 本次请求耗时 */
  durationMs: number;
}

/** 单模型失败结果（错误消息中绝不携带密钥） */
export interface AuditError {
  provider: string;
  name: string;
  model: string;
  baseUrl: string;
  error: string;
  durationMs: number;
}

/** 一个模型的最终结局：成功或失败 */
export type AuditOutcome = AuditResult | AuditError;

export function isAuditError(o: AuditOutcome): o is AuditError {
  return (o as AuditError).error !== undefined;
}

/** 审查会话（一次触发 = 一个会话） */
export interface AuditSession {
  /** 审查的文件路径 */
  filePath: string;
  /** 审查的代码长度（不保存代码内容本身） */
  codeLength: number;
  startedAt: number;
  finishedAt: number;
  outcomes: AuditOutcome[];
}

/** 聚类合并后的综合问题（跨模型交叉确认） */
export interface AggregatedIssue {
  type: string;
  line: number;
  /** 交叉确认的模型展示名列表 */
  reportedBy: string[];
  /** 取该问题在各模型中的最高严重级别 */
  severity: Severity;
  /** 取第一条非空建议 */
  suggestion: string;
}

export interface AuditReport {
  session: AuditSession;
  /** 综合风险评分 0（极危险）~ 100（安全） */
  score: number;
  grade: 'danger' | 'warning' | 'notice' | 'pass';
  gradeLabel: string;
  issues: AggregatedIssue[];
  /** 参与模型数 / 成功数 */
  total: number;
  succeeded: number;
}

/** 配置面板 / 报告面板与扩展之间传递的消息 */
export interface PanelMessage {
  command: string;
  provider?: string;
  key?: string;
  configKey?: string;
  value?: string | number | boolean | string[];
}
