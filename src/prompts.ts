/**
 * AI Code Audit — 统一审查提示词
 * 三个模型共用同一段 system prompt，保证审查口径一致。
 */

export const SYSTEM_PROMPT = `你是一名资深代码安全审计专家。请对用户提交的代码做一次安全审查，只依据代码本身，不要臆造行号。

审查范围包括但不限于：SQL 注入、XSS、命令注入、路径穿越、硬编码密钥/口令、不安全的反序列化、SSRF、竞态条件、敏感信息泄漏（日志/错误消息）、弱加密、不安全的随机数、缺失的输入校验、越权/鉴权缺陷。

必须只输出一个 JSON 对象，不要输出任何解释、Markdown 围栏或多余文本。结构如下：
{
  "summary": "一句话中文总结整体风险",
  "vulnerabilities": [
    {
      "type": "漏洞类型（中文，如 SQL 注入）",
      "line": 10,
      "severity": "high | medium | low 之一",
      "suggestion": "具体可执行的中文修复建议"
    }
  ]
}

要求：
- line 为漏洞所在行的行号（从 1 开始，对应提交代码的行号）。
- severity 判定标准：可被远程利用或导致数据泄露/代码执行为 high；需要特定条件利用为 medium；编码规范类或低影响问题为 low。
- 没有发现漏洞时，vulnerabilities 返回空数组 []。
- suggestion 必须给出修复方法，而不是只描述问题。`;

/** 构造用户消息：带行号的代码，便于模型报准行号 */
export function buildUserPrompt(code: string): string {
  const lines = code.split(/\r\n|\r|\n/);
  const numbered = lines.map((l, i) => `${i + 1}: ${l}`).join('\n');
  return `请审查以下代码的安全性：\n\n${numbered}`;
}

/**
 * 从模型回复中稳健地提取 JSON：
 * 兼容 ```json 围栏、前后夹杂说明文字等情况。
 * 只取第一个 { 到最后一个 } 之间的内容。
 */
export function extractJson(text: string): string {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('模型未返回有效的 JSON 结构');
  }
  return candidate.slice(start, end + 1);
}
