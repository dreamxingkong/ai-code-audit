/**
 * AI Code Audit — SecretStorage 密钥管理
 * 密钥只存于 vscode.SecretStorage（OS 级加密：Windows 凭据管理器 / macOS Keychain）。
 * 铁律：密钥绝不写入日志、OutputChannel、报告、Webview 或任何文件。
 * 存储键：内置供应商 aiCodeAudit.<id>；自定义供应商 aiCodeAudit.custom.<id>。
 */

import * as vscode from 'vscode';
import { isProviderId } from './auditors/auditor';

const KEY_PREFIX = 'aiCodeAudit.';
const CUSTOM_KEY_PREFIX = 'aiCodeAudit.custom.';

export class SecretManager {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  /** 内置 id → aiCodeAudit.<id>；其余（自定义供应商）→ aiCodeAudit.custom.<id> */
  private storageKey(id: string): string {
    return isProviderId(id) ? KEY_PREFIX + id : CUSTOM_KEY_PREFIX + id;
  }

  /** 读取密钥（仅内存流转）。id 支持任意字符串，不再受内置联合类型限制 */
  async getKey(id: string): Promise<string | undefined> {
    const value = await this.secrets.get(this.storageKey(id));
    return value && value.length > 0 ? value : undefined;
  }

  /** 写入密钥 */
  async setKey(id: string, key: string): Promise<void> {
    await this.secrets.store(this.storageKey(id), key.trim());
  }

  /** 删除密钥 */
  async clearKey(id: string): Promise<void> {
    await this.secrets.delete(this.storageKey(id));
  }

  /** 是否已配置（只返回布尔，不返回密钥内容） */
  async hasKey(id: string): Promise<boolean> {
    return (await this.getKey(id)) !== undefined;
  }

  /** 批量状态查询：用于配置面板展示状态点（id 支持任意字符串） */
  async statusMap(ids: readonly string[]): Promise<Record<string, boolean>> {
    const map: Record<string, boolean> = {};
    for (const id of ids) {
      map[id] = await this.hasKey(id);
    }
    return map;
  }
}
