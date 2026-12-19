/**
 * AI Code Audit — 汇总评分
 * 按「类型 + 行号±2」聚类合并，跨模型交叉确认；综合评分 0-100。
 */

import type { AggregatedIssue, AuditOutcome, AuditReport, AuditSession, Severity } from './types';
import { isAuditError } from './types';

/** 每个独立问题的扣分权重 */
const SEVERITY_WEIGHT: Record<Severity, number> = { high: 25, medium: 10, low: 4 };
/** 严重级别比较用序 */
const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

function isSuccessful(o: AuditOutcome): boolean {
  return !isAuditError(o);
}

export function buildReport(session: AuditSession): AuditReport {
  const buckets: AggregatedIssue[] = [];

  for (const outcome of session.outcomes) {
    if (isAuditError(outcome)) {
      continue;
    }
    for (const v of outcome.vulnerabilities) {
      // 聚类：同类型且行号相差 ≤2 视为同一问题
      const existing = buckets.find(
        (b) => b.type === v.type && Math.abs(b.line - v.line) <= 2
      );
      if (existing) {
        if (!existing.reportedBy.includes(outcome.name)) {
          existing.reportedBy.push(outcome.name);
        }
        if (SEVERITY_RANK[v.severity] > SEVERITY_RANK[existing.severity]) {
          existing.severity = v.severity;
          if (v.suggestion && v.suggestion !== '无建议') {
            existing.suggestion = v.suggestion;
          }
        }
      } else {
        buckets.push({
          type: v.type,
          line: v.line,
          reportedBy: [outcome.name],
          severity: v.severity,
          suggestion: v.suggestion
        });
      }
    }
  }

  // 行号升序，同行按严重级别降序
  buckets.sort(
    (a, b) => a.line - b.line || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
  );

  // 综合评分：每个独立问题按最高严重级别扣分，下限 0
  const deduction = buckets.reduce((sum, i) => sum + SEVERITY_WEIGHT[i.severity], 0);
  const score = Math.max(0, 100 - Math.min(100, deduction));

  let grade: AuditReport['grade'];
  let gradeLabel: string;
  if (score < 40) {
    grade = 'danger';
    gradeLabel = '高危';
  } else if (score < 70) {
    grade = 'warning';
    gradeLabel = '中危';
  } else if (score < 100) {
    grade = 'notice';
    gradeLabel = '低危';
  } else {
    grade = 'pass';
    gradeLabel = '通过';
  }

  return {
    session,
    score,
    grade,
    gradeLabel,
    issues: buckets,
    total: session.outcomes.length,
    succeeded: session.outcomes.filter(isSuccessful).length
  };
}
